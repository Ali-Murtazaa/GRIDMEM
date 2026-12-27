// Single source of truth for custom domain, clean slugs, SEO metadata & unique page identities.
// Override domain at runtime via: PUBLIC_BASE_URL=https://yourdomain.com node server/server.mjs

export const SITE_CONFIG = {
  siteName: 'GRIDMEM',
  customDomain: 'gridmem.edu.pk',
  baseUrl: (process.env.PUBLIC_BASE_URL || 'https://gridmem.edu.pk').replace(/\/+$/, ''),
  author: 'PDC Complex Computing Problem Research Group',
  lastMod: '2026-12-27',
};

export const ROUTES = [
  {
    key: 'overview',
    slug: '/',
    title: 'GRIDMEM — Distributed Shared Memory, OpenMP & MPI Analysis',
    h1: 'Executive Overview & CLO Alignment',
    subtitle: 'Distributed Shared Memory vs OpenMP vs MPI — Live Experimental Telemetry',
    description: 'Interactive Parallel and Distributed Computing research workbench comparing Distributed Shared Memory (DSM), OpenMP, and MPI on a real 10-million-integer benchmark.',
    accent: '#0B0B0C',
    priority: '1.0',
    changefreq: 'weekly',
  },
  {
    key: 'task1',
    slug: '/dsm-architecture',
    title: 'DSM Architecture & MSI Coherence Simulator | GRIDMEM',
    h1: 'Distributed Shared Memory Architecture Analysis',
    subtitle: 'Task 1 (5 Marks) · 4-Node × 8 GB Virtual Shared Memory Cluster & Directory Coherence',
    description: 'Explore how a 4-node, 32 GB logical Distributed Shared Memory cluster handles remote page faults, MSI coherence states, invalidations, and AMAT latency penalties.',
    accent: '#1246FF',
    priority: '0.9',
    changefreq: 'monthly',
  },
  {
    key: 'task2',
    slug: '/memory-consistency',
    title: 'Memory Consistency & Race Condition Lab | GRIDMEM',
    h1: 'Memory Consistency & Synchronization Analysis',
    subtitle: 'Task 2 (7 Marks) · Node A (+50) / Node B (−20) Interleavings, Strict vs Sequential vs Release',
    description: 'Analyze all 6 valid interleavings for shared variable X=100, compare Strict, Sequential, and Release Consistency, and run a live 800-trial race condition stress test.',
    accent: '#D9A600',
    priority: '0.9',
    changefreq: 'monthly',
  },
  {
    key: 'task3',
    slug: '/openmp-benchmark',
    title: 'OpenMP 10M-Integer Shared-Memory Benchmark | GRIDMEM',
    h1: 'Shared-Memory Programming with OpenMP',
    subtitle: 'Task 3 (6 Marks) · Sequential vs Reduction vs Atomic vs Critical vs False Sharing',
    description: 'Measured 10,000,000-integer parallel summation across 1, 2, 4, and 8 threads examining reduction scaling, race corruption, mutex overhead, and 64-byte false sharing.',
    accent: '#0E7C4D',
    priority: '0.9',
    changefreq: 'monthly',
  },
  {
    key: 'task4',
    slug: '/mpi-benchmark',
    title: 'MPI Distributed-Memory Benchmark & Latency Lab | GRIDMEM',
    h1: 'Distributed-Memory Programming with MPI',
    subtitle: 'Task 4 (7 Marks) · Scatter / Compute / Reduce Breakdown, Latency & Load Imbalance',
    description: 'Evaluate explicit MPI message passing across 1, 2, 4, and 8 processes with communication overhead breakdowns, injected network latency, and OpenMP vs DSM comparisons.',
    accent: '#5B2EFF',
    priority: '0.9',
    changefreq: 'monthly',
  },
  {
    key: 'task5',
    slug: '/critical-analysis',
    title: 'Critical Analysis & 4–32 Node Decision Engine | GRIDMEM',
    h1: 'Critical Analysis & Performance Evaluation',
    subtitle: 'Task 5 (5 Marks) · 5-Scenario Decision Matrix & Interactive Scaling Predictor',
    description: 'Compare OpenMP, MPI, and Distributed Shared Memory across 5 engineering scenarios with suitability scores, radar visualization, and a 4-to-32-node scaling simulator.',
    accent: '#E63B2E',
    priority: '0.9',
    changefreq: 'monthly',
  },
  {
    key: 'report',
    slug: '/report-and-code',
    title: 'Technical Report & C/C++ Source Code | GRIDMEM',
    h1: 'Technical Report & Source Code Repository',
    subtitle: 'Deliverables · Printable Academic PDF Report + OpenMP, MPI & DSM Prototype Code',
    description: 'Read, download, or print the complete 30-mark PDC CCP technical report and browse compile-ready C/C++ OpenMP, MPI, and Software DSM prototype implementations.',
    accent: '#2B2B30',
    priority: '0.8',
    changefreq: 'monthly',
  },
];

export const ROUTE_BY_SLUG = Object.fromEntries(ROUTES.map((r) => [r.slug, r]));
export const ROUTE_BY_KEY = Object.fromEntries(ROUTES.map((r) => [r.key, r]));
