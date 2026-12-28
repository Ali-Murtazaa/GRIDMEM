import { Worker } from 'node:worker_threads';
import { fork, execFile, execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OMP_WORKER = path.join(__dirname, 'workers', 'omp_worker.mjs');
const MPI_WORKER = path.join(__dirname, 'workers', 'mpi_worker.mjs');
const RACE_WORKER = path.join(__dirname, 'workers', 'race_worker.mjs');
const DATA_PATH = path.join(ROOT_DIR, 'data', 'latest_results.json');
const BIN_DIR = path.join(ROOT_DIR, 'cpp', 'bin');
const EXE = process.platform === 'win32' ? '.exe' : '';

const NATIVE_BINS = {
  sequential: path.join(BIN_DIR, `sequential_sum${EXE}`),
  openmp: path.join(BIN_DIR, `openmp_sum${EXE}`),
  mpi: path.join(BIN_DIR, `mpi_sum${EXE}`),
  dsmPrototype: path.join(BIN_DIR, `dsm_prototype${EXE}`),
};

const EXTRA_BIN_DIRS = process.platform === 'win32'
  ? ['C:\\msys64\\ucrt64\\bin', 'C:\\msys64\\mingw64\\bin', 'C:\\Program Files\\Microsoft MPI\\Bin']
  : [];

export function expectedSumFormula(n) {
  const fullBlocks = Math.floor(n / 100);
  const rem = n % 100;
  return BigInt(fullBlocks) * 5050n + BigInt((rem * (rem + 1)) / 2);
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function buildNativeEnv() {
  const env = { ...process.env };
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const existing = env[pathKey] || '';
  const toPrepend = EXTRA_BIN_DIRS.filter((d) => fs.existsSync(d) && !existing.toLowerCase().includes(d.toLowerCase()));
  if (toPrepend.length > 0) {
    env[pathKey] = [...toPrepend, existing].join(path.delimiter);
  }
  return env;
}

function execFileAsync(file, args, { timeout = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, {
      env: buildNativeEnv(),
      timeout,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      shell: false,
    }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr || stdout || err.message || '').trim().slice(0, 400);
        return reject(new Error(`${path.basename(file)} failed: ${msg}`));
      }
      resolve({ stdout, stderr });
    });
  });
}

function createDataset(n) {
  const sab = new SharedArrayBuffer(n * Int32Array.BYTES_PER_ELEMENT);
  const arr = new Int32Array(sab);
  for (let i = 0; i < n; i++) {
    arr[i] = (i % 100) + 1;
  }
  return { sab, arr };
}

function checkCmd(cmd, fallbacks = []) {
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', [cmd], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
      shell: false,
    });
    const first = out.toString().trim().split(/\r?\n/)[0];
    if (first) return first;
  } catch {
    // ignore and check known paths
  }
  for (const p of fallbacks) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

export function detectEnvironment() {
  const cpus = os.cpus();
  const gcc = checkCmd('gcc', ['C:\\msys64\\ucrt64\\bin\\gcc.exe', 'C:\\msys64\\mingw64\\bin\\gcc.exe']);
  const gpp = checkCmd('g++', ['C:\\msys64\\ucrt64\\bin\\g++.exe', 'C:\\msys64\\mingw64\\bin\\g++.exe']);
  const mpiexec = checkCmd('mpiexec', [
    process.env.MSMPI_BIN ? path.join(process.env.MSMPI_BIN, 'mpiexec.exe') : null,
    'C:\\Program Files\\Microsoft MPI\\Bin\\mpiexec.exe',
  ]);
  const mpicc = checkCmd('mpicc');
  const msmpiInc = fs.existsSync('C:\\Program Files (x86)\\Microsoft SDKs\\MPI\\Include\\mpi.h')
    ? 'C:\\Program Files (x86)\\Microsoft SDKs\\MPI\\Include'
    : null;
  const msmpiLib = fs.existsSync('C:\\Program Files (x86)\\Microsoft SDKs\\MPI\\Lib\\x64\\msmpi.lib')
    ? 'C:\\Program Files (x86)\\Microsoft SDKs\\MPI\\Lib\\x64'
    : null;

  const compiledBinaries = {
    sequential: fs.existsSync(NATIVE_BINS.sequential),
    openmp: fs.existsSync(NATIVE_BINS.openmp),
    mpi: fs.existsSync(NATIVE_BINS.mpi),
    dsmPrototype: fs.existsSync(NATIVE_BINS.dsmPrototype),
  };

  return {
    platform: os.platform(),
    arch: os.arch(),
    cpuModel: cpus[0]?.model?.trim() || 'Unknown CPU',
    logicalCores: cpus.length,
    totalMemGB: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
    nodeVersion: process.version,
    nativeToolchain: { gcc, gpp, mpicc, mpiexec, msmpiInc, msmpiLib },
    compiledBinaries,
    nativeReady: compiledBinaries.openmp && compiledBinaries.mpi && Boolean(mpiexec),
    proxyEngineActive: !(compiledBinaries.openmp && compiledBinaries.mpi && Boolean(mpiexec)),
  };
}

async function runNativeOpenMPBenchmark({ n = 10_000_000, contendedN = 250_000, runs = 5 } = {}) {
  if (!fs.existsSync(NATIVE_BINS.openmp)) {
    throw new Error(`Compiled binary not found: ${NATIVE_BINS.openmp}`);
  }
  const args = ['-n', String(n), '--contended-n', String(contendedN), '-r', String(runs), '--all', '--json'];
  const { stdout } = await execFileAsync(NATIVE_BINS.openmp, args, { timeout: 120_000 });
  const parsed = JSON.parse(stdout.trim());

  const seqMs = Number(parsed.sequential.time_ms);
  const notes = {
    reduction: 'Native #pragma omp parallel for reduction(+:sum)',
    unsynchronized: 'Native shared non-atomic RMW (intentional data race)',
    false_sharing: 'Native adjacent 8B slots sharing 64B cache line',
    padded_local: 'Native 64B cache-line padded private slots',
    atomic: 'Native #pragma omp atomic update (on contendedN)',
    critical: 'Native #pragma omp critical mutex (on contendedN)',
  };

  const results = parsed.results.map((r) => ({
    mode: r.mode,
    datasetN: Number(r.dataset_n),
    threads: Number(r.threads),
    timeMs: Number(Number(r.time_ms).toFixed(3)),
    computeMs: Number(Number(r.time_ms).toFixed(3)),
    overheadMs: 0,
    speedup: Number(Number(r.speedup).toFixed(3)),
    computeSpeedup: Number(Number(r.speedup).toFixed(3)),
    efficiencyPct: Number(Number(r.efficiency_pct).toFixed(1)),
    sum: String(r.sum),
    expected: String(r.expected),
    error: String(r.error),
    correct: Boolean(r.correct),
    runsMs: Array.isArray(r.runs_ms) ? r.runs_ms : [],
    note: notes[r.mode] || 'Native OpenMP measurement',
  }));

  return {
    engine: 'native-c-openmp',
    resultSource: 'Native',
    engineLabel: `Native C/OpenMP (openmp_sum.exe, median of ${runs} runs)`,
    runs,
    aggregation: 'median',
    fallbackReason: null,
    timestamp: new Date().toISOString(),
    n: Number(parsed.n),
    contendedN: Number(parsed.contended_n),
    expected: String(parsed.expected),
    expectedContended: String(parsed.expected_contended),
    sequential: {
      timeMs: Number(seqMs.toFixed(3)),
      sum: String(parsed.sequential.sum),
      correct: Boolean(parsed.sequential.correct),
      throughputMips: seqMs > 0 ? Number(((Number(parsed.n) / 1e6) / (seqMs / 1000)).toFixed(1)) : 0,
      runsMs: Array.isArray(parsed.sequential.runs_ms) ? parsed.sequential.runs_ms : [],
    },
    contendedSequentialMs: Number(Number(parsed.contended_sequential_ms).toFixed(3)),
    results,
  };
}

async function runNativeMPIBenchmark({ n = 10_000_000, mode = 'reduce', runs = 5 } = {}) {
  const env = detectEnvironment();
  const mpiexec = env.nativeToolchain.mpiexec;
  if (!mpiexec) throw new Error('mpiexec not found on system');
  if (!fs.existsSync(NATIVE_BINS.mpi)) throw new Error(`Compiled binary not found: ${NATIVE_BINS.mpi}`);

  let seqMs = null;
  if (fs.existsSync(NATIVE_BINS.sequential)) {
    const seqOut = await execFileAsync(NATIVE_BINS.sequential, ['-n', String(n), '-r', String(runs), '--json']);
    const seqJson = JSON.parse(seqOut.stdout.trim());
    seqMs = Number(seqJson.avg_ms);
  }

  const procCounts = [1, 2, 4, 8];
  const results = [];
  const expected = expectedSumFormula(n);

  for (const procs of procCounts) {
    const samples = [];
    for (let r = 0; r < runs; r++) {
      const args = ['-n', String(procs), NATIVE_BINS.mpi, '-n', String(n), '--mode', mode, '--json'];
      const { stdout } = await execFileAsync(mpiexec, args, { timeout: 60_000 });
      const line = stdout.trim().split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));
      if (!line) throw new Error(`No JSON output from mpi_sum.exe (np=${procs})`);
      samples.push(JSON.parse(line));
    }

    const scatterMs = median(samples.map((s) => Number(s.scatter_ms)));
    const computeMs = median(samples.map((s) => Number(s.compute_ms)));
    const avgComputeMs = median(samples.map((s) => Number(s.avg_compute_ms ?? s.compute_ms)));
    const reduceMs = median(samples.map((s) => Number(s.reduce_ms)));
    const totalMs = median(samples.map((s) => Number(s.total_ms)));
    const commMs = Math.max(0, totalMs - computeMs);
    const commPct = totalMs > 0 ? Math.min(100, (commMs / totalMs) * 100) : 0;
    const imbRatio = median(samples.map((s) => Number(s.load_imbalance_ratio ?? 1)));
    const treeDepth = procs > 1 ? Math.ceil(Math.log2(procs)) : 0;

    if (seqMs === null && procs === 1) seqMs = computeMs;
    const refSeqMs = seqMs ?? computeMs;

    const perRankComputeMs = [];
    for (let k = 0; k < procs; k++) {
      const vals = samples
        .map((s) => (Array.isArray(s.per_rank_compute_ms) ? Number(s.per_rank_compute_ms[k]) : NaN))
        .filter((v) => Number.isFinite(v));
      perRankComputeMs.push(vals.length ? Number(median(vals).toFixed(3)) : Number(computeMs.toFixed(3)));
    }

    const last = samples[samples.length - 1];
    const allCorrect = samples.every((s) => Boolean(s.correct));

    results.push({
      mode,
      processes: procs,
      n,
      spawnMs: 0,
      scatterMs: Number(scatterMs.toFixed(3)),
      computeMs: Number(computeMs.toFixed(3)),
      avgComputeMs: Number(avgComputeMs.toFixed(3)),
      reduceMs: Number(reduceMs.toFixed(3)),
      commMs: Number(commMs.toFixed(3)),
      totalMs: Number(totalMs.toFixed(3)),
      totalWithSpawnMs: Number(totalMs.toFixed(3)),
      commPct: Number(commPct.toFixed(1)),
      speedup: totalMs > 0 ? Number((refSeqMs / totalMs).toFixed(3)) : 0,
      computeSpeedup: computeMs > 0 ? Number((refSeqMs / computeMs).toFixed(3)) : 0,
      efficiencyPct: totalMs > 0 ? Number((((refSeqMs / totalMs) / procs) * 100).toFixed(1)) : 0,
      loadImbalanceRatio: Number(imbRatio.toFixed(2)),
      treeDepth,
      sum: String(last.sum),
      expected: expected.toString(),
      correct: allCorrect,
      perRankComputeMs,
      totalRunsMs: samples.map((s) => Number(Number(s.total_ms).toFixed(3))),
    });
  }

  return {
    engine: 'native-c-mpi',
    resultSource: 'Native',
    engineLabel: `Native C/MS-MPI (mpi_sum.exe, mode=${mode}, median of ${runs} runs)`,
    runs,
    aggregation: 'median',
    fallbackReason: null,
    timestamp: new Date().toISOString(),
    n,
    latencyMs: 0,
    imbalancePct: 0,
    mode,
    expected: expected.toString(),
    sequentialMs: Number((seqMs ?? results[0].computeMs).toFixed(3)),
    results,
  };
}

function runWorkerGroup({ sab, n, threads, mode, stride = 8 }) {
  return new Promise((resolve, reject) => {
    const resultSab = new SharedArrayBuffer(Math.max(threads, 8) * 64);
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

export async function runDemoOpenMPBenchmark({ n = 10_000_000, contendedN = 250_000, fallbackReason = null } = {}) {
  const { sab, arr } = createDataset(n);
  const expected = expectedSumFormula(n);
  const expectedContended = expectedSumFormula(contendedN);

  let warm = 0;
  for (let i = 0; i < n; i++) warm += arr[i];
  if (warm === -1) console.log(warm);

  const seqRuns = [];
  let seqSum = 0n;
  for (let r = 0; r < 5; r++) {
    const t0 = performance.now();
    let s = 0;
    for (let i = 0; i < n; i++) s += arr[i];
    seqRuns.push(performance.now() - t0);
    seqSum = BigInt(s);
  }
  const seqMs = median(seqRuns);

  const { sab: cSab, arr: cArr } = createDataset(contendedN);
  const cSeqT0 = performance.now();
  let cSum = 0;
  for (let i = 0; i < contendedN; i++) cSum += cArr[i];
  const cSeqMs = Math.max(0.05, performance.now() - cSeqT0);
  if (cSum === -1) console.log(cSum);

  const threadCounts = [1, 2, 4, 8];
  const results = [];

  for (const threads of threadCounts) {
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
      note: 'Demo thread-local accumulator (Node worker_threads)',
    });

    const configs = [
      { mode: 'false_sharing', workerMode: 'false_sharing', stride: 1, note: 'Demo adjacent 8B slots (Node worker_threads)' },
      { mode: 'padded_local', workerMode: 'padded_local', stride: 8, note: 'Demo 64B padded slots (Node worker_threads)' },
      { mode: 'unsynchronized', workerMode: 'unsynchronized', stride: 8, note: 'Demo non-atomic RMW race (Node worker_threads)' },
      { mode: 'atomic', workerMode: 'atomic', stride: 8, note: 'Demo Atomics.add (Node worker_threads)' },
      { mode: 'critical', workerMode: 'critical', stride: 8, note: 'Demo spinlock mutex (Node worker_threads)' },
    ];
    for (const cfg of configs) {
      const res = await runWorkerGroup({ sab: cSab, n: contendedN, threads, mode: cfg.workerMode, stride: cfg.stride });
      results.push({
        mode: cfg.mode,
        datasetN: contendedN,
        threads,
        timeMs: Number(res.computeMs.toFixed(3)),
        wallMs: Number(res.wallMs.toFixed(3)),
        speedup: Number((cSeqMs / res.computeMs).toFixed(3)),
        efficiencyPct: Number(((cSeqMs / res.computeMs / threads) * 100).toFixed(1)),
        sum: res.sum.toString(),
        expected: expectedContended.toString(),
        error: (res.sum - expectedContended).toString(),
        correct: res.sum === expectedContended,
        note: cfg.note,
      });
    }
  }

  return {
    engine: 'node-worker-threads-shared-array-buffer',
    resultSource: 'Demo',
    engineLabel: 'Demo Shared-Memory Fallback (Node worker_threads + SharedArrayBuffer)',
    runs: 1,
    aggregation: 'single-demo',
    fallbackReason,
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

export async function runDemoMPIBenchmark({
  n = 10_000_000,
  latencyMs = 0,
  imbalancePct = 0,
  mode = 'reduce',
  fallbackReason = null,
} = {}) {
  const fullArr = new Int32Array(n);
  for (let i = 0; i < n; i++) fullArr[i] = (i % 100) + 1;
  const expected = expectedSumFormula(n);

  const seqT0 = performance.now();
  let seqSum = 0;
  for (let i = 0; i < n; i++) seqSum += fullArr[i];
  const seqMs = performance.now() - seqT0;
  if (seqSum === -1) console.log(seqSum);

  const procCounts = [1, 2, 4, 8];
  const results = [];

  for (const procs of procCounts) {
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

    const reduceT0 = performance.now();
    const treeSteps = procs > 1 ? Math.ceil(Math.log2(procs)) : 0;
    let globalSum = 0n;
    if (mode === 'send_recv' && treeSteps > 0) {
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
    resultSource: 'Demo',
    engineLabel: 'Demo Distributed-Memory Fallback (Node child_process.fork + IPC)',
    runs: 1,
    aggregation: 'single-demo',
    fallbackReason,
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

export async function runOpenMPBenchmark({ n = 10_000_000, contendedN = 250_000, runs = 5 } = {}) {
  try {
    return await runNativeOpenMPBenchmark({ n, contendedN, runs });
  } catch (err) {
    console.warn(`[OpenMP Fallback -> Demo] ${err.message}`);
    return await runDemoOpenMPBenchmark({ n, contendedN, fallbackReason: err.message });
  }
}

export async function runMPIBenchmark({
  n = 10_000_000,
  latencyMs = 0,
  imbalancePct = 0,
  mode = 'reduce',
  runs = 5,
} = {}) {
  if (latencyMs > 0 || imbalancePct > 0) {
    return await runDemoMPIBenchmark({
      n,
      latencyMs,
      imbalancePct,
      mode,
      fallbackReason: 'Injected latency/imbalance uses the Node.js Demo proxy (native MPI measures real un-injected runtime).',
    });
  }
  const safeMode = ['reduce', 'allreduce', 'send_recv'].includes(mode) ? mode : 'reduce';
  try {
    return await runNativeMPIBenchmark({ n, mode: safeMode, runs });
  } catch (err) {
    console.warn(`[MPI Fallback -> Demo] ${err.message}`);
    return await runDemoMPIBenchmark({ n, latencyMs, imbalancePct, mode: safeMode, fallbackReason: err.message });
  }
}

export async function runRaceExperiment({ trials = 800, mode = 'unsynchronized' } = {}) {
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
    resultSource: 'Demo',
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

  console.log('[Benchmark] Running OpenMP suite (10M integers, 5-run median)...');
  const openmp = await runOpenMPBenchmark({ n: 10_000_000, contendedN: 250_000, runs: 5 });

  console.log('[Benchmark] Running MPI suite (10M integers, reduce, 5-run median)...');
  const mpi = await runMPIBenchmark({ n: 10_000_000, latencyMs: 0, imbalancePct: 0, mode: 'reduce', runs: 5 });

  console.log('[Benchmark] Running MPI send_recv binary-tree comparison (10M integers, 5-run median)...');
  const mpiSendRecv = await runMPIBenchmark({ n: 10_000_000, latencyMs: 0, imbalancePct: 0, mode: 'send_recv', runs: 5 });

  console.log('[Benchmark] Running Task 2 live race condition stress test (Node Demo)...');
  const raceUnsync = await runRaceExperiment({ trials: 800, mode: 'unsynchronized' });
  const raceAtomic = await runRaceExperiment({ trials: 800, mode: 'atomic' });
  const raceMutex = await runRaceExperiment({ trials: 800, mode: 'mutex' });

  // Modeled Software DSM overhead comparison (clearly tagged Simulated)
  const seqMs = openmp.sequential.timeMs;
  const pageCount = Math.ceil((10_000_000 * 4) / 4096);
  const dsmModel = [1, 2, 4, 8].map((nodes) => {
    const computeMs = seqMs / (nodes * 0.92);
    const remotePages = nodes === 1 ? 0 : Math.round(pageCount * ((nodes - 1) / nodes));
    const pageFaultMs = remotePages * 0.012;
    const coherenceMs = nodes === 1 ? 0 : (nodes - 1) * 0.65;
    const totalMs = computeMs + pageFaultMs + coherenceMs;
    return {
      nodes,
      resultSource: 'Simulated',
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
    mpiSendRecv,
    mpiDemo: null,
    raceLab: {
      unsynchronized: raceUnsync,
      atomic: raceAtomic,
      mutex: raceMutex,
    },
    dsmModel,
  };

  fs.mkdirSync(path.dirname(DATA_PATH), { recursive: true });
  fs.writeFileSync(DATA_PATH, JSON.stringify(payload, null, 2), 'utf8');
  console.log(`[Benchmark] Saved telemetry (OpenMP=${openmp.resultSource}, MPI=${mpi.resultSource}, DSM=Simulated) to ${DATA_PATH}`);
  return payload;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runFullSuiteAndSave().catch((err) => {
    console.error('[Benchmark ERROR]', err);
    process.exit(1);
  });
}
