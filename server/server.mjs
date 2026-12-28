import http from 'node:http';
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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const FRONTEND_DIR = path.join(ROOT_DIR, 'frontend');
const INDEX_PATH = path.join(FRONTEND_DIR, 'index.html');
const NOT_FOUND_PATH = path.join(FRONTEND_DIR, '404.html');
const DATA_PATH = path.join(ROOT_DIR, 'data', 'latest_results.json');
const REPORT_PATH = path.join(ROOT_DIR, 'report', 'TECHNICAL_REPORT.md');

const PORT = Number(process.env.PORT || 3080);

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

const server = http.createServer(async (req, res) => {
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
});

server.listen(PORT, () => {
  console.log(`\n╔════════════════════════════════════════════════════════════╗`);
  console.log(`║   GRIDMEM — PDC CCP Brutalist Workbench                   ║`);
  console.log(`║   Local Server : http://localhost:${PORT}                    ║`);
  console.log(`║   Custom Domain: ${SITE_CONFIG.baseUrl.padEnd(37)}║`);
  console.log(`╚════════════════════════════════════════════════════════════╝\n`);
});
