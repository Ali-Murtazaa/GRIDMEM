# GRIDMEM

**Distributed Shared Memory, OpenMP & MPI Performance Analysis Platform**

> **Important:** GRIDMEM includes both compile-ready native **C/C++ (OpenMP & MPI)** source implementations and a zero-dependency **Node.js live execution proxy** (`worker_threads + SharedArrayBuffer` for shared memory and `child_process.fork + IPC` for isolated distributed processes). When native `gcc`/`mpicc` toolchains are absent on the host machine, browser benchmarks execute live via real OS threads and processes through the proxy runtime.

---

## 1. Project Overview & Problem Statement

Modern data-intensive workloads routinely span multiple processor cores and interconnected nodes with physically separate memory. Engineers face persistent tradeoffs between **convenient shared address spaces**, **data consistency**, **synchronization overhead**, **false sharing**, and **network communication latency**—scaling out nodes frequently degrades wall-clock performance instead of improving it.

**GRIDMEM** is a full-stack, zero-dependency, offline-ready research platform that models, executes, visualizes, and compares three parallel computing paradigms on a deterministic **10,000,000-integer dataset (40 MB)**:

- **Distributed Shared Memory (DSM)** — Logically unified 32 GB virtual space across 4 × 8 GB nodes with directory-based MSI coherence.
- **Shared-Memory Parallelism (OpenMP)** — Multi-threaded scaling across 1, 2, 4, and 8 threads examining synchronization, races, and cache-line alignment.
- **Distributed-Memory Message Passing (MPI)** — Multi-process partitioning, scatter/reduce collectives, network latency injection, and load imbalance.

---

## 2. Features

- **4-Node DSM Architecture & MSI Coherence Simulator:** Interactive virtual cluster topology modeling local DRAM hits, remote page faults, write-invalidate broadcasts, central directory state, and AMAT remote latency impact.
- **Memory Consistency & Live Race-Condition Lab:** Exhaustive 6-schedule interleaving explorer for concurrent read–modify–write operations (`X = 100`, `+50` / `−20`), Strict vs Sequential vs Release Consistency comparator, and a real 800-trial concurrent thread stress test.
- **Shared-Memory Benchmark Suite (OpenMP):** Evaluates Sequential baseline, `reduction`, intentional `unsynchronized` race conditions, `atomic` updates, coarse `critical` mutex spinlocks, `false_sharing`, and 64-byte cache-line `padded_local` across 1, 2, 4, and 8 threads.
- **Distributed-Memory Benchmark Suite (MPI):** Measures phase-level `Scatter`, `Compute`, and `Reduce` durations across 1, 2, 4, and 8 isolated processes with interactive **network latency injection**, **straggler load-imbalance skew**, and `MPI_Reduce` vs manual binary-tree `Send/Recv` modes.
- **Critical Analysis & Decision Engine:** Multi-scenario comparative evaluation with suitability radar visualization and an interactive **4 → 32 node scaling & latency predictor**.
- **Brutalist Web Interface & Technical Deliverables:** Clean Swiss-brutalist drafting-grid dashboard, per-route visual themes, custom zero-dependency SVG charts, printable PDF monograph report, downloadable Markdown export, and syntax-highlighted C/C++ source browser.
- **Production Routing & SEO:** Clean semantic URL slugs with History API routing, server-side injected `<title>`, `<meta name="description">`, canonical URLs, Open Graph/Twitter cards, JSON-LD schema, single semantic `<h1>` per page, custom HTTP `404` page, `sitemap.xml`, `robots.txt`, `llms.txt`, and SVG favicon.

---

## 3. Technology Stack

| Component | Technology |
| --- | --- |
| Systems / Native Kernels | C11 (OpenMP, MPI), C++17 (Software DSM Prototype) |
| Backend Runtime | Node.js (v20+), zero external dependencies (`http`, `worker_threads`, `child_process`, `perf_hooks`) |
| Telemetry Persistence | Local JSON store (`data/latest_results.json`) |
| Frontend | Semantic HTML5, CSS3 (Swiss Brutalist Design System), Vanilla ES Modules |
| Visualization | Custom zero-dependency SVG charting & interactive topology engine |
| Build & Tooling | `Makefile`, PowerShell (`build_windows.ps1`), VS Code tasks & launch configs |

---

## 4. Architecture Diagram

```text
+-----------------------------------------------------------------------------+
|                    BROWSER CLIENT  (Swiss Brutalist SPA)                    |
|   /  |  /dsm-architecture  |  /memory-consistency  |  /openmp-benchmark     |
|      |  /mpi-benchmark     |  /critical-analysis   |  /report-and-code      |
+--------------------------------------+--------------------------------------+
                                       |  HTTP / JSON  (SSR Meta + Clean Slugs)
+--------------------------------------v--------------------------------------+
|                GRIDMEM NODE.JS SERVER  (server/server.mjs)                  |
|   Routing · SSR <head> Injection · HTTP 404 · sitemap/robots/llms · REST    |
+--------------------+---------------------------------+----------------------+
                     |                                 |
+--------------------v--------------------+  +---------v----------------------+
|       LIVE BENCHMARK ORCHESTRATOR       |  |     NATIVE C / C++ SUITE       |
|       (server/benchmark_runner.mjs)     |  |         (cpp/src/*.c/cpp)      |
|  - omp_worker.mjs (SharedArrayBuffer)   |  |  - sequential_sum.c            |
|  - mpi_worker.mjs (child_process IPC)   |  |  - openmp_sum.c (7 modes)      |
|  - race_worker.mjs (2-thread collision) |  |  - mpi_sum.c (Scatterv/Reduce) |
+--------------------+--------------------+  |  - dsm_prototype.cpp (MSI)     |
                     |                       +--------------------------------+
+--------------------v--------------------+
|  PERSISTENCE & REPORTS                  |
|  - data/latest_results.json             |
|  - report/TECHNICAL_REPORT.md           |
+-----------------------------------------+
```

---

## 5. Performance & Complexity Summary

### Measured Results (`N = 10,000,000` integers, `AMD Ryzen 5 8645HS`, 12 logical cores, 15.27 GB RAM)

| Experiment / Mode | Units | Compute Time | Notable Metric | Correctness |
| --- | --- | --- | --- | --- |
| Sequential Baseline | 1 | `22.95 ms` | `435.7 M ints/s` | Match (`505,000,000`) |
| Shared-Memory `reduction` | 4T / 8T | `7.17 ms` / `6.27 ms` | `3.20×` / `3.66×` kernel speedup | Match (`505,000,000`) |
| Unsynchronized Race (`250K`) | 2T–8T | `5.15–11.49 ms` | `43%–48%` lost updates | **Race (Corrupt)** |
| Coarse Mutex `critical` (`250K`) | 8T | `37.60 ms` | `6.0×` slower than sequential | Match (`12,625,000`) |
| Concurrent Collision (`800` trials) | 2T | `78.5–94.6 ms` | Unsync `3.13%` vs Atomic/Mutex `100%` | Verified |
| Distributed-Memory MPI-Proxy | 4P | `7.29 ms` compute | `94.4%` comm overhead (Scatter/IPC) | Match (`505,000,000`) |

### Algorithmic & Communication Complexity

| Mechanism | Time Complexity | Communication / Memory Overhead |
| --- | --- | --- |
| Sequential Summation | `O(N)` | `O(1)` extra space |
| OpenMP Reduction | `O(N / P + log P)` | `O(P)` private accumulators |
| MPI Scatterv + Binomial Reduce | `O(N / P + α log P)` | `O(N)` initial scatter, `O(log P)` reduce |
| Manual Binary-Tree Send/Recv | `O(N / P + log P)` | `log₂(P)` sequential hops |
| DSM Write-Invalidate (MSI) | `O(N_sharers)` per write | `1–2` RTTs per remote fault / invalidation |
| Amdahl's Law Speedup Ceiling | `S(P) = 1 / (s + (1 − s) / P)` | Bounded by serial fraction `s` |

---

## 6. Installation & Running

### Quick Start (Zero Dependencies)

```bash
git clone https://github.com/Ali-Murtazaa/GRIDMEM.git
cd GRIDMEM
node server/server.mjs
```

On Windows, you can also double-click **`START.bat`** or open the folder in VS Code and press **`F5`**.

Open **http://localhost:3080**.

### Optional: Custom Domain Override

```bash
PUBLIC_BASE_URL=https://your-domain.com PORT=3080 node server/server.mjs
```

### Optional: Compile Native C/C++ OpenMP & MPI Benchmarks

```bash
# Linux / macOS / WSL / MinGW-w64 + OpenMPI
cd cpp
make all
make run-all
```

```powershell
# Windows (detects gcc, g++, mpicc/mpiexec automatically)
.\cpp\build_windows.ps1
```

---

## 7. Routes & API Overview

### Web Application Slugs
- `/` — Executive Overview & Telemetry Summary
- `/dsm-architecture` — Interactive 4-Node DSM & MSI Coherence Simulator
- `/memory-consistency` — Interleaving Explorer, Consistency Models & Live Race Lab
- `/openmp-benchmark` — Shared-Memory Scaling & Synchronization Suite
- `/mpi-benchmark` — Distributed-Memory Phase Breakdown & Latency Lab
- `/critical-analysis` — Multi-Scenario Evaluation & 4→32 Node Decision Engine
- `/report-and-code` — Printable Technical Report & C/C++ Source Browser
- `/sitemap.xml`, `/robots.txt`, `/llms.txt`, `/favicon.svg` — Discovery & Asset Endpoints
- Unknown paths return HTTP **`404`** with a custom branded error page.

### REST API
- **System:** `GET /api/health`, `GET /api/environment`, `GET /api/routes`
- **Telemetry:** `GET /api/results`
- **Live Benchmarks:** `POST /api/run/all`, `POST /api/run/openmp`, `POST /api/run/mpi`, `POST /api/run/race`
- **Artifacts:** `GET /api/code`, `GET /api/code/<filename>`, `GET /api/report`, `GET /api/report?download=1`

---

## 8. Running Benchmarks & Verification

```bash
# Re-run full 10M-integer suite and refresh data/latest_results.json
node server/benchmark_runner.mjs

# Syntax-check all JavaScript / ES modules
node --check server/server.mjs
node --check server/benchmark_runner.mjs
node --check frontend/js/app.js
```

---

## 9. Documentation & Source Index

- [TECHNICAL_REPORT.md](report/TECHNICAL_REPORT.md) — Full architectural, consistency, and experimental performance analysis
- [sequential_sum.c](cpp/src/sequential_sum.c) — Single-threaded 10M-integer baseline
- [openmp_sum.c](cpp/src/openmp_sum.c) — 7-mode OpenMP shared-memory benchmark suite
- [mpi_sum.c](cpp/src/mpi_sum.c) — `MPI_Scatterv`, `MPI_Reduce`, `MPI_Allreduce`, and manual tree reduction
- [dsm_prototype.cpp](cpp/src/dsm_prototype.cpp) — C++17 4-node MSI directory DSM prototype & interleaving verifier
- [latest_results.json](data/latest_results.json) — Raw measured hardware telemetry

---

## 10. Limitations & Future Improvements

- Live browser execution runs on a single physical machine using OS-level thread/process proxies when native compilers or multi-node clusters are unavailable.
- Software DSM latency and 4–32 node crossover curves are modeled analytically rather than measured over physical InfiniBand/RDMA hardware.
- Future extensions: native `gcc`/`mpicc` remote compilation trigger directly from the API, WebSocket streaming progress telemetry, GPU/CUDA reduction comparison, and containerized multi-node Docker MPI cluster deployment.
