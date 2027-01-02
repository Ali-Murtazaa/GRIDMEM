// server/cluster/scheduler.mjs
// Phase 4: Explainable rule-based & measured-history workload analyzer and scheduler.
// Separates Measured inputs from Estimated costs. Never fabricates data or uses ML without data.
import fs from 'node:fs';
import path from 'node:path';
import { EVIDENCE_LABELS } from './protocol.mjs';
import { canPartitionWorkload, estimateWorkloadBytes } from './workloads.mjs';

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export class ClusterScheduler {
  constructor({ historyPath } = {}) {
    this.historyPath = historyPath || null;
    this.history = []; // [{ workload, workerId, workUnits, execMs, timestamp }]
    this._loadHistory();
  }

  _loadHistory() {
    if (!this.historyPath || !fs.existsSync(this.historyPath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.historyPath, 'utf8'));
      if (Array.isArray(raw)) this.history = raw.slice(-500);
    } catch {
      this.history = [];
    }
  }

  _saveHistory() {
    if (!this.historyPath) return;
    try {
      fs.mkdirSync(path.dirname(this.historyPath), { recursive: true });
      fs.writeFileSync(this.historyPath, JSON.stringify(this.history.slice(-500), null, 2), 'utf8');
    } catch {
      // non-fatal
    }
  }

  recordMeasurement({ workload, workerId, workUnits, execMs, mode }) {
    if (!workload || !workerId || !Number.isFinite(workUnits) || workUnits <= 0 || !Number.isFinite(execMs) || execMs <= 0) {
      return;
    }
    this.history.push({
      workload,
      workerId,
      mode: mode || 'single',
      workUnits,
      execMs: Number(execMs.toFixed(3)),
      unitsPerMs: workUnits / execMs,
      timestamp: new Date().toISOString(),
    });
    if (this.history.length > 500) this.history = this.history.slice(-500);
    this._saveHistory();
  }

  _getWorkUnits(workload, params) {
    if (workload === 'parallel_sum') return params.n;
    if (workload === 'matrix_multiply') return params.size * params.size * params.size;
    if (workload === 'heat_stencil') return params.n * params.iters;
    return 1;
  }

  _estimateComputeMs(workload, workUnits, worker) {
    const samples = this.history
      .filter((h) => h.workload === workload && h.workerId === worker.id)
      .slice(-10)
      .map((h) => h.unitsPerMs);
    if (samples.length > 0) {
      const medRate = median(samples);
      return {
        ms: workUnits / medRate,
        source: EVIDENCE_LABELS.MEASURED,
        sampleCount: samples.length,
      };
    }
    // Transparent baseline heuristic when no historical run exists yet (clearly labeled Estimated)
    const cores = Math.max(1, worker.resources?.logicalCores || 1);
    const defaultRate = workload === 'parallel_sum'
      ? 250_000 * Math.min(cores, 4) * 0.6 // units/ms
      : workload === 'matrix_multiply'
        ? 80_000 * Math.min(cores, 4) * 0.6
        : 60_000;
    return {
      ms: workUnits / defaultRate,
      source: EVIDENCE_LABELS.ESTIMATED,
      sampleCount: 0,
    };
  }

  _requiredRamMB(workload, params) {
    const dataMB = estimateWorkloadBytes(workload, params) / (1024 * 1024);
    return Math.max(32, Math.ceil(dataMB * 2 + 16));
  }

  _estimateNetworkMs(worker, payloadBytes = 4096) {
    const rttMs = typeof worker.rttMs === 'number' && Number.isFinite(worker.rttMs)
      ? worker.rttMs
      : 15; // Conservative estimate when RTT not yet measured
    const source = typeof worker.rttMs === 'number'
      ? EVIDENCE_LABELS.MEASURED
      : EVIDENCE_LABELS.ESTIMATED;
    // Assume 50 MB/s conservatively for LAN payload transfer
    const transferMs = (payloadBytes / (50 * 1024 * 1024)) * 1000;
    return { ms: rttMs * 2 + transferMs, source };
  }

  analyzeAndSchedule(job, onlineWorkers) {
    const { workload, mode, params, requiresGpu, preferredWorkers } = job;
    const reqRamMB = this._requiredRamMB(workload, params);
    const workUnits = this._getWorkUnits(workload, params);
    const partitionable = canPartitionWorkload(workload);

    // Hard feasibility filtering
    const feasible = [];
    const rejected = [];

    for (const w of onlineWorkers) {
      const supported = w.resources?.supportedWorkloads || [];
      if (!supported.includes(workload)) {
        rejected.push({ workerId: w.id, name: w.name, reason: `Executor does not support '${workload}'` });
        continue;
      }
      const freeRam = w.resources?.memoryFreeMB ?? null;
      if (freeRam !== null && freeRam < reqRamMB) {
        rejected.push({ workerId: w.id, name: w.name, reason: `Insufficient free RAM (${freeRam} MB < ${reqRamMB} MB required)` });
        continue;
      }
      if (requiresGpu && !w.resources?.gpu?.available) {
        rejected.push({ workerId: w.id, name: w.name, reason: 'GPU required but no compatible GPU detected' });
        continue;
      }
      if (preferredWorkers?.length > 0 && !preferredWorkers.includes(w.id)) {
        rejected.push({ workerId: w.id, name: w.name, reason: 'Excluded by preferredWorkers filter' });
        continue;
      }
      feasible.push(w);
    }

    if (feasible.length === 0) {
      return {
        feasible: false,
        error: 'No online compatible workers satisfy job requirements.',
        rejectedWorkers: rejected,
        mode: null,
        selectedWorkers: [],
        explanation: 'No feasible workers available. Ensure at least one worker agent is online and satisfies RAM/GPU requirements.',
      };
    }

    // Evaluate Single-Worker Plan (pick fastest feasible worker)
    const singleCandidates = feasible.map((w) => {
      const comp = this._estimateComputeMs(workload, workUnits, w);
      const net = this._estimateNetworkMs(w, 4096);
      const queueMs = (w.activeJobs || 0) * Math.max(5, comp.ms * 0.5);
      const totalMs = comp.ms + net.ms + queueMs;
      return {
        worker: w,
        computeMs: Number(comp.ms.toFixed(2)),
        computeSource: comp.source,
        sampleCount: comp.sampleCount,
        networkMs: Number(net.ms.toFixed(2)),
        networkSource: net.source,
        queueMs: Number(queueMs.toFixed(2)),
        totalMs: Number(totalMs.toFixed(2)),
      };
    }).sort((a, b) => a.totalMs - b.totalMs);

    const bestSingle = singleCandidates[0];

    // Evaluate Distributed Partitioned Plan (only if partitionable and >= 2 feasible workers)
    let distributedPlan = null;
    if (partitionable && feasible.length >= 2) {
      const chosen = singleCandidates.slice(0, Math.min(feasible.length, 8));
      const parts = chosen.length;
      const perPartUnits = workUnits / parts;
      const partEstimates = chosen.map((c) => {
        const comp = this._estimateComputeMs(workload, perPartUnits, c.worker);
        const net = this._estimateNetworkMs(c.worker, 4096);
        const queueMs = (c.worker.activeJobs || 0) * Math.max(5, comp.ms * 0.5);
        return {
          worker: c.worker,
          computeMs: comp.ms,
          networkMs: net.ms,
          queueMs,
          totalMs: comp.ms + net.ms + queueMs,
        };
      });
      const maxPartMs = Math.max(...partEstimates.map((e) => e.totalMs));
      const aggregationMs = parts * 0.8;
      const startupOverheadMs = parts * 12; // Outbound poll + dispatch coordination
      const totalMs = maxPartMs + aggregationMs + startupOverheadMs;
      distributedPlan = {
        workers: chosen.map((c) => c.worker),
        partCount: parts,
        maxPartMs: Number(maxPartMs.toFixed(2)),
        aggregationMs: Number(aggregationMs.toFixed(2)),
        startupOverheadMs: Number(startupOverheadMs.toFixed(2)),
        totalMs: Number(totalMs.toFixed(2)),
        evidence: chosen.every((c) => c.sampleCount > 0)
          ? EVIDENCE_LABELS.MEASURED
          : EVIDENCE_LABELS.ESTIMATED,
      };
    }

    // Decide final mode
    let chosenMode = 'single';
    let selectedWorkers = [bestSingle.worker];
    let explanation = '';

    if (mode === 'single' || mode === 'concurrent') {
      chosenMode = mode;
      selectedWorkers = [bestSingle.worker];
      explanation = `Selected ${mode} execution on ${bestSingle.worker.name} (user requested mode=${mode}). ` +
        `Estimated total ${bestSingle.totalMs} ms (compute ${bestSingle.computeMs} ms [${bestSingle.computeSource}], ` +
        `network ${bestSingle.networkMs} ms [${bestSingle.networkSource}], queue ${bestSingle.queueMs} ms).`;
    } else if (mode === 'distributed') {
      if (!distributedPlan) {
        chosenMode = 'single';
        selectedWorkers = [bestSingle.worker];
        explanation = `Requested distributed execution, but fallback to single worker ${bestSingle.worker.name} because ` +
          `${!partitionable ? `workload '${workload}' is not partitionable` : 'fewer than 2 feasible workers are online'}.`;
      } else {
        chosenMode = 'distributed';
        selectedWorkers = distributedPlan.workers;
        explanation = `Selected distributed execution across ${selectedWorkers.length} workers ` +
          `(${selectedWorkers.map((w) => w.name).join(', ')}) as requested. ` +
          `Estimated total ${distributedPlan.totalMs} ms vs single-worker ${bestSingle.totalMs} ms.`;
      }
    } else if (mode === 'hybrid') {
      chosenMode = distributedPlan ? 'hybrid' : 'single';
      selectedWorkers = distributedPlan ? distributedPlan.workers : [bestSingle.worker];
      explanation = distributedPlan
        ? `Hybrid MPI+OpenMP plan ready across ${selectedWorkers.length} workers (use /api/cluster/mpi/plan for verified multi-host launch command).`
        : `Hybrid requested but fewer than 2 online workers available; falling back to single worker ${bestSingle.worker.name}.`;
    } else {
      // mode === 'auto': choose lowest predicted total time
      if (distributedPlan && distributedPlan.totalMs < bestSingle.totalMs) {
        chosenMode = 'distributed';
        selectedWorkers = distributedPlan.workers;
        explanation = `Selected distributed execution across ${selectedWorkers.length} workers ` +
          `(${selectedWorkers.map((w) => w.name).join(', ')}) because workload '${workload}' is partitionable ` +
          `and estimated distributed time (${distributedPlan.totalMs} ms) beats single-worker ` +
          `${bestSingle.worker.name} (${bestSingle.totalMs} ms) after accounting for ${distributedPlan.startupOverheadMs} ms ` +
          `coordination and ${distributedPlan.aggregationMs} ms aggregation overhead.`;
      } else {
        chosenMode = 'single';
        selectedWorkers = [bestSingle.worker];
        const reason = !partitionable
          ? `workload '${workload}' is not partitionable`
          : !distributedPlan
            ? 'only 1 feasible worker is currently online'
            : `single-worker (${bestSingle.totalMs} ms) beats distributed (${distributedPlan.totalMs} ms) once network/coordination overhead is included`;
        explanation = `Selected single-worker execution on ${bestSingle.worker.name} because ${reason}. ` +
          `Inputs: compute=${bestSingle.computeMs} ms [${bestSingle.computeSource}, n=${bestSingle.sampleCount} samples], ` +
          `network=${bestSingle.networkMs} ms [${bestSingle.networkSource}].`;
      }
    }

    return {
      feasible: true,
      mode: chosenMode,
      selectedWorkers: selectedWorkers.map((w) => ({ id: w.id, name: w.name, host: w.host })),
      requiredRamMB: reqRamMB,
      workUnits,
      partitionable,
      estimates: {
        singleWorker: {
          workerId: bestSingle.worker.id,
          workerName: bestSingle.worker.name,
          computeMs: bestSingle.computeMs,
          computeSource: bestSingle.computeSource,
          networkMs: bestSingle.networkMs,
          networkSource: bestSingle.networkSource,
          queueMs: bestSingle.queueMs,
          totalMs: bestSingle.totalMs,
        },
        distributed: distributedPlan ? {
          partCount: distributedPlan.partCount,
          maxPartMs: distributedPlan.maxPartMs,
          aggregationMs: distributedPlan.aggregationMs,
          startupOverheadMs: distributedPlan.startupOverheadMs,
          totalMs: distributedPlan.totalMs,
          evidence: distributedPlan.evidence,
        } : null,
      },
      rejectedWorkers: rejected,
      explanation,
    };
  }
}
