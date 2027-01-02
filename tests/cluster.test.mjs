// tests/cluster.test.mjs
// Comprehensive unit + end-to-end integration tests for GRIDMEM Cluster Evolution (Phases 1–7).
// Uses Node.js built-in node:test and node:assert/strict (zero external dependencies).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  validateJobPayload,
  hashToken,
  safeEqualHex,
  isValidHostnameOrIp,
} from '../server/cluster/protocol.mjs';
import {
  partitionParallelSum,
  executeParallelSumRange,
  aggregateParallelSum,
  expectedParallelSum,
  partitionMatrixMultiply,
  executeMatrixMultiplyRows,
  aggregateMatrixMultiply,
  executeHeatStencil,
} from '../server/cluster/workloads.mjs';
import { ClusterRegistry } from '../server/cluster/registry.mjs';
import { ClusterScheduler } from '../server/cluster/scheduler.mjs';
import { DsmObjectRuntime } from '../server/cluster/dsm_runtime.mjs';
import { buildMultiHostMpiPlan } from '../server/cluster/mpi_hosts.mjs';
import { detectGpuCapabilities } from '../server/cluster/resources.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function httpJson(baseUrl, method, pathname, { body = null, token = null } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, baseUrl);
    const payload = body !== null ? JSON.stringify(body) : null;
    const headers = { Accept: 'application/json' };
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = http.request({
      method,
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      headers,
      timeout: 15_000,
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let data = {};
        try { data = raw ? JSON.parse(raw) : {}; } catch { data = { raw }; }
        resolve({ status: res.statusCode, data });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

describe('Phase 1-4 Unit Tests', () => {
  it('validates allow-listed workloads and rejects unsafe/invalid payloads', () => {
    assert.equal(validateJobPayload({ workload: 'rm -rf /' }).ok, false);
    assert.equal(validateJobPayload({ workload: 'shell', cmd: 'whoami' }).ok, false);
    assert.equal(validateJobPayload({ workload: 'parallel_sum', params: { n: 5 } }).ok, false);
    assert.equal(validateJobPayload({ workload: 'parallel_sum', mode: 'bogus' }).ok, false);
    const ok = validateJobPayload({ workload: 'parallel_sum', mode: 'auto', params: { n: 10_000_000 } });
    assert.equal(ok.ok, true);
    assert.equal(ok.job.params.n, 10_000_000);
  });

  it('hashes tokens securely with constant-time comparison', () => {
    const h1 = hashToken('secret_token');
    const h2 = hashToken('secret_token');
    const h3 = hashToken('other_token');
    assert.equal(safeEqualHex(h1, h2), true);
    assert.equal(safeEqualHex(h1, h3), false);
    assert.notEqual(h1, 'secret_token');
  });

  it('rejects shell metacharacters in MPI hostnames', () => {
    assert.equal(isValidHostnameOrIp('192.168.1.10'), true);
    assert.equal(isValidHostnameOrIp('laptop-b.local'), true);
    assert.equal(isValidHostnameOrIp('192.168.1.10; calc.exe'), false);
    assert.equal(isValidHostnameOrIp('host && whoami'), false);
  });

  it('partitions and aggregates parallel_sum accurately to 505000000', () => {
    const n = 10_000_000;
    const slices = partitionParallelSum(n, 3);
    const partials = slices.map((s) => executeParallelSumRange(s.startIdx, s.endIdx));
    const agg = aggregateParallelSum(partials, n);
    assert.equal(agg.sum, '505000000');
    assert.equal(agg.expected, expectedParallelSum(n));
    assert.equal(agg.correct, true);
  });

  it('partitions and aggregates matrix_multiply accurately', () => {
    const size = 48;
    const slices = partitionMatrixMultiply(size, 3);
    const partials = slices.map((s) => executeMatrixMultiplyRows(s.size, s.rowStart, s.rowEnd));
    const agg = aggregateMatrixMultiply(partials, size);
    assert.equal(agg.correct, true);
    assert.equal(agg.rowsComputed, size);
  });

  it('executes heat_stencil correctly with fixed boundaries', () => {
    const res = executeHeatStencil(200, 50);
    assert.equal(res.correct, true);
    assert.equal(res.boundaryLeft, 100);
    assert.equal(res.boundaryRight, 50);
  });

  it('enforces one-time enrollment, auth, heartbeat, staleness, and revocation', () => {
    const reg = new ClusterRegistry({ heartbeatTimeoutMs: 50 });
    const { enrollmentToken } = reg.createEnrollmentToken({ label: 'test', maxUses: 1 });

    const r1 = reg.registerWorker({
      enrollmentToken,
      name: 'Node-A',
      host: '10.0.0.2',
      resources: { platform: 'win32', logicalCores: 8, memoryFreeMB: 4096, supportedWorkloads: ['parallel_sum'] },
    });
    assert.equal(r1.ok, true);
    assert.ok(reg.authenticateWorker(r1.workerId, r1.workerToken));
    assert.equal(reg.authenticateWorker(r1.workerId, 'wrong-token'), null);

    // Token reuse must fail
    const r2 = reg.registerWorker({ enrollmentToken, name: 'Node-B', host: '10.0.0.3' });
    assert.equal(r2.ok, false);
    assert.equal(r2.status, 401);

    // Audit log must never leak tokens
    const auditJson = JSON.stringify(reg.getAuditLog(50));
    assert.equal(auditJson.includes(enrollmentToken), false);
    assert.equal(auditJson.includes(r1.workerToken), false);

    // Revocation invalidates auth
    reg.revokeWorker(r1.workerId);
    assert.equal(reg.authenticateWorker(r1.workerId, r1.workerToken), null);
  });

  it('scheduler selects single-worker when small or non-partitionable and respects GPU filter', () => {
    const scheduler = new ClusterScheduler();
    const workers = [
      { id: 'wrk_a', name: 'A', host: '10.0.0.2', rttMs: 1, activeJobs: 0, resources: { logicalCores: 8, memoryFreeMB: 4096, supportedWorkloads: ['parallel_sum', 'heat_stencil'], gpu: { available: false } } },
      { id: 'wrk_b', name: 'B', host: '10.0.0.3', rttMs: 1, activeJobs: 0, resources: { logicalCores: 8, memoryFreeMB: 4096, supportedWorkloads: ['parallel_sum', 'heat_stencil'], gpu: { available: false } } },
    ];

    const smallJob = scheduler.analyzeAndSchedule({ workload: 'parallel_sum', mode: 'auto', params: { n: 100_000 }, requiresGpu: false }, workers);
    assert.equal(smallJob.feasible, true);
    assert.equal(smallJob.mode, 'single');
    assert.ok(smallJob.explanation.includes('single-worker'));

    const stencil = scheduler.analyzeAndSchedule({ workload: 'heat_stencil', mode: 'auto', params: { n: 1000, iters: 10 }, requiresGpu: false }, workers);
    assert.equal(stencil.mode, 'single');

    const gpuJob = scheduler.analyzeAndSchedule({ workload: 'parallel_sum', mode: 'auto', params: { n: 100_000 }, requiresGpu: true }, workers);
    assert.equal(gpuJob.feasible, false);
  });

  it('real DSM object runtime implements MSI transitions, invalidation, and locks', () => {
    const dsm = new DsmObjectRuntime();
    const w1 = dsm.write('page0', 100, 'workerA');
    assert.equal(w1.ok, true);
    assert.equal(w1.object.state, 'M');
    assert.equal(w1.object.version, 1);

    const r1 = dsm.read('page0', 'workerB');
    assert.equal(r1.object.state, 'S');
    assert.equal(r1.coherenceEvent, 'REMOTE_FETCH_TO_SHARED');
    assert.deepEqual(r1.object.sharers, ['workerA', 'workerB']);

    const w2 = dsm.write('page0', 150, 'workerA');
    assert.equal(w2.coherenceEvent, 'WRITE_INVALIDATE');
    assert.deepEqual(w2.invalidatedPeers, ['workerB']);
    assert.equal(w2.object.version, 2);

    assert.equal(dsm.acquireLock('page0', 'workerA', 5000).ok, true);
    assert.equal(dsm.write('page0', 80, 'workerB').status, 423);
    assert.equal(dsm.releaseLock('page0', 'workerB').status, 403);
    assert.equal(dsm.releaseLock('page0', 'workerA').ok, true);
    assert.equal(dsm.write('page0', 130, 'workerB').ok, true);
  });

  it('multi-host MPI planner separates single-host from multi-host status', () => {
    const single = buildMultiHostMpiPlan({
      workers: [{ status: 'online', host: 'Devil' }],
      mpiFlavor: 'msmpi',
    });
    assert.equal(single.isMultiHost, false);
    assert.equal(single.verificationStatus, 'SINGLE_MACHINE_ONLY');

    const multi = buildMultiHostMpiPlan({
      workers: [
        { status: 'online', host: '192.168.1.10' },
        { status: 'online', host: '192.168.1.11' },
      ],
      mpiFlavor: 'openmpi',
      ranksPerWorker: 2,
      ompThreadsPerRank: 4,
    });
    assert.equal(multi.isMultiHost, true);
    assert.equal(multi.totalRanks, 4);
    assert.equal(multi.verificationStatus, 'READY_FOR_MULTI_HOST_VERIFICATION');
  });

  it('persists DSM objects across runtime restarts and clears stale locks', () => {
    const tmpFile = path.join(os.tmpdir(), `gridmem_dsm_test_${Date.now()}.json`);
    try {
      const d1 = new DsmObjectRuntime({ statePath: tmpFile });
      assert.equal(d1.write('persist_x', 42, 'workerA').ok, true);
      assert.equal(d1.acquireLock('persist_x', 'workerA', 60_000).ok, true);

      const d2 = new DsmObjectRuntime({ statePath: tmpFile });
      const r = d2.read('persist_x', 'workerB');
      assert.equal(r.ok, true);
      assert.equal(r.object.value, 42);
      assert.equal(r.object.version, 1);
      assert.equal(r.object.lock, null); // stale lock cleared on restart
    } finally {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
  });

  it('GPU detector reports honest result without fabricating a GPU', () => {
    const gpu = detectGpuCapabilities();
    assert.equal(typeof gpu.available, 'boolean');
    assert.ok(Array.isArray(gpu.devices));
  });
});

describe('End-to-End Integration (Controller + 2 Real Worker Subprocesses)', () => {
  it('enforces admin auth, registers 2 workers, executes single & distributed jobs, verifies sums, and serves existing routes', async () => {
    const port = 3499;
    const adminToken = 'test_admin_token_12345';
    const baseUrl = `http://127.0.0.1:${port}`;
    const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gridmem_test_'));
    const serverProc = spawn(process.execPath, [path.join(ROOT_DIR, 'server', 'server.mjs')], {
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', GRIDMEM_ADMIN_TOKEN: adminToken, GRIDMEM_DATA_DIR: tmpDataDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const workers = [];
    try {
      // Wait for controller health
      let ready = false;
      for (let i = 0; i < 30; i++) {
        try {
          const h = await httpJson(baseUrl, 'GET', '/api/health');
          if (h.status === 200) { ready = true; break; }
        } catch { /* retry */ }
        await sleep(150);
      }
      assert.equal(ready, true, 'Controller failed to start');

      // Check existing routes still return 200 (frontend preserved)
      for (const route of ['/', '/dsm-architecture', '/memory-consistency', '/openmp-benchmark', '/mpi-benchmark', '/critical-analysis', '/report-and-code', '/cluster', '/cluster-analytics']) {
        const res = await httpJson(baseUrl, 'GET', route);
        assert.equal(res.status, 200, `Route ${route} did not return 200`);
      }

      // Verify admin endpoints reject unauthenticated requests with 401
      const unauthTok = await httpJson(baseUrl, 'POST', '/api/cluster/enrollment-token', { body: { maxUses: 1 } });
      assert.equal(unauthTok.status, 401);
      const unauthJob = await httpJson(baseUrl, 'POST', '/api/cluster/jobs', { body: { workload: 'parallel_sum', params: { n: 10000 } } });
      assert.equal(unauthJob.status, 401);
      const unauthAudit = await httpJson(baseUrl, 'GET', '/api/cluster/audit');
      assert.equal(unauthAudit.status, 401);
      const unauthDsm = await httpJson(baseUrl, 'PUT', '/api/cluster/dsm/objects/int_test_x', { body: { value: 99, actor: 'evil' } });
      assert.equal(unauthDsm.status, 401);

      // Generate enrollment token for 2 workers (with admin token)
      const tokRes = await httpJson(baseUrl, 'POST', '/api/cluster/enrollment-token', {
        token: adminToken,
        body: { label: 'integration-test', maxUses: 2 },
      });
      assert.equal(tokRes.status, 201);
      const token = tokRes.data.enrollmentToken;

      // Spawn 2 real worker_agent.mjs subprocesses
      for (const name of ['Test-Worker-A', 'Test-Worker-B']) {
        const wp = spawn(process.execPath, [
          path.join(ROOT_DIR, 'worker', 'worker_agent.mjs'),
          '--controller', baseUrl,
          '--token', token,
          '--name', name,
          '--poll-ms', '200',
        ], { stdio: ['ignore', 'pipe', 'pipe'] });
        workers.push(wp);
      }

      // Wait until both workers are online
      let onlineCount = 0;
      for (let i = 0; i < 40; i++) {
        const wRes = await httpJson(baseUrl, 'GET', '/api/cluster/workers');
        onlineCount = (wRes.data.workers || []).filter((w) => w.status === 'online').length;
        if (onlineCount >= 2) break;
        await sleep(200);
      }
      assert.ok(onlineCount >= 2, `Expected 2 online workers, got ${onlineCount}`);

      // Submit distributed parallel_sum across both workers
      const distRes = await httpJson(baseUrl, 'POST', '/api/cluster/jobs', {
        token: adminToken,
        body: { workload: 'parallel_sum', mode: 'distributed', params: { n: 10_000_000 } },
      });
      assert.equal(distRes.status, 201);
      const jobId = distRes.data.job.id;
      assert.equal(distRes.data.job.mode, 'distributed');

      // Wait for completion
      let finalJob = null;
      for (let i = 0; i < 40; i++) {
        const jr = await httpJson(baseUrl, 'GET', `/api/cluster/jobs/${jobId}`);
        if (jr.data.job.status === 'completed' || jr.data.job.status === 'failed') {
          finalJob = jr.data.job;
          break;
        }
        await sleep(200);
      }
      assert.ok(finalJob, 'Distributed job did not finish');
      assert.equal(finalJob.status, 'completed');
      assert.equal(finalJob.result.sum, '505000000');
      assert.equal(finalJob.result.correct, true);
      assert.equal(finalJob.tasks.length, 2);

      // Submit matrix_multiply distributed job
      const mmRes = await httpJson(baseUrl, 'POST', '/api/cluster/jobs', {
        token: adminToken,
        body: { workload: 'matrix_multiply', mode: 'distributed', params: { size: 64 } },
      });
      assert.equal(mmRes.status, 201);
      let mmFinal = null;
      for (let i = 0; i < 40; i++) {
        const jr = await httpJson(baseUrl, 'GET', `/api/cluster/jobs/${mmRes.data.job.id}`);
        if (jr.data.job.status === 'completed' || jr.data.job.status === 'failed') {
          mmFinal = jr.data.job;
          break;
        }
        await sleep(200);
      }
      assert.equal(mmFinal.status, 'completed');
      assert.equal(mmFinal.result.correct, true);

      // Test explicit DSM object API over HTTP (with admin auth)
      const dw = await httpJson(baseUrl, 'PUT', '/api/cluster/dsm/objects/int_test_x', {
        token: adminToken,
        body: { value: 100, actor: 'Test-Worker-A' },
      });
      assert.equal(dw.status, 200);
      const dr = await httpJson(baseUrl, 'GET', '/api/cluster/dsm/objects/int_test_x?actor=Test-Worker-B');
      assert.equal(dr.status, 200);
      assert.equal(dr.data.object.state, 'S');
      assert.equal(dr.data.object.value, 100);
    } finally {
      for (const wp of workers) wp.kill('SIGTERM');
      serverProc.kill('SIGTERM');
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    }
  });
});
