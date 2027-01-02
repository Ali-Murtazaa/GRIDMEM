import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  detectEnvironment,
  runOpenMPBenchmark,
  runMPIBenchmark,
  runRaceExperiment,
  runFullSuiteAndSave,
} from './benchmark_runner.mjs';
import { SITE_CONFIG, ROUTES, ROUTE_BY_SLUG } from './site_config.mjs';
import {
  PROTOCOL_VERSION,
  extractBearerToken,
  generateToken,
  hashToken,
  safeEqualHex,
  isValidWorkerId,
  validateJobPayload,
} from './cluster/protocol.mjs';
import { ClusterRegistry } from './cluster/registry.mjs';
import { ClusterScheduler } from './cluster/scheduler.mjs';
import { JobManager } from './cluster/jobs.mjs';
import { DsmObjectRuntime } from './cluster/dsm_runtime.mjs';
import { buildMultiHostMpiPlan } from './cluster/mpi_hosts.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

// Load optional .env file (zero dependencies; never overrides existing process.env)
function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return;
  try {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || process.env[key] !== undefined) continue;
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
  } catch {
    // ignore unreadable .env
  }
}
loadDotEnv(path.join(ROOT_DIR, '.env'));
const FRONTEND_DIR = path.join(ROOT_DIR, 'frontend');
const INDEX_PATH = path.join(FRONTEND_DIR, 'index.html');
const NOT_FOUND_PATH = path.join(FRONTEND_DIR, '404.html');
const DATA_PATH = path.join(ROOT_DIR, 'data', 'latest_results.json');
const REPORT_PATH = path.join(ROOT_DIR, 'report', 'TECHNICAL_REPORT.md');

const PORT = Number(process.env.PORT || 3080);
const HOST = process.env.HOST || '0.0.0.0';

const CLUSTER_DATA_DIR = process.env.GRIDMEM_DATA_DIR
  ? path.resolve(process.env.GRIDMEM_DATA_DIR)
  : path.join(ROOT_DIR, 'data');

const clusterRegistry = new ClusterRegistry({
  statePath: path.join(CLUSTER_DATA_DIR, 'cluster_state.json'),
});
const clusterScheduler = new ClusterScheduler({
  historyPath: path.join(CLUSTER_DATA_DIR, 'scheduler_history.json'),
});
const jobManager = new JobManager({
  registry: clusterRegistry,
  scheduler: clusterScheduler,
  statePath: path.join(CLUSTER_DATA_DIR, 'jobs_state.json'),
});
const dsmRuntime = new DsmObjectRuntime({
  statePath: path.join(CLUSTER_DATA_DIR, 'dsm_state.json'),
});

// Admin token authentication (set GRIDMEM_ADMIN_TOKEN or auto-generate per session)
const configuredAdminToken = (process.env.GRIDMEM_ADMIN_TOKEN || '').trim();
const adminTokenPlain = configuredAdminToken || `gma_${generateToken(20)}`;
const adminTokenHash = hashToken(adminTokenPlain);

function extractAdminToken(req) {
  const headerToken = req.headers?.['x-admin-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) return headerToken.trim();
  return extractBearerToken(req);
}

function isAuthorizedAdmin(req) {
  const token = extractAdminToken(req);
  if (!token) return false;
  return safeEqualHex(adminTokenHash, hashToken(token));
}

function isAuthorizedAdminOrWorker(req) {
  if (isAuthorizedAdmin(req)) return true;
  const workerId = req.headers?.['x-worker-id'];
  const bearer = extractBearerToken(req);
  if (typeof workerId === 'string' && isValidWorkerId(workerId) && bearer) {
    return Boolean(clusterRegistry.authenticateWorker(workerId, bearer));
  }
  return false;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.md': 'text/markdown; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon',
};

const ALLOWED_CODE_FILES = {
  'sequential_sum.c': path.join(ROOT_DIR, 'cpp', 'src', 'sequential_sum.c'),
  'openmp_sum.c': path.join(ROOT_DIR, 'cpp', 'src', 'openmp_sum.c'),
  'mpi_sum.c': path.join(ROOT_DIR, 'cpp', 'src', 'mpi_sum.c'),
  'dsm_prototype.cpp': path.join(ROOT_DIR, 'cpp', 'src', 'dsm_prototype.cpp'),
  'Makefile': path.join(ROOT_DIR, 'cpp', 'Makefile'),
  'build_windows.ps1': path.join(ROOT_DIR, 'cpp', 'build_windows.ps1'),
  'omp_worker.mjs': path.join(ROOT_DIR, 'server', 'workers', 'omp_worker.mjs'),
  'mpi_worker.mjs': path.join(ROOT_DIR, 'server', 'workers', 'mpi_worker.mjs'),
  'race_worker.mjs': path.join(ROOT_DIR, 'server', 'workers', 'race_worker.mjs'),
};

function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function parseBoundedInt(value, fallback, min, max, fieldName) {
  if (value === undefined || value === null || value === '') return { ok: true, value: fallback };
  const num = Number(value);
  if (!Number.isInteger(num) || num < min || num > max) {
    return { ok: false, error: `${fieldName} must be an integer between ${min} and ${max}` };
  }
  return { ok: true, value: num };
}

function parseBoundedNumber(value, fallback, min, max, fieldName) {
  if (value === undefined || value === null || value === '') return { ok: true, value: fallback };
  const num = Number(value);
  if (!Number.isFinite(num) || num < min || num > max) {
    return { ok: false, error: `${fieldName} must be a number between ${min} and ${max}` };
  }
  return { ok: true, value: num };
}

function loadLatestResults() {
  if (fs.existsSync(DATA_PATH)) {
    return JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
  }
  return null;
}

function saveLatestResults(data) {
  fs.mkdirSync(path.dirname(DATA_PATH), { recursive: true });
  fs.writeFileSync(DATA_PATH, JSON.stringify(data, null, 2), 'utf8');
}

function renderRouteHtml(route) {
  const raw = fs.readFileSync(INDEX_PATH, 'utf8');
  const canonical = `${SITE_CONFIG.baseUrl}${route.slug}`;
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': route.key === 'overview' ? 'WebApplication' : 'TechArticle',
    name: route.title,
    headline: route.h1,
    description: route.description,
    url: canonical,
    dateModified: SITE_CONFIG.lastMod,
    author: { '@type': 'Organization', name: SITE_CONFIG.author },
    inLanguage: 'en',
  });

  return raw
    .replace(/<html([^>]*)>/, `<html$1>`)
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${escHtml(route.title)}</title>`)
    .replace(/data-meta="description" content="[^"]*"/, `data-meta="description" content="${escHtml(route.description)}"`)
    .replace(/data-meta="canonical" href="[^"]*"/, `data-meta="canonical" href="${escHtml(canonical)}"`)
    .replace(/data-meta="og:title" content="[^"]*"/, `data-meta="og:title" content="${escHtml(route.title)}"`)
    .replace(/data-meta="og:description" content="[^"]*"/, `data-meta="og:description" content="${escHtml(route.description)}"`)
    .replace(/data-meta="og:url" content="[^"]*"/, `data-meta="og:url" content="${escHtml(canonical)}"`)
    .replace(/data-meta="twitter:title" content="[^"]*"/, `data-meta="twitter:title" content="${escHtml(route.title)}"`)
    .replace(/data-meta="twitter:description" content="[^"]*"/, `data-meta="twitter:description" content="${escHtml(route.description)}"`)
    .replace(/<script type="application\/ld\+json" id="page-jsonld">[\s\S]*?<\/script>/, `<script type="application/ld+json" id="page-jsonld">${jsonLd}</script>`)
    .replace(/<body data-page="[^"]*">/, `<body data-page="${escHtml(route.key)}">`)
    .replace(/<h1 class="topbar-title" id="topbar-title">[\s\S]*?<\/h1>/, `<h1 class="topbar-title" id="topbar-title">${escHtml(route.h1)}</h1>`)
    .replace(/<p class="topbar-subtitle" id="topbar-subtitle">[\s\S]*?<\/p>/, `<p class="topbar-subtitle" id="topbar-subtitle">${escHtml(route.subtitle)}</p>`);
}

function buildSitemapXml() {
  const urls = ROUTES.map((r) => `  <url>
    <loc>${escHtml(SITE_CONFIG.baseUrl + r.slug)}</loc>
    <lastmod>${SITE_CONFIG.lastMod}</lastmod>
    <changefreq>${r.changefreq}</changefreq>
    <priority>${r.priority}</priority>
  </url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

function buildRobotsTxt() {
  const host = SITE_CONFIG.baseUrl.replace(/^https?:\/\//, '');
  return `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /404.html\n\nSitemap: ${SITE_CONFIG.baseUrl}/sitemap.xml\nHost: ${host}\n`;
}

function sendNotFound(res, requestedPath) {
  let html = fs.readFileSync(NOT_FOUND_PATH, 'utf8');
  html = html.replace(/https:\/\/gridmem\.edu\.pk\/404/g, `${SITE_CONFIG.baseUrl}/404`);
  html = html.replace(/>\/unknown</, `>${escHtml(requestedPath)}<`);
  res.writeHead(404, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(html);
}

const requestHandler = async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${PORT}`);
  const pathname = url.pathname;

  try {
    // --- SEO & Crawling Files ---
    if (pathname === '/sitemap.xml') {
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
      return res.end(buildSitemapXml());
    }
    if (pathname === '/robots.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(buildRobotsTxt());
    }
    if (pathname === '/llms.txt') {
      const content = fs.readFileSync(path.join(FRONTEND_DIR, 'llms.txt'), 'utf8')
        .replace(/https:\/\/gridmem\.edu\.pk/g, SITE_CONFIG.baseUrl);
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(content);
    }
    if (pathname === '/favicon.ico') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=86400' });
      return res.end(fs.readFileSync(path.join(FRONTEND_DIR, 'favicon.svg')));
    }

    // --- API Routes ---
    if (pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, time: new Date().toISOString() });
    }
    if (pathname === '/api/routes') {
      return sendJson(res, 200, { site: SITE_CONFIG, routes: ROUTES });
    }
    if (pathname === '/api/environment') {
      return sendJson(res, 200, detectEnvironment());
    }
    if (pathname === '/api/results' && req.method === 'GET') {
      const latest = loadLatestResults();
      if (!latest) return sendJson(res, 404, { error: 'No benchmark results yet. Run POST /api/run/all.' });
      return sendJson(res, 200, latest);
    }
    if (pathname === '/api/run/openmp' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const nRes = parseBoundedInt(body.n, 10_000_000, 100_000, 20_000_000, 'n');
      if (!nRes.ok) return sendJson(res, 400, { error: nRes.error });
      const cRes = parseBoundedInt(body.contendedN, 250_000, 50_000, 500_000, 'contendedN');
      if (!cRes.ok) return sendJson(res, 400, { error: cRes.error });
      const rRes = parseBoundedInt(body.runs, 5, 1, 15, 'runs');
      if (!rRes.ok) return sendJson(res, 400, { error: rRes.error });
      const result = await runOpenMPBenchmark({ n: nRes.value, contendedN: cRes.value, runs: rRes.value });
      const latest = loadLatestResults() || { environment: detectEnvironment() };
      latest.openmp = result;
      latest.generatedAt = new Date().toISOString();
      saveLatestResults(latest);
      return sendJson(res, 200, result);
    }
    if (pathname === '/api/run/mpi' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const nRes = parseBoundedInt(body.n, 10_000_000, 100_000, 20_000_000, 'n');
      if (!nRes.ok) return sendJson(res, 400, { error: nRes.error });
      const latRes = parseBoundedNumber(body.latencyMs, 0, 0, 50, 'latencyMs');
      if (!latRes.ok) return sendJson(res, 400, { error: latRes.error });
      const imbRes = parseBoundedNumber(body.imbalancePct, 0, 0, 100, 'imbalancePct');
      if (!imbRes.ok) return sendJson(res, 400, { error: imbRes.error });
      const rRes = parseBoundedInt(body.runs, 5, 1, 15, 'runs');
      if (!rRes.ok) return sendJson(res, 400, { error: rRes.error });
      const rawMode = body.mode === undefined ? 'reduce' : body.mode;
      if (!['reduce', 'allreduce', 'send_recv'].includes(rawMode)) {
        return sendJson(res, 400, { error: 'mode must be reduce, allreduce, or send_recv' });
      }
      const result = await runMPIBenchmark({
        n: nRes.value,
        latencyMs: latRes.value,
        imbalancePct: imbRes.value,
        mode: rawMode,
        runs: rRes.value,
      });
      const latest = loadLatestResults() || { environment: detectEnvironment() };
      const isInjectedDemo = result.resultSource === 'Demo' && (latRes.value > 0 || imbRes.value > 0);
      if (isInjectedDemo) {
        latest.mpiDemo = result;
      } else {
        latest.mpi = result;
      }
      latest.generatedAt = new Date().toISOString();
      saveLatestResults(latest);
      return sendJson(res, 200, { ...result, storedSlot: isInjectedDemo ? 'mpiDemo' : 'mpi' });
    }
    if (pathname === '/api/run/race' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const tRes = parseBoundedInt(body.trials, 800, 50, 5000, 'trials');
      if (!tRes.ok) return sendJson(res, 400, { error: tRes.error });
      const rawMode = body.mode === undefined ? 'unsynchronized' : body.mode;
      if (!['unsynchronized', 'atomic', 'mutex'].includes(rawMode)) {
        return sendJson(res, 400, { error: 'mode must be unsynchronized, atomic, or mutex' });
      }
      const result = await runRaceExperiment({ trials: tRes.value, mode: rawMode });
      const latest = loadLatestResults() || { environment: detectEnvironment(), raceLab: {} };
      latest.raceLab = latest.raceLab || {};
      latest.raceLab[rawMode] = result;
      latest.generatedAt = new Date().toISOString();
      saveLatestResults(latest);
      return sendJson(res, 200, result);
    }
    if (pathname === '/api/run/all' && req.method === 'POST') {
      const payload = await runFullSuiteAndSave();
      return sendJson(res, 200, payload);
    }
    if (pathname === '/api/code' && req.method === 'GET') {
      return sendJson(res, 200, { files: Object.keys(ALLOWED_CODE_FILES) });
    }
    if (pathname.startsWith('/api/code/') && req.method === 'GET') {
      const name = decodeURIComponent(pathname.slice('/api/code/'.length));
      const target = ALLOWED_CODE_FILES[name];
      if (!target || !fs.existsSync(target)) return sendJson(res, 404, { error: 'Source file not found' });
      return sendJson(res, 200, { name, content: fs.readFileSync(target, 'utf8') });
    }
    if (pathname === '/api/report' && req.method === 'GET') {
      if (!fs.existsSync(REPORT_PATH)) return sendJson(res, 404, { error: 'Report not generated yet' });
      const content = fs.readFileSync(REPORT_PATH, 'utf8');
      if (url.searchParams.get('download') === '1') {
        res.writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': 'attachment; filename="PDC_DSM_CCP_Technical_Report.md"',
        });
        return res.end(content);
      }
      return sendJson(res, 200, { content });
    }

    // --- Cluster Controller API (Phases 1–6) ---
    if (pathname === '/api/cluster/status' && req.method === 'GET') {
      const workers = clusterRegistry.listWorkers();
      return sendJson(res, 200, {
        protocolVersion: PROTOCOL_VERSION,
        tlsEnabled: Boolean(process.env.GRIDMEM_TLS_CERT && process.env.GRIDMEM_TLS_KEY),
        adminAuthRequired: true,
        workerCount: workers.length,
        onlineCount: workers.filter((w) => w.status === 'online').length,
        jobCount: jobManager.listJobs().length,
        dsmObjectCount: dsmRuntime.listObjects().length,
      });
    }
    if (pathname === '/api/cluster/enrollment-token' && req.method === 'POST') {
      if (!isAuthorizedAdmin(req)) return sendJson(res, 401, { error: 'Admin authentication required (X-Admin-Token or Bearer token)' });
      const body = await readJsonBody(req);
      const token = clusterRegistry.createEnrollmentToken({
        label: typeof body.label === 'string' ? body.label : 'worker',
        maxUses: Number.isInteger(Number(body.maxUses)) ? Number(body.maxUses) : 1,
      });
      return sendJson(res, 201, token);
    }
    if (pathname === '/api/cluster/workers' && req.method === 'GET') {
      return sendJson(res, 200, { workers: clusterRegistry.listWorkers() });
    }
    if (pathname === '/api/cluster/workers/register' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const reg = clusterRegistry.registerWorker({
        enrollmentToken: body.enrollmentToken,
        name: body.name,
        host: body.host,
        resources: body.resources,
        agentVersion: body.agentVersion,
      });
      if (!reg.ok) return sendJson(res, reg.status || 401, { error: reg.error });
      return sendJson(res, 201, reg);
    }
    const workerActionMatch = pathname.match(/^\/api\/cluster\/workers\/([^/]+)\/(heartbeat|next-job|job-result)$/);
    if (workerActionMatch && req.method === 'POST') {
      const workerId = decodeURIComponent(workerActionMatch[1]);
      const action = workerActionMatch[2];
      if (!isValidWorkerId(workerId)) return sendJson(res, 400, { error: 'Invalid workerId format' });
      const bearer = extractBearerToken(req);
      const authed = clusterRegistry.authenticateWorker(workerId, bearer);
      if (!authed) return sendJson(res, 401, { error: 'Unauthorized worker credentials' });

      const body = await readJsonBody(req);
      if (action === 'heartbeat') {
        const hb = clusterRegistry.recordHeartbeat(workerId, body);
        return sendJson(res, hb.ok ? 200 : 404, hb);
      }
      if (action === 'next-job') {
        const task = jobManager.claimNextTaskForWorker(workerId);
        return sendJson(res, 200, { task });
      }
      if (action === 'job-result') {
        const done = jobManager.completeTask(workerId, body);
        return sendJson(res, done.ok ? 200 : (done.status || 400), done);
      }
    }
    const workerIdMatch = pathname.match(/^\/api\/cluster\/workers\/([^/]+)$/);
    if (workerIdMatch && req.method === 'DELETE') {
      if (!isAuthorizedAdmin(req)) return sendJson(res, 401, { error: 'Admin authentication required' });
      const workerId = decodeURIComponent(workerIdMatch[1]);
      const rev = clusterRegistry.revokeWorker(workerId);
      return sendJson(res, rev.ok ? 200 : 404, rev);
    }
    if (pathname === '/api/cluster/jobs' && req.method === 'GET') {
      return sendJson(res, 200, { jobs: jobManager.listJobs(100) });
    }
    if (pathname === '/api/cluster/jobs' && req.method === 'POST') {
      if (!isAuthorizedAdmin(req)) return sendJson(res, 401, { error: 'Admin authentication required' });
      const body = await readJsonBody(req);
      const valid = validateJobPayload(body);
      if (!valid.ok) return sendJson(res, 400, { error: valid.error });
      const sub = jobManager.submitJob(valid.job);
      if (!sub.ok) return sendJson(res, sub.status || 409, { error: sub.error, decision: sub.decision });
      return sendJson(res, 201, { job: sub.job, decision: sub.job.decision });
    }
    const jobCancelMatch = pathname.match(/^\/api\/cluster\/jobs\/([^/]+)\/cancel$/);
    if (jobCancelMatch && req.method === 'POST') {
      if (!isAuthorizedAdmin(req)) return sendJson(res, 401, { error: 'Admin authentication required' });
      const jobId = decodeURIComponent(jobCancelMatch[1]);
      const resCancel = jobManager.cancelJob(jobId);
      return sendJson(res, resCancel.ok ? 200 : 404, resCancel);
    }
    const jobIdMatch = pathname.match(/^\/api\/cluster\/jobs\/([^/]+)$/);
    if (jobIdMatch && req.method === 'GET') {
      const job = jobManager.getJob(decodeURIComponent(jobIdMatch[1]));
      if (!job) return sendJson(res, 404, { error: 'Job not found' });
      return sendJson(res, 200, { job });
    }
    if (pathname === '/api/cluster/audit' && req.method === 'GET') {
      if (!isAuthorizedAdmin(req)) return sendJson(res, 401, { error: 'Admin authentication required' });
      return sendJson(res, 200, { events: clusterRegistry.getAuditLog(100) });
    }

    // Explicit Real DSM Object/Page API (separate from educational T1 simulator)
    if (pathname === '/api/cluster/dsm/objects' && req.method === 'GET') {
      return sendJson(res, 200, { objects: dsmRuntime.listObjects() });
    }
    const dsmLockMatch = pathname.match(/^\/api\/cluster\/dsm\/objects\/([^/]+)\/(lock|unlock)$/);
    if (dsmLockMatch && req.method === 'POST') {
      if (!isAuthorizedAdminOrWorker(req)) return sendJson(res, 401, { error: 'Admin or valid worker authentication required' });
      const objId = decodeURIComponent(dsmLockMatch[1]);
      const op = dsmLockMatch[2];
      const body = await readJsonBody(req);
      const actor = typeof body.actor === 'string' && body.actor.trim() ? body.actor.trim().slice(0, 64) : 'controller';
      const out = op === 'lock'
        ? dsmRuntime.acquireLock(objId, actor, body.leaseMs)
        : dsmRuntime.releaseLock(objId, actor);
      return sendJson(res, out.ok ? 200 : (out.status || 400), out);
    }
    const dsmObjMatch = pathname.match(/^\/api\/cluster\/dsm\/objects\/([^/]+)$/);
    if (dsmObjMatch) {
      const objId = decodeURIComponent(dsmObjMatch[1]);
      if (req.method === 'GET') {
        const actor = (url.searchParams.get('actor') || 'controller').slice(0, 64);
        const out = dsmRuntime.read(objId, actor);
        return sendJson(res, out.ok ? 200 : (out.status || 404), out);
      }
      if (req.method === 'PUT') {
        if (!isAuthorizedAdminOrWorker(req)) return sendJson(res, 401, { error: 'Admin or valid worker authentication required' });
        const body = await readJsonBody(req);
        const actor = typeof body.actor === 'string' && body.actor.trim() ? body.actor.trim().slice(0, 64) : 'controller';
        const out = dsmRuntime.write(objId, body.value, actor);
        return sendJson(res, out.ok ? 200 : (out.status || 400), out);
      }
    }

    // Multi-host MPI & Hybrid MPI+OpenMP launch planner
    if (pathname === '/api/cluster/mpi/plan' && req.method === 'GET') {
      const plan = buildMultiHostMpiPlan({
        workers: clusterRegistry.listWorkers(),
        ranksPerWorker: Number(url.searchParams.get('ranksPerWorker') || 1),
        ompThreadsPerRank: Number(url.searchParams.get('ompThreadsPerRank') || 2),
        workload: url.searchParams.get('workload') || 'mpi_sum',
        n: Number(url.searchParams.get('n') || 10_000_000),
        mpiFlavor: url.searchParams.get('mpiFlavor') === 'openmpi' ? 'openmpi' : 'msmpi',
      });
      return sendJson(res, 200, plan);
    }
    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { error: 'API endpoint not found' });
    }

    // --- Trailing Slash Normalization (301 redirect) ---
    if (pathname.length > 1 && pathname.endsWith('/')) {
      const trimmed = pathname.replace(/\/+$/, '');
      if (ROUTE_BY_SLUG[trimmed]) {
        res.writeHead(301, { Location: trimmed + url.search });
        return res.end();
      }
    }

    // --- Clean Semantic Page Slugs (SSR Meta Injection) ---
    const matchedRoute = ROUTE_BY_SLUG[pathname];
    if (matchedRoute) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(renderRouteHtml(matchedRoute));
    }

    // --- Explicit 404 Page Route ---
    if (pathname === '/404' || pathname === '/404.html') {
      return sendNotFound(res, pathname);
    }

    // --- Static Assets ---
    const safePath = path.normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, '');
    const assetPath = path.join(FRONTEND_DIR, safePath);
    if (path.extname(assetPath) && fs.existsSync(assetPath) && fs.statSync(assetPath).isFile()) {
      const ext = path.extname(assetPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': ext === '.svg' ? 'public, max-age=86400' : 'no-cache',
      });
      return fs.createReadStream(assetPath).pipe(res);
    }

    // --- Real HTTP 404 for Any Unknown Slug ---
    return sendNotFound(res, pathname);
  } catch (err) {
    console.error('[Server Error]', err);
    return sendJson(res, 500, { error: err.message || 'Internal Server Error' });
  }
};

const useTls = Boolean(process.env.GRIDMEM_TLS_CERT && process.env.GRIDMEM_TLS_KEY);
const server = useTls
  ? https.createServer({
      cert: fs.readFileSync(process.env.GRIDMEM_TLS_CERT),
      key: fs.readFileSync(process.env.GRIDMEM_TLS_KEY),
    }, requestHandler)
  : http.createServer(requestHandler);

server.listen(PORT, HOST, () => {
  const proto = useTls ? 'https' : 'http';
  console.log(`\n╔════════════════════════════════════════════════════════════╗`);
  console.log(`║   GRIDMEM — PDC CCP & Heterogeneous Cluster Controller    ║`);
  console.log(`║   Local Server : ${proto}://localhost:${PORT}                    ║`);
  console.log(`║   TLS Enabled  : ${String(useTls).padEnd(37)}║`);
  console.log(`║   Admin Auth   : ENABLED (${configuredAdminToken ? 'from GRIDMEM_ADMIN_TOKEN' : 'generated'})        ║`);
  console.log(`╚════════════════════════════════════════════════════════════╝`);
  if (!configuredAdminToken) {
    console.log(`[Security] Generated session Admin Token (paste into /cluster UI): ${adminTokenPlain}\n`);
  } else {
    console.log('');
  }
});
