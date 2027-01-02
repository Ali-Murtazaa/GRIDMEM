#!/usr/bin/env node
// worker/worker_agent.mjs
// Cross-platform GRIDMEM Worker Agent (Windows, Linux, Kali Linux, macOS).
// Zero external dependencies. Connects outbound over HTTP or HTTPS/TLS.
//
// Usage:
//   node worker/worker_agent.mjs --controller http://<controller-ip>:3080 --token <enrollment-token> --name Laptop-B
// Optional:
//   --host <advertised-ip-or-hostname>
//   --ca <path-to-tls-ca-cert.pem>
//   --poll-ms <interval-ms> (default 1000)

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { PROTOCOL_VERSION } from '../server/cluster/protocol.mjs';
import { collectHostResources } from '../server/cluster/resources.mjs';
import { executeWorkloadTask } from '../server/cluster/workloads.mjs';

function parseArgs(argv) {
  const args = {
    controller: process.env.GRIDMEM_CONTROLLER || 'http://127.0.0.1:3080',
    token: process.env.GRIDMEM_ENROLL_TOKEN || '',
    name: process.env.GRIDMEM_WORKER_NAME || os.hostname(),
    host: process.env.GRIDMEM_WORKER_HOST || os.hostname(),
    ca: process.env.GRIDMEM_TLS_CA || '',
    pollMs: 1000,
  };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--controller' && argv[i + 1]) args.controller = argv[++i];
    else if (k === '--token' && argv[i + 1]) args.token = argv[++i];
    else if (k === '--name' && argv[i + 1]) args.name = argv[++i];
    else if (k === '--host' && argv[i + 1]) args.host = argv[++i];
    else if (k === '--ca' && argv[i + 1]) args.ca = argv[++i];
    else if (k === '--poll-ms' && argv[i + 1]) args.pollMs = Math.max(200, Number(argv[++i]) || 1000);
  }
  return args;
}

function requestJson(baseUrl, method, pathname, { body = null, token = null, caCert = null, timeoutMs = 15_000 } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, baseUrl);
    const isHttps = url.protocol === 'https:';
    const mod = isHttps ? https : http;
    const payload = body !== null ? JSON.stringify(body) : null;

    const headers = { Accept: 'application/json' };
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const opts = {
      method,
      hostname: url.hostname,
      port: url.port || (isHttps ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      headers,
      timeout: timeoutMs,
    };
    if (isHttps && caCert) {
      opts.ca = caCert;
    }

    const t0 = performance.now();
    const req = mod.request(opts, (res) => {
      let raw = '';
      res.on('data', (chunk) => {
        raw += chunk;
        if (raw.length > 8 * 1024 * 1024) req.destroy(new Error('Response too large'));
      });
      res.on('end', () => {
        const rttMs = performance.now() - t0;
        let data = {};
        try {
          data = raw ? JSON.parse(raw) : {};
        } catch {
          data = { raw };
        }
        resolve({ status: res.statusCode || 0, data, rttMs });
      });
    });

    req.on('timeout', () => req.destroy(new Error('Request timeout')));
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const args = parseArgs(process.argv);
  if (!args.token) {
    console.error('ERROR: --token <enrollment-token> is required.');
    process.exit(1);
  }
  const caCert = args.ca && fs.existsSync(args.ca) ? fs.readFileSync(args.ca) : null;

  // Prime CPU measurement baseline
  collectHostResources({ refreshGpu: true });
  await sleep(150);
  const initialResources = collectHostResources({ refreshGpu: false });

  console.log(`[Worker] Registering '${args.name}' (${initialResources.platform}/${initialResources.arch}, ${initialResources.logicalCores} cores, ${initialResources.memoryTotalMB} MB RAM) with ${args.controller}...`);
  const reg = await requestJson(args.controller, 'POST', '/api/cluster/workers/register', {
    body: {
      enrollmentToken: args.token,
      name: args.name,
      host: args.host,
      agentVersion: PROTOCOL_VERSION,
      resources: initialResources,
    },
    caCert,
  });

  if (reg.status !== 201 || !reg.data.workerId || !reg.data.workerToken) {
    console.error(`[Worker] Registration failed (${reg.status}):`, reg.data.error || reg.data);
    process.exit(1);
  }

  const { workerId, workerToken } = reg.data;
  const heartbeatIntervalMs = reg.data.heartbeatIntervalMs || 3000;
  console.log(`[Worker] Registered! workerId=${workerId}, protocol=${reg.data.protocolVersion}`);

  let stopping = false;
  let activeJobs = 0;
  let lastRttMs = Number(reg.rttMs.toFixed(2));

  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    console.log('\n[Worker] Graceful shutdown requested...');
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // Periodic heartbeat loop
  const heartbeatLoop = async () => {
    let backoffMs = heartbeatIntervalMs;
    while (!stopping) {
      try {
        const res = await requestJson(args.controller, 'POST', `/api/cluster/workers/${encodeURIComponent(workerId)}/heartbeat`, {
          token: workerToken,
          caCert,
          body: {
            resources: collectHostResources({ refreshGpu: false }),
            activeJobs,
            rttMs: lastRttMs,
          },
        });
        if (res.status === 401 || res.status === 403) {
          console.error('[Worker] Token revoked or unauthorized. Exiting.');
          stopping = true;
          break;
        }
        lastRttMs = Number(res.rttMs.toFixed(2));
        backoffMs = heartbeatIntervalMs;
      } catch (err) {
        console.warn(`[Worker] Heartbeat failed: ${err.message}. Retrying in ${Math.round(backoffMs / 1000)}s...`);
        backoffMs = Math.min(backoffMs * 2, 30_000);
      }
      await sleep(backoffMs);
    }
  };

  // Outbound job polling loop
  const jobLoop = async () => {
    let backoffMs = args.pollMs;
    while (!stopping) {
      try {
        const poll = await requestJson(args.controller, 'POST', `/api/cluster/workers/${encodeURIComponent(workerId)}/next-job`, {
          token: workerToken,
          caCert,
          body: {},
        });
        if (poll.status === 401 || poll.status === 403) {
          stopping = true;
          break;
        }
        backoffMs = args.pollMs;
        const task = poll.data?.task;
        if (task) {
          activeJobs++;
          console.log(`[Worker] Executing ${task.taskId} (${task.workload})...`);
          try {
            const { output, peakMemMB } = executeWorkloadTask(task);
            await requestJson(args.controller, 'POST', `/api/cluster/workers/${encodeURIComponent(workerId)}/job-result`, {
              token: workerToken,
              caCert,
              body: {
                taskId: task.taskId,
                ok: true,
                output,
                execMs: output.execMs,
                peakMemMB,
                host: args.host,
                exitCode: 0,
              },
            });
            console.log(`[Worker] Completed ${task.taskId} in ${output.execMs} ms`);
          } catch (execErr) {
            console.error(`[Worker] Task ${task.taskId} failed: ${execErr.message}`);
            await requestJson(args.controller, 'POST', `/api/cluster/workers/${encodeURIComponent(workerId)}/job-result`, {
              token: workerToken,
              caCert,
              body: {
                taskId: task.taskId,
                ok: false,
                error: execErr.message,
                exitCode: 1,
              },
            }).catch(() => {});
          } finally {
            activeJobs = Math.max(0, activeJobs - 1);
          }
          continue; // Immediately check for next queued task
        }
      } catch (err) {
        backoffMs = Math.min(backoffMs * 2, 15_000);
        if (!stopping) console.warn(`[Worker] Poll error: ${err.message}`);
      }
      await sleep(backoffMs);
    }
  };

  await Promise.all([heartbeatLoop(), jobLoop()]);
  console.log('[Worker] Stopped.');
}

main().catch((err) => {
  console.error('[Worker Fatal]', err.message);
  process.exit(1);
});
