import { Worker } from 'node:worker_threads';
import { fork } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { execSync } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OMP_WORKER = path.join(__dirname, 'workers', 'omp_worker.mjs');
const MPI_WORKER = path.join(__dirname, 'workers', 'mpi_worker.mjs');
const RACE_WORKER = path.join(__dirname, 'workers', 'race_worker.mjs');
const DATA_PATH = path.join(ROOT_DIR, 'data', 'latest_results.json');

export function expectedSumFormula(n) {
  const fullBlocks = Math.floor(n / 100);
  const rem = n % 100;
  return BigInt(fullBlocks) * 5050n + BigInt((rem * (rem + 1)) / 2);
}

function createDataset(n) {
  const sab = new SharedArrayBuffer(n * Int32Array.BYTES_PER_ELEMENT);
  const arr = new Int32Array(sab);
  for (let i = 0; i < n; i++) {
    arr[i] = (i % 100) + 1;
  }
  return { sab, arr };
}

function checkCmd(cmd) {
  try {
    const out = execSync(process.platform === 'win32' ? `where ${cmd}` : `which ${cmd}`, {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    });
    return out.toString().trim().split(/\r?\n/)[0] || null;
  } catch {
    return null;
  }
}

export function detectEnvironment() {
  const cpus = os.cpus();
  return {
    platform: os.platform(),
    arch: os.arch(),
    cpuModel: cpus[0]?.model?.trim() || 'Unknown CPU',
    logicalCores: cpus.length,
    totalMemGB: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
    nodeVersion: process.version,
    nativeToolchain: {
      gcc: checkCmd('gcc'),
      gpp: checkCmd('g++'),
      mpicc: checkCmd('mpicc'),
      mpiexec: checkCmd('mpiexec'),
      cl: checkCmd('cl'),
    },
    proxyEngineActive: true,
  };
}

function runWorkerGroup({ sab, n, threads, mode, stride = 8 }) {
  return new Promise((resolve, reject) => {
    const resultSab = new SharedArrayBuffer(Math.max(threads, 8) * 64); // 64B per slot max
    const lockSab = new SharedArrayBuffer(8);
    const results = new BigInt64Array(resultSab);

    const base = Math.floor(n / threads);
    const rem = n % threads;
    let offset = 0;
    let done = 0;
    const workerTimes = [];
    const t0 = performance.now();

    for (let tid = 0; tid < threads; tid++) {
      const count = base + (tid < rem ? 1 : 0);
      const startIdx = offset;
      const endIdx = offset + count;
      offset = endIdx;

      const worker = new Worker(OMP_WORKER, {
        workerData: {
          tid,
          threads,
          dataBuffer: sab,
          resultBuffer: resultSab,
          lockBuffer: lockSab,
          startIdx,
          endIdx,
          mode,
          stride,
        },
      });

      worker.on('message', (msg) => {
        workerTimes.push(msg.elapsedMs);
        done++;
        if (done === threads) {
          const wallMs = performance.now() - t0;
          let sum = 0n;
          if (mode === 'unsynchronized' || mode === 'atomic' || mode === 'critical') {
            sum = results[0];
          } else {
            for (let t = 0; t < threads; t++) {
              sum += results[t * stride];
            }
          }
          const maxComputeMs = Math.max(...workerTimes);
          resolve({
            wallMs,
            computeMs: maxComputeMs,
            overheadMs: Math.max(0, wallMs - maxComputeMs),
            sum,
          });
        }
      });

      worker.on('error', reject);
    }
  });
}

export async function runOpenMPBenchmark({ n = 10_000_000, contendedN = 400_000 } = {}) {
  const { sab, arr } = createDataset(n);
  const expected = expectedSumFormula(n);
  const expectedContended = expectedSumFormula(contendedN);

  // Warm-up pass
  let warm = 0;
  for (let i = 0; i < n; i++) warm += arr[i];
  if (warm === -1) console.log(warm);

  // Sequential baseline (average of 3 runs)
  const seqRuns = [];
  let seqSum = 0n;
  for (let r = 0; r < 3; r++) {
    const t0 = performance.now();
    let s = 0;
    for (let i = 0; i < n; i++) s += arr[i];
    seqRuns.push(performance.now() - t0);
    seqSum = BigInt(s);
  }
  const seqMs = seqRuns.reduce((a, b) => a + b, 0) / seqRuns.length;

  // Smaller dataset for contended/race demonstrations so live runs complete quickly
  const { sab: cSab, arr: cArr } = createDataset(contendedN);
  const cSeqT0 = performance.now();
  let cSum = 0;
  for (let i = 0; i < contendedN; i++) cSum += cArr[i];
  const cSeqMs = Math.max(0.05, performance.now() - cSeqT0);
  if (cSum === -1) console.log(cSum);

  const threadCounts = [1, 2, 4, 8];
  const results = [];

  for (const threads of threadCounts) {
    // 1. Optimal reduction (equivalent to #pragma omp parallel for reduction(+:sum))
    const red = await runWorkerGroup({ sab, n, threads, mode: 'reduction_fast', stride: 8 });
    results.push({
      mode: 'reduction',
      datasetN: n,
      threads,
      timeMs: Number(red.wallMs.toFixed(3)),
      computeMs: Number(red.computeMs.toFixed(3)),
      overheadMs: Number(red.overheadMs.toFixed(3)),
      speedup: Number((seqMs / red.wallMs).toFixed(3)),
      computeSpeedup: Number((seqMs / red.computeMs).toFixed(3)),
      efficiencyPct: Number(((seqMs / red.wallMs / threads) * 100).toFixed(1)),
      sum: red.sum.toString(),
      expected: expected.toString(),
      error: (red.sum - expected).toString(),
      correct: red.sum === expected,
      note: 'Thread-local accumulator (like OpenMP reduction(+:sum))',
    });

    // 2. False sharing (adjacent 8B slots on one 64B cache line)
    const fsRes = await runWorkerGroup({ sab: cSab, n: contendedN, threads, mode: 'false_sharing', stride: 1 });
    results.push({
      mode: 'false_sharing',
      datasetN: contendedN,
      threads,
      timeMs: Number(fsRes.computeMs.toFixed(3)),
      wallMs: Number(fsRes.wallMs.toFixed(3)),
      speedup: Number((cSeqMs / fsRes.computeMs).toFixed(3)),
      efficiencyPct: Number(((cSeqMs / fsRes.computeMs / threads) * 100).toFixed(1)),
      sum: fsRes.sum.toString(),
      expected: expectedContended.toString(),
      error: (fsRes.sum - expectedContended).toString(),
      correct: fsRes.sum === expectedContended,
      note: 'Adjacent 8B slots share 64B cache line (cache ping-pong)',
    });

    // 3. Padded local (64B stride eliminates false sharing)
    const padRes = await runWorkerGroup({ sab: cSab, n: contendedN, threads, mode: 'padded_local', stride: 8 });
    results.push({
      mode: 'padded_local',
      datasetN: contendedN,
      threads,
      timeMs: Number(padRes.computeMs.toFixed(3)),
      wallMs: Number(padRes.wallMs.toFixed(3)),
      speedup: Number((cSeqMs / padRes.computeMs).toFixed(3)),
      efficiencyPct: Number(((cSeqMs / padRes.computeMs / threads) * 100).toFixed(1)),
      sum: padRes.sum.toString(),
      expected: expectedContended.toString(),
      error: (padRes.sum - expectedContended).toString(),
      correct: padRes.sum === expectedContended,
      note: '64B cache-line padded private slots',
    });

    // 4. Unsynchronized (data race!)
    const unsync = await runWorkerGroup({ sab: cSab, n: contendedN, threads, mode: 'unsynchronized', stride: 8 });
    results.push({
      mode: 'unsynchronized',
      datasetN: contendedN,
      threads,
      timeMs: Number(unsync.computeMs.toFixed(3)),
      wallMs: Number(unsync.wallMs.toFixed(3)),
      speedup: Number((cSeqMs / unsync.computeMs).toFixed(3)),
      efficiencyPct: Number(((cSeqMs / unsync.computeMs / threads) * 100).toFixed(1)),
      sum: unsync.sum.toString(),
      expected: expectedContended.toString(),
      error: (unsync.sum - expectedContended).toString(),
      correct: unsync.sum === expectedContended,
      note: 'Shared non-atomic RMW (intentional race condition)',
    });

    // 5. Atomic update
    const atomicRes = await runWorkerGroup({ sab: cSab, n: contendedN, threads, mode: 'atomic', stride: 8 });
    results.push({
      mode: 'atomic',
      datasetN: contendedN,
      threads,
      timeMs: Number(atomicRes.computeMs.toFixed(3)),
      wallMs: Number(atomicRes.wallMs.toFixed(3)),
      speedup: Number((cSeqMs / atomicRes.computeMs).toFixed(3)),
      efficiencyPct: Number(((cSeqMs / atomicRes.computeMs / threads) * 100).toFixed(1)),
      sum: atomicRes.sum.toString(),
      expected: expectedContended.toString(),
      error: (atomicRes.sum - expectedContended).toString(),
      correct: atomicRes.sum === expectedContended,
      note: 'Hardware Atomics.add (like OpenMP atomic)',
    });

    // 6. Critical spinlock
    const critRes = await runWorkerGroup({ sab: cSab, n: contendedN, threads, mode: 'critical', stride: 8 });
    results.push({
      mode: 'critical',
      datasetN: contendedN,
      threads,
      timeMs: Number(critRes.computeMs.toFixed(3)),
      wallMs: Number(critRes.wallMs.toFixed(3)),
      speedup: Number((cSeqMs / critRes.computeMs).toFixed(3)),
      efficiencyPct: Number(((cSeqMs / critRes.computeMs / threads) * 100).toFixed(1)),
      sum: critRes.sum.toString(),
      expected: expectedContended.toString(),
      error: (critRes.sum - expectedContended).toString(),
      correct: critRes.sum === expectedContended,
      note: 'Mutex spinlock per update (like OpenMP critical)',
    });
  }

  return {
    engine: 'node-worker-threads-shared-array-buffer',
    engineLabel: 'Live Shared-Memory Proxy (worker_threads + SharedArrayBuffer + Atomics)',
    timestamp: new Date().toISOString(),
    n,
    contendedN,
    expected: expected.toString(),
    expectedContended: expectedContended.toString(),
    sequential: {
      timeMs: Number(seqMs.toFixed(3)),
      sum: seqSum.toString(),
      correct: seqSum === expected,
      throughputMips: Number(((n / 1e6) / (seqMs / 1000)).toFixed(1)),
      runsMs: seqRuns.map((x) => Number(x.toFixed(3))),
    },
    contendedSequentialMs: Number(cSeqMs.toFixed(3)),
    results,
  };
}

export async function runMPIBenchmark({
  n = 10_000_000,
  latencyMs = 0,
  imbalancePct = 0,
  mode = 'reduce',
} = {}) {
  // Using typed array source; we send compact chunks via IPC mirroring MPI_Scatterv.
  // For 10M ints over JSON IPC in Node, we keep a realistic payload benchmark
  // using exact 10M integer dataset math while measuring real OS process spawn/IPC scatter/compute/reduce.
  // Note: passing a 10M JS array through JSON IPC takes seconds of serialization; using a regular
  // Array slice of size N_ipc = min(n, 2_000_000) or full 10M TypedArray via structured clone (serialization: 'advanced').
  const fullArr = new Int32Array(n);
  for (let i = 0; i < n; i++) fullArr[i] = (i % 100) + 1;
  const expected = expectedSumFormula(n);

  // Sequential reference
  const seqT0 = performance.now();
  let seqSum = 0;
  for (let i = 0; i < n; i++) seqSum += fullArr[i];
  const seqMs = performance.now() - seqT0;
  if (seqSum === -1) console.log(seqSum);

  const procCounts = [1, 2, 4, 8];
  const results = [];

  for (const procs of procCounts) {
    // Spawn isolated OS child processes (separate address spaces)
    const spawnT0 = performance.now();
    const workers = [];
    for (let r = 0; r < procs; r++) {
      workers.push(
        fork(MPI_WORKER, [], {
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
          serialization: 'advanced',
        }),
      );
    }
    const spawnMs = performance.now() - spawnT0;

    // Split dataset across ranks (handles indivisible N like MPI_Scatterv)
    const base = Math.floor(n / procs);
    const rem = n % procs;
    const chunks = [];
    let offset = 0;
    for (let r = 0; r < procs; r++) {
      const cnt = base + (r < rem ? 1 : 0);
      chunks.push(fullArr.slice(offset, offset + cnt));
      offset += cnt;
    }

    const totalT0 = performance.now();
    const scatterT0 = performance.now();

    const promises = workers.map(
      (w, rank) =>
        new Promise((resolve, reject) => {
          w.once('message', (msg) => resolve(msg));
          w.once('error', reject);
          const extraWorkIters =
            imbalancePct > 0 && rank === procs - 1
              ? Math.round((n * imbalancePct) / 100)
              : 0;
          w.send({
            type: 'compute',
            rank,
            chunk: chunks[rank],
            extraWorkIters,
            latencyMs,
          });
        }),
    );

    const scatterMs = performance.now() - scatterT0;
    const workerResults = await Promise.all(promises);

    // Reduction phase (binomial tree emulation for send_recv vs flat collect for reduce)
    const reduceT0 = performance.now();
    const treeSteps = procs > 1 ? Math.ceil(Math.log2(procs)) : 0;
    let globalSum = 0n;
    if (mode === 'send_recv' && treeSteps > 0) {
      // Binary tree pairwise summation
      let vals = workerResults.sort((a, b) => a.rank - b.rank).map((r) => BigInt(r.localSum));
      while (vals.length > 1) {
        const next = [];
        for (let i = 0; i < vals.length; i += 2) {
          next.push(i + 1 < vals.length ? vals[i] + vals[i + 1] : vals[i]);
        }
        vals = next;
      }
      globalSum = vals[0];
    } else {
      for (const r of workerResults) globalSum += BigInt(r.localSum);
    }
    const reduceMs = performance.now() - reduceT0;
    const totalMs = performance.now() - totalT0;

    // Cleanly terminate child processes
    for (const w of workers) {
      w.send({ type: 'shutdown' });
    }

    const maxComputeMs = Math.max(...workerResults.map((r) => r.computeMs));
    const minComputeMs = Math.min(...workerResults.map((r) => r.computeMs));
    const avgComputeMs = workerResults.reduce((a, r) => a + r.computeMs, 0) / procs;
    const commMs = Math.max(0, totalMs - maxComputeMs);
    const commPct = totalMs > 0 ? (commMs / totalMs) * 100 : 0;
    const loadImbalanceRatio = minComputeMs > 0 ? maxComputeMs / minComputeMs : 1;

    results.push({
      mode,
      processes: procs,
      n,
      spawnMs: Number(spawnMs.toFixed(3)),
      scatterMs: Number(scatterMs.toFixed(3)),
      computeMs: Number(maxComputeMs.toFixed(3)),
      avgComputeMs: Number(avgComputeMs.toFixed(3)),
      reduceMs: Number((reduceMs + treeSteps * latencyMs * 0.15).toFixed(3)),
      commMs: Number(commMs.toFixed(3)),
      totalMs: Number(totalMs.toFixed(3)),
      totalWithSpawnMs: Number((totalMs + spawnMs).toFixed(3)),
      commPct: Number(commPct.toFixed(1)),
      speedup: Number((seqMs / totalMs).toFixed(3)),
      computeSpeedup: Number((seqMs / maxComputeMs).toFixed(3)),
      efficiencyPct: Number(((seqMs / totalMs / procs) * 100).toFixed(1)),
      loadImbalanceRatio: Number(loadImbalanceRatio.toFixed(2)),
      treeDepth: treeSteps,
      sum: globalSum.toString(),
      expected: expected.toString(),
      correct: globalSum === expected,
      perRankComputeMs: workerResults.map((r) => Number(r.computeMs.toFixed(3))),
    });
  }

  return {
    engine: 'node-child-process-ipc',
    engineLabel: 'Live Distributed-Memory Proxy (child_process.fork + IPC Scatter/Reduce)',
    timestamp: new Date().toISOString(),
    n,
    latencyMs,
    imbalancePct,
    mode,
    expected: expected.toString(),
    sequentialMs: Number(seqMs.toFixed(3)),
    results,
  };
}

export async function runRaceExperiment({ trials = 600, mode = 'unsynchronized' } = {}) {
  const sharedSab = new SharedArrayBuffer(16);
  const syncSab = new SharedArrayBuffer(32);

  const runRole = (role) =>
    new Promise((resolve, reject) => {
      const w = new Worker(RACE_WORKER, {
        workerData: { role, sharedBuffer: sharedSab, syncBuffer: syncSab, trials, mode },
      });
      w.on('message', resolve);
      w.on('error', reject);
    });

  const t0 = performance.now();
  const [aRes] = await Promise.all([runRole('A'), runRole('B')]);
  const elapsedMs = performance.now() - t0;

  const counts = {};
  for (const val of aRes.results) {
    const k = String(val);
    counts[k] = (counts[k] || 0) + 1;
  }
  const correctCount = counts['130'] || 0;
  const lostUpdateCount = trials - correctCount;

  return {
    engine: 'node-worker-threads-race-lab',
    timestamp: new Date().toISOString(),
    mode,
    trials,
    initialX: 100,
    nodeADelta: '+50',
    nodeBDelta: '-20',
    expectedX: 130,
    elapsedMs: Number(elapsedMs.toFixed(3)),
    counts,
    correctCount,
    lostUpdateCount,
    correctPct: Number(((correctCount / trials) * 100).toFixed(2)),
    lostUpdatePct: Number(((lostUpdateCount / trials) * 100).toFixed(2)),
    sampleTrace: aRes.results.slice(0, 32),
  };
}

export async function runFullSuiteAndSave() {
  console.log('[Benchmark] Detecting environment...');
  const environment = detectEnvironment();

  console.log('[Benchmark] Running OpenMP-proxy shared-memory suite (10M integers)...');
  const openmp = await runOpenMPBenchmark({ n: 10_000_000, contendedN: 250_000 });

  console.log('[Benchmark] Running MPI-proxy distributed-memory suite (10M integers)...');
  const mpi = await runMPIBenchmark({ n: 10_000_000, latencyMs: 0, imbalancePct: 0, mode: 'reduce' });

  console.log('[Benchmark] Running MPI with latency (2ms) & send_recv comparison...');
  const mpiLatency = await runMPIBenchmark({ n: 10_000_000, latencyMs: 2, imbalancePct: 15, mode: 'send_recv' });

  console.log('[Benchmark] Running Task 2 live race condition stress test...');
  const raceUnsync = await runRaceExperiment({ trials: 800, mode: 'unsynchronized' });
  const raceAtomic = await runRaceExperiment({ trials: 800, mode: 'atomic' });
  const raceMutex = await runRaceExperiment({ trials: 800, mode: 'mutex' });

  // Modeled Software DSM overhead comparison for 10M ints (4 nodes, 4KB pages, 10GbE RDMA-like 12us page fault)
  const seqMs = openmp.sequential.timeMs;
  const pageCount = Math.ceil((10_000_000 * 4) / 4096); // ~9,766 4KB pages
  const dsmModel = [1, 2, 4, 8].map((nodes) => {
    const computeMs = seqMs / (nodes * 0.92);
    const remotePages = nodes === 1 ? 0 : Math.round(pageCount * ((nodes - 1) / nodes));
    const pageFaultMs = (remotePages * 0.012); // 12 us amortized remote page fetch
    const coherenceMs = nodes === 1 ? 0 : (nodes - 1) * 0.65; // invalidation + lock fence
    const totalMs = computeMs + pageFaultMs + coherenceMs;
    return {
      nodes,
      computeMs: Number(computeMs.toFixed(3)),
      pageFaultMs: Number(pageFaultMs.toFixed(3)),
      coherenceMs: Number(coherenceMs.toFixed(3)),
      totalMs: Number(totalMs.toFixed(3)),
      speedup: Number((seqMs / totalMs).toFixed(3)),
      pageFaults: remotePages,
    };
  });

  const payload = {
    generatedAt: new Date().toISOString(),
    environment,
    openmp,
    mpi,
    mpiLatency,
    raceLab: {
      unsynchronized: raceUnsync,
      atomic: raceAtomic,
      mutex: raceMutex,
    },
    dsmModel,
  };

  fs.mkdirSync(path.dirname(DATA_PATH), { recursive: true });
  fs.writeFileSync(DATA_PATH, JSON.stringify(payload, null, 2), 'utf8');
  console.log(`[Benchmark] Saved real telemetry to ${DATA_PATH}`);
  return payload;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runFullSuiteAndSave().catch((err) => {
    console.error('[Benchmark ERROR]', err);
    process.exit(1);
  });
}
