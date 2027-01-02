// server/cluster/jobs.mjs
// Phase 2 & 3: Job queue, outbound worker polling dispatch, partitioned execution,
// result aggregation, correctness validation, cancellation & timeout handling.
import fs from 'node:fs';
import path from 'node:path';
import { generateToken, EVIDENCE_LABELS } from './protocol.mjs';
import {
  partitionParallelSum,
  aggregateParallelSum,
  partitionMatrixMultiply,
  aggregateMatrixMultiply,
  expectedParallelSum,
  expectedMatrixMultiplyChecksum,
} from './workloads.mjs';

export class JobManager {
  constructor({ registry, scheduler, statePath = null }) {
    this.registry = registry;
    this.scheduler = scheduler;
    this.statePath = statePath;
    this.jobs = new Map();     // jobId -> job record
    this.subtasks = new Map(); // taskId -> task record
    this._loadState();
  }

  _loadState() {
    if (!this.statePath || !fs.existsSync(this.statePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      for (const job of raw.jobs || []) {
        if (!job || !job.id) continue;
        // Mark any in-flight jobs interrupted by restart as failed so they don't hang forever
        if (job.status === 'queued' || job.status === 'running') {
          job.status = 'failed';
          job.error = 'Controller restarted before job completed';
          job.completedAt = new Date().toISOString();
        }
        this.jobs.set(job.id, job);
      }
    } catch {
      // ignore corrupt state file
    }
  }

  _saveState() {
    if (!this.statePath) return;
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      const recent = [...this.jobs.values()]
        .sort((a, b) => (b.submittedAtMs || 0) - (a.submittedAtMs || 0))
        .slice(0, 200);
      fs.writeFileSync(this.statePath, JSON.stringify({
        savedAt: new Date().toISOString(),
        jobs: recent,
      }, null, 2), 'utf8');
    } catch {
      // non-fatal
    }
  }

  submitJob(validatedJob) {
    const onlineWorkers = this.registry.getOnlineWorkers();
    const decision = this.scheduler.analyzeAndSchedule(validatedJob, onlineWorkers);
    if (!decision.feasible) {
      return { ok: false, status: 409, error: decision.error, decision };
    }

    const jobId = `job_${generateToken(8).replace(/[^a-zA-Z0-9_-]/g, 'x')}`;
    const nowIso = new Date().toISOString();
    const selected = decision.selectedWorkers;
    const isDistributed = decision.mode === 'distributed' && selected.length > 1;

    let partitions = [null];
    if (isDistributed) {
      if (validatedJob.workload === 'parallel_sum') {
        partitions = partitionParallelSum(validatedJob.params.n, selected.length);
      } else if (validatedJob.workload === 'matrix_multiply') {
        partitions = partitionMatrixMultiply(validatedJob.params.size, selected.length);
      }
    }

    const tasks = partitions.map((partition, idx) => {
      const target = selected[idx % selected.length];
      const taskId = `${jobId}_p${idx}`;
      const task = {
        taskId,
        jobId,
        workload: validatedJob.workload,
        params: validatedJob.params,
        partition,
        timeoutMs: validatedJob.timeoutMs,
        assignedWorkerId: target.id,
        assignedWorkerName: target.name,
        status: 'queued', // queued | running | completed | failed | cancelled
        enqueuedAtMs: Date.now(),
        dispatchedAtMs: null,
        completedAtMs: null,
        output: null,
        error: null,
        metrics: null,
      };
      this.subtasks.set(taskId, task);
      return task;
    });

    const job = {
      id: jobId,
      label: validatedJob.label || `${validatedJob.workload} (${decision.mode})`,
      workload: validatedJob.workload,
      params: validatedJob.params,
      mode: decision.mode,
      requestedMode: validatedJob.mode,
      timeoutMs: validatedJob.timeoutMs,
      status: 'queued',
      evidence: EVIDENCE_LABELS.MEASURED,
      decision,
      submittedAt: nowIso,
      submittedAtMs: Date.now(),
      startedAt: null,
      completedAt: null,
      completedAtMs: null,
      workers: selected,
      tasks: tasks.map((t) => ({
        taskId: t.taskId,
        assignedWorkerId: t.assignedWorkerId,
        assignedWorkerName: t.assignedWorkerName,
        partition: t.partition,
        status: t.status,
        output: null,
        error: null,
        metrics: null,
      })),
      result: null,
      metrics: null,
      error: null,
    };

    this.jobs.set(jobId, job);
    this.registry.recordAudit('job_submitted', {
      jobId,
      workload: job.workload,
      mode: job.mode,
      workerCount: selected.length,
    });
    this._saveState();
    return { ok: true, job };
  }

  claimNextTaskForWorker(workerId) {
    this._checkTimeouts();
    for (const task of this.subtasks.values()) {
      if (task.assignedWorkerId === workerId && task.status === 'queued') {
        const job = this.jobs.get(task.jobId);
        if (!job || job.status === 'cancelled' || job.status === 'failed') {
          task.status = 'cancelled';
          continue;
        }
        task.status = 'running';
        task.dispatchedAtMs = Date.now();
        job.status = 'running';
        if (!job.startedAt) job.startedAt = new Date().toISOString();

        const tRef = job.tasks.find((x) => x.taskId === task.taskId);
        if (tRef) tRef.status = 'running';

        this.registry.recordAudit('task_dispatched', {
          jobId: job.id,
          taskId: task.taskId,
          workerId,
        });

        return {
          taskId: task.taskId,
          jobId: task.jobId,
          workload: task.workload,
          params: task.params,
          partition: task.partition,
          timeoutMs: task.timeoutMs,
        };
      }
    }
    return null;
  }

  completeTask(workerId, payload) {
    const task = this.subtasks.get(payload.taskId);
    if (!task) return { ok: false, status: 404, error: 'Task not found' };
    if (task.assignedWorkerId !== workerId) {
      return { ok: false, status: 403, error: 'Task is not assigned to this worker' };
    }
    if (task.status === 'cancelled') {
      return { ok: true, ignored: true, reason: 'Task was already cancelled' };
    }
    if (task.status === 'completed' || task.status === 'failed') {
      return { ok: true, ignored: true, reason: 'Task already finalized' };
    }

    const job = this.jobs.get(task.jobId);
    if (!job) return { ok: false, status: 404, error: 'Parent job not found' };

    const now = Date.now();
    task.completedAtMs = now;
    const queueMs = task.dispatchedAtMs ? task.dispatchedAtMs - task.enqueuedAtMs : 0;
    const roundTripMs = task.dispatchedAtMs ? now - task.dispatchedAtMs : 0;

    if (payload.ok) {
      task.status = 'completed';
      task.output = payload.output;
      task.metrics = {
        queueMs: Number(queueMs.toFixed(2)),
        execMs: Number(payload.execMs ?? payload.output?.execMs ?? 0),
        roundTripMs: Number(roundTripMs.toFixed(2)),
        transferOverheadMs: Number(Math.max(0, roundTripMs - (payload.execMs ?? payload.output?.execMs ?? 0)).toFixed(2)),
        peakMemMB: payload.peakMemMB ?? null,
        host: payload.host || null,
        exitCode: payload.exitCode ?? 0,
      };
      this.registry.incrementWorkerStat(workerId, 'completedJobs');

      // Feed measured throughput back to scheduler
      const workUnits = task.workload === 'parallel_sum'
        ? (task.partition ? task.partition.elementCount : task.params.n)
        : task.workload === 'matrix_multiply'
          ? (task.partition ? (task.partition.rowEnd - task.partition.rowStart) * task.params.size * task.params.size : task.params.size ** 3)
          : task.params.n * task.params.iters;
      this.scheduler.recordMeasurement({
        workload: task.workload,
        workerId,
        workUnits,
        execMs: task.metrics.execMs,
        mode: job.mode,
      });
    } else {
      task.status = 'failed';
      task.error = String(payload.error || 'Worker reported execution failure').slice(0, 400);
      this.registry.incrementWorkerStat(workerId, 'failedJobs');
    }

    const tRef = job.tasks.find((x) => x.taskId === task.taskId);
    if (tRef) {
      tRef.status = task.status;
      tRef.output = task.output;
      tRef.error = task.error;
      tRef.metrics = task.metrics;
    }

    this._tryFinalizeJob(job);
    return { ok: true, job };
  }

  _tryFinalizeJob(job) {
    const anyFailed = job.tasks.find((t) => t.status === 'failed');
    if (anyFailed) {
      job.status = 'failed';
      job.error = anyFailed.error || 'One or more worker tasks failed';
      job.completedAt = new Date().toISOString();
      job.completedAtMs = Date.now();
      this.registry.recordAudit('job_failed', { jobId: job.id, error: job.error });
      this._saveState();
      return;
    }
    const allDone = job.tasks.every((t) => t.status === 'completed');
    if (!allDone) return;

    const outputs = job.tasks.map((t) => t.output);
    let result;
    let aggregationMs = 0;

    if (job.workload === 'parallel_sum') {
      if (job.tasks.length === 1) {
        const expected = expectedParallelSum(job.params.n);
        result = {
          sum: outputs[0].partialSum,
          expected,
          elementCount: outputs[0].elementCount,
          correct: outputs[0].partialSum === expected && outputs[0].elementCount === job.params.n,
        };
      } else {
        const agg = aggregateParallelSum(outputs, job.params.n);
        aggregationMs = agg.aggregationMs;
        result = agg;
      }
    } else if (job.workload === 'matrix_multiply') {
      if (job.tasks.length === 1) {
        const expected = expectedMatrixMultiplyChecksum(job.params.size);
        result = {
          checksum: outputs[0].partialChecksum,
          expected,
          rowsComputed: outputs[0].rowsComputed,
          correct: outputs[0].partialChecksum === expected && outputs[0].rowsComputed === job.params.size,
        };
      } else {
        const agg = aggregateMatrixMultiply(outputs, job.params.size);
        aggregationMs = agg.aggregationMs;
        result = agg;
      }
    } else if (job.workload === 'heat_stencil') {
      result = outputs[0];
    }

    const now = Date.now();
    const maxExecMs = Math.max(...job.tasks.map((t) => t.metrics?.execMs || 0));
    const maxQueueMs = Math.max(...job.tasks.map((t) => t.metrics?.queueMs || 0));
    const maxTransferMs = Math.max(...job.tasks.map((t) => t.metrics?.transferOverheadMs || 0));
    const totalWallMs = now - job.submittedAtMs;

    job.status = result?.correct ? 'completed' : 'failed';
    job.error = result?.correct ? null : 'Result checksum validation failed';
    job.result = result;
    job.completedAt = new Date(now).toISOString();
    job.completedAtMs = now;
    job.metrics = {
      evidence: EVIDENCE_LABELS.MEASURED,
      queueMs: Number(maxQueueMs.toFixed(2)),
      maxExecMs: Number(maxExecMs.toFixed(2)),
      transferOverheadMs: Number(maxTransferMs.toFixed(2)),
      aggregationMs: Number(aggregationMs.toFixed(3)),
      totalWallMs: Number(totalWallMs.toFixed(2)),
      correct: Boolean(result?.correct),
    };
    this.registry.recordAudit('job_completed', {
      jobId: job.id,
      status: job.status,
      totalWallMs: job.metrics.totalWallMs,
      correct: job.metrics.correct,
    });
    this._saveState();
  }

  cancelJob(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return { ok: false, error: 'Job not found' };
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
      return { ok: true, job };
    }
    job.status = 'cancelled';
    job.completedAt = new Date().toISOString();
    job.completedAtMs = Date.now();
    job.error = 'Cancelled by user';
    for (const tRef of job.tasks) {
      const task = this.subtasks.get(tRef.taskId);
      if (task && (task.status === 'queued' || task.status === 'running')) {
        task.status = 'cancelled';
        tRef.status = 'cancelled';
      }
    }
    this.registry.recordAudit('job_cancelled', { jobId });
    this._saveState();
    return { ok: true, job };
  }

  isTaskCancelled(taskId) {
    const task = this.subtasks.get(taskId);
    return !task || task.status === 'cancelled';
  }

  _checkTimeouts() {
    const now = Date.now();
    for (const job of this.jobs.values()) {
      if (job.status === 'queued' || job.status === 'running') {
        if (now - job.submittedAtMs > job.timeoutMs) {
          job.status = 'failed';
          job.error = `Job exceeded timeout of ${job.timeoutMs} ms`;
          job.completedAt = new Date(now).toISOString();
          job.completedAtMs = now;
          for (const tRef of job.tasks) {
            const task = this.subtasks.get(tRef.taskId);
            if (task && (task.status === 'queued' || task.status === 'running')) {
              task.status = 'failed';
              task.error = job.error;
              tRef.status = 'failed';
              tRef.error = job.error;
            }
          }
          this.registry.recordAudit('job_timeout', { jobId: job.id });
        }
      }
    }
  }

  listJobs(limit = 50) {
    this._checkTimeouts();
    return [...this.jobs.values()]
      .sort((a, b) => b.submittedAtMs - a.submittedAtMs)
      .slice(0, limit);
  }

  getJob(jobId) {
    this._checkTimeouts();
    return this.jobs.get(jobId) || null;
  }
}
