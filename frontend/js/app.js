import { renderOverview } from './views/overview.js';
import { renderTask1 } from './views/task1_dsm.js';
import { renderTask2 } from './views/task2_consistency.js';
import { renderTask3 } from './views/task3_openmp.js';
import { renderTask4 } from './views/task4_mpi.js';
import { renderTask5 } from './views/task5_analysis.js';
import { renderReportAndCode } from './views/report_code.js';
import { renderCluster } from './views/cluster.js';
import { renderClusterAnalytics } from './views/cluster_analytics.js';

const DEFAULT_BASE_URL = 'https://gridmem.edu.pk';

const ROUTES = {
  overview: {
    slug: '/',
    title: 'GRIDMEM — Distributed Shared Memory, OpenMP & MPI Analysis',
    h1: 'Executive Overview & CLO Alignment',
    sub: 'Distributed Shared Memory vs OpenMP vs MPI — Live Experimental Telemetry',
    desc: 'Interactive Parallel and Distributed Computing research workbench comparing Distributed Shared Memory (DSM), OpenMP, and MPI on a real 10-million-integer benchmark.',
  },
  task1: {
    slug: '/dsm-architecture',
    title: 'DSM Architecture & MSI Coherence Simulator | GRIDMEM',
    h1: 'Distributed Shared Memory Architecture Analysis',
    sub: 'Task 1 (5 Marks) · 4-Node × 8 GB Virtual Shared Memory Cluster & Directory Coherence',
    desc: 'Explore how a 4-node, 32 GB logical Distributed Shared Memory cluster handles remote page faults, MSI coherence states, invalidations, and AMAT latency penalties.',
  },
  task2: {
    slug: '/memory-consistency',
    title: 'Memory Consistency & Race Condition Lab | GRIDMEM',
    h1: 'Memory Consistency & Synchronization Analysis',
    sub: 'Task 2 (7 Marks) · Node A (+50) / Node B (−20) Interleavings, Strict vs Sequential vs Release',
    desc: 'Analyze all 6 valid interleavings for shared variable X=100, compare Strict, Sequential, and Release Consistency, and run a live 800-trial race condition stress test.',
  },
  task3: {
    slug: '/openmp-benchmark',
    title: 'OpenMP 10M-Integer Shared-Memory Benchmark | GRIDMEM',
    h1: 'Shared-Memory Programming with OpenMP',
    sub: 'Task 3 (6 Marks) · Sequential vs Reduction vs Atomic vs Critical vs False Sharing',
    desc: 'Measured 10,000,000-integer parallel summation across 1, 2, 4, and 8 threads examining reduction scaling, race corruption, mutex overhead, and 64-byte false sharing.',
  },
  task4: {
    slug: '/mpi-benchmark',
    title: 'MPI Distributed-Memory Benchmark & Latency Lab | GRIDMEM',
    h1: 'Distributed-Memory Programming with MPI',
    sub: 'Task 4 (7 Marks) · Scatter / Compute / Reduce Breakdown, Latency & Load Imbalance',
    desc: 'Evaluate explicit MPI message passing across 1, 2, 4, and 8 processes with communication overhead breakdowns, injected network latency, and OpenMP vs DSM comparisons.',
  },
  task5: {
    slug: '/critical-analysis',
    title: 'Critical Analysis & 4–32 Node Decision Engine | GRIDMEM',
    h1: 'Critical Analysis & Performance Evaluation',
    sub: 'Task 5 (5 Marks) · 5-Scenario Decision Matrix & Interactive Scaling Predictor',
    desc: 'Compare OpenMP, MPI, and Distributed Shared Memory across 5 engineering scenarios with suitability scores, radar visualization, and a 4-to-32-node scaling simulator.',
  },
  report: {
    slug: '/report-and-code',
    title: 'Technical Report & C/C++ Source Code | GRIDMEM',
    h1: 'Technical Report & Source Code Repository',
    sub: 'Deliverables · Printable Academic PDF Report + OpenMP, MPI & DSM Prototype Code',
    desc: 'Read, download, or print the complete 30-mark PDC CCP technical report and browse compile-ready C/C++ OpenMP, MPI, and Software DSM prototype implementations.',
  },
  cluster: {
    slug: '/cluster',
    title: 'Heterogeneous Cluster & Jobs | GRIDMEM',
    h1: 'Heterogeneous Cluster & Job Scheduler',
    sub: 'Live Workers · Remote CPU Execution · Explainable Scheduler · Explicit DSM API',
    desc: 'Monitor registered physical workers, submit allow-listed CPU workloads, inspect explainable scheduling decisions, and coordinate explicit DSM objects.',
  },
  clusterAnalytics: {
    slug: '/cluster-analytics',
    title: 'Cluster Graphs & Timeline | GRIDMEM',
    h1: 'Cluster Graphs & Execution Timeline',
    sub: 'Live Gantt Timeline · Queue vs Compute Line Graph · Per-Worker Breakdown',
    desc: 'Interactive measured graphs showing worker timelines, queue wait, compute time, transfer overhead, and cumulative utilization across cluster jobs.',
  },
};

const SLUG_TO_KEY = Object.fromEntries(Object.entries(ROUTES).map(([k, r]) => [r.slug, k]));

const state = {
  view: 'overview',
  data: null,
  busy: false,
  baseUrl: DEFAULT_BASE_URL,
};

function resolveViewFromPath(pathname) {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return SLUG_TO_KEY[clean] || null;
}

function updateSeoHead(viewKey) {
  const r = ROUTES[viewKey] || ROUTES.overview;
  const canonicalUrl = `${state.baseUrl}${r.slug}`;

  document.title = r.title;
  document.body.dataset.page = viewKey;

  const setAttr = (sel, attr, val) => {
    const el = document.querySelector(sel);
    if (el) el.setAttribute(attr, val);
  };

  setAttr('meta[data-meta="description"]', 'content', r.desc);
  setAttr('link[data-meta="canonical"]', 'href', canonicalUrl);
  setAttr('meta[data-meta="og:title"]', 'content', r.title);
  setAttr('meta[data-meta="og:description"]', 'content', r.desc);
  setAttr('meta[data-meta="og:url"]', 'content', canonicalUrl);
  setAttr('meta[data-meta="twitter:title"]', 'content', r.title);
  setAttr('meta[data-meta="twitter:description"]', 'content', r.desc);

  const ld = document.getElementById('page-jsonld');
  if (ld) {
    ld.textContent = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': viewKey === 'overview' ? 'WebApplication' : 'TechArticle',
      name: r.title,
      headline: r.h1,
      description: r.desc,
      url: canonicalUrl,
      inLanguage: 'en',
    });
  }
}

function toast(msg, kind = 'info') {
  const host = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

function updateChrome() {
  const r = ROUTES[state.view] || ROUTES.overview;
  updateSeoHead(state.view);
  document.getElementById('topbar-title').textContent = r.h1;
  document.getElementById('topbar-subtitle').textContent = r.sub;

  document.querySelectorAll('.nav-item').forEach((el) => {
    const active = el.getAttribute('data-view') === state.view;
    el.classList.toggle('active', active);
    if (active) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });

  const env = state.data?.environment;
  const pill = document.getElementById('sidebar-env-pill');
  const chip = document.getElementById('engine-chip');
  if (env) {
    pill.querySelector('.cluster-title').textContent = `${env.logicalCores} Cores · ${env.totalMemGB} GB`;
    pill.querySelector('.cluster-sub').textContent = `Node ${env.nodeVersion} · ${env.platform}`;
    const hasNative = Boolean(env.nativeReady || (env.nativeToolchain?.gcc && env.nativeToolchain?.mpicc));
    chip.textContent = hasNative ? 'Native C / OpenMP / MS-MPI Active' : 'Demo Proxy Fallback Active';
  }
}

function setBusy(flag, label) {
  state.busy = flag;
  const btn = document.getElementById('btn-run-all');
  if (btn) {
    btn.disabled = flag;
    btn.innerHTML = flag ? `⏳ ${label || 'Running…'}` : `<span class="btn-icon">▶</span> Run Full Suite`;
  }
}

function renderView() {
  updateChrome();
  const container = document.getElementById('view-container');
  if (state.view === 'overview') renderOverview(container, state, actions);
  else if (state.view === 'task1') renderTask1(container, state, actions);
  else if (state.view === 'task2') renderTask2(container, state, actions);
  else if (state.view === 'task3') renderTask3(container, state, actions);
  else if (state.view === 'task4') renderTask4(container, state, actions);
  else if (state.view === 'task5') renderTask5(container, state, actions);
  else if (state.view === 'report') renderReportAndCode(container, state, actions);
  else if (state.view === 'cluster') renderCluster(container, state, actions);
  else if (state.view === 'clusterAnalytics') renderClusterAnalytics(container, state, actions);
  document.querySelector('.sidebar')?.classList.remove('open');
}

const actions = {
  toast,
  navigate(view, { push = true } = {}) {
    if (!ROUTES[view]) {
      window.location.href = '/404';
      return;
    }
    state.view = view;
    if (push && window.location.pathname !== ROUTES[view].slug) {
      window.history.pushState({ view }, ROUTES[view].title, ROUTES[view].slug);
    }
    renderView();
    document.querySelector('.content-scroll')?.scrollTo({ top: 0, behavior: 'smooth' });
  },
  async runAll() {
    if (state.busy) return;
    setBusy(true, 'Benchmarking…');
    toast('Running full OpenMP, MPI & Race suite on 10M integers…');
    try {
      const res = await fetch('/api/run/all', { method: 'POST' });
      if (!res.ok) throw new Error('Suite execution failed');
      state.data = await res.json();
      toast('All live benchmarks completed & saved!', 'ok');
      renderView();
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  },
  async runOpenMP() {
    if (state.busy) return;
    setBusy(true, 'OpenMP…');
    toast('Executing live 10M-integer shared-memory suite…');
    try {
      const res = await fetch('/api/run/openmp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ n: 10_000_000, contendedN: 250_000 }),
      });
      if (!res.ok) throw new Error('OpenMP benchmark failed');
      state.data.openmp = await res.json();
      toast('OpenMP shared-memory telemetry updated!', 'ok');
      renderView();
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  },
  async runMPI(cfg) {
    if (state.busy) return;
    setBusy(true, 'MPI…');
    toast(`Executing live MPI run (mode=${cfg.mode}, lat=${cfg.latencyMs}ms, imb=${cfg.imbalancePct}%)…`);
    try {
      const res = await fetch('/api/run/mpi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ n: 10_000_000, ...cfg }),
      });
      if (!res.ok) throw new Error('MPI benchmark failed');
      const data = await res.json();
      if (data.storedSlot === 'mpiDemo') {
        state.data.mpiDemo = data;
        toast('Demo latency/imbalance telemetry saved separately (Native MPI preserved)!', 'ok');
      } else {
        state.data.mpi = data;
        toast('MPI telemetry updated!', 'ok');
      }
      renderView();
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  },
  async runRace(mode) {
    if (state.busy) return;
    setBusy(true, 'Race Lab…');
    toast(`Running 800 concurrent Node A/B trials (${mode})…`);
    try {
      const res = await fetch('/api/run/race', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trials: 800, mode }),
      });
      if (!res.ok) throw new Error('Race experiment failed');
      state.data.raceLab = state.data.raceLab || {};
      state.data.raceLab[mode] = await res.json();
      toast(`Live race test (${mode}) complete!`, 'ok');
      renderView();
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  },
};

async function init() {
  // Determine initial view from clean slug URL
  const initialView = resolveViewFromPath(window.location.pathname);
  if (!initialView) {
    window.location.replace('/404');
    return;
  }
  state.view = initialView;

  // Intercept internal anchor clicks for SPA History API navigation (preserves real URLs for SEO/middle-click)
  document.addEventListener('click', (e) => {
    const link = e.target.closest('a[data-route]');
    if (!link) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    const targetSlug = link.getAttribute('data-route');
    const key = resolveViewFromPath(targetSlug);
    if (key) {
      e.preventDefault();
      actions.navigate(key);
    }
  });

  window.addEventListener('popstate', () => {
    const key = resolveViewFromPath(window.location.pathname);
    if (key) {
      state.view = key;
      renderView();
    } else {
      window.location.reload();
    }
  });

  document.getElementById('btn-run-all')?.addEventListener('click', () => actions.runAll());
  document.getElementById('mobile-menu-btn')?.addEventListener('click', () => {
    document.querySelector('.sidebar')?.classList.toggle('open');
  });

  try {
    const [routeRes, res] = await Promise.all([fetch('/api/routes'), fetch('/api/results')]);
    if (routeRes.ok) {
      const cfg = await routeRes.json();
      if (cfg.site?.baseUrl) state.baseUrl = cfg.site.baseUrl;
    }
    if (res.ok) {
      state.data = await res.json();
    } else {
      await actions.runAll();
      return;
    }
  } catch {
    toast('Could not load saved results — click Run Full Suite', 'err');
  }
  renderView();
}

init();
