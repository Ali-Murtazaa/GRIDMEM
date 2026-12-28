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

### Measured Results (`N = 10,000,000` integers, `Intel(R) Core(TM) i5-10200H CPU @ 2.40GHz`, 8 logical cores, 15.78 GB RAM)

> **Toolchain:** MSYS2 UCRT64 GCC `16.2.0` (`-O3`, OpenMP via `libgomp`) and Microsoft MPI `10.1` (`-lmsmpi`, `mpiexec`). Snapshot: `data/latest_results.json` (`2026-12-28T20:55:45.809Z`). Native OpenMP and MPI results below are **medians of 5 runs**. The Node.js `worker_threads` / `child_process` runtime remains as an automatic **Demo** fallback (and injected latency/imbalance runs are stored separately under `mpiDemo`).

| Experiment / Mode | Source | Units | Median Time | Notable Metric | Correctness |
| --- | --- | --- | --- | --- | --- |
| OpenMP Sequential Baseline (`openmp_sum.exe`) | **Native** | 1 | `5.187 ms` | 5-run median (`250K` seq: `0.080 ms`) | Match (`505,000,000`) |
| OpenMP `reduction` | **Native** | 1T / 2T / 4T / 8T | `5.913` / `3.922` / `3.732` / `2.548 ms` | `0.88×` / `1.32×` / `1.39×` / **`2.04×`** | Match (`505,000,000`) |
| OpenMP `unsynchronized` (10M) | **Native** | 2T / 4T / 8T | `3.822` / `5.175` / `2.274 ms` | Lost 50%–75% of updates | **Race (Corrupt)** |
| OpenMP `atomic` (250K, seq `0.080 ms`) | **Native** | 1T / 8T | `2.280 ms` / `6.982 ms` | `0.011×` at 8T | Match (`12,625,000`) |
| OpenMP `critical` (250K, seq `0.080 ms`) | **Native** | 1T / 8T | `7.529 ms` / `23.247 ms` | `0.003×` at 8T | Match (`12,625,000`) |
| OpenMP `false_sharing` vs `padded_local` | **Native** | 2T / 8T | `3.561` vs `3.772 ms` / `2.460` vs `2.776 ms` | No clear penalty on this run | Match (`505,000,000`) |
| MPI `reduce` (`mpi_sum.exe`, seq ref `7.617 ms`) | **Native** | 1P / 2P / 4P / 8P | `36.53` / `26.83` / `26.14` / `31.78 ms` | `79.5%`→`96.8%` comm (compute `1.017 ms` at 8P) | Match (`505,000,000`) |
| MPI `send_recv` binary tree (`mpi_sum.exe`) | **Native** | 1P / 2P / 4P / 8P | `24.62` / `24.41` / `23.69` / `26.57 ms` | `77.1%`→`96.4%` comm | Match (`505,000,000`) |
| Race Lab (`800` trials, 2 threads) | **Demo** | 2T | — | Unsync `17.75%` vs Atomic/Mutex `100%` | Verified |
| MPI One-Sided RMA (`dsm_rma.exe`, 4 KB) | **Native** | 4P (1 PC) | `1.44 µs` local / `12.57 µs` remote `Get` | `8.75×` `Get` / `3.63×` `Put` ratio (not network!) | `Get` & `Put→Get` MATCH |

> **Important Honesty Note:** `dsm_rma.exe` uses MPI-3 one-sided shared windows (`MPI_Win_allocate`, `MPI_Win_lock`, `MPI_Get`, `MPI_Put`, `MPI_Win_fence`). It is **not** a full DSM with automatic cache coherence or page-fault trapping, and **single-PC results are NOT network measurements**. For 4-node MSI directory simulation, see `dsm_prototype.cpp` (**Simulated**).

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

### Automated Windows Setup (Installs Toolchains + Builds All 5 Native Binaries)

```powershell
# Check what is already installed (no changes made)
powershell -NoProfile -ExecutionPolicy Bypass -File .\setup_windows.ps1 -CheckOnly

# Install any missing toolchains (Node.js, MSYS2 UCRT64 + libgomp, MS-MPI Runtime/SDK) & build
powershell -NoProfile -ExecutionPolicy Bypass -File .\setup_windows.ps1
```

### Quick Start (Zero npm/pip Dependencies)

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
- [dsm_prototype.cpp](cpp/src/dsm_prototype.cpp) — C++17 4-node MSI directory DSM prototype & interleaving verifier (**Simulated**)
- [dsm_rma.c](cpp/src/dsm_rma.c) — MPI-3 one-sided RMA shared-window experiment (`MPI_Win_allocate`, `MPI_Get`, `MPI_Put`, `MPI_Win_lock`, `MPI_Win_fence`)
- [setup_windows.ps1](setup_windows.ps1) — Automated Windows prerequisite checker, installer, and native builder
- [latest_results.json](data/latest_results.json) — Raw measured hardware telemetry

---

## 10. Limitations & Future Improvements

- Live browser execution runs on a single physical machine using OS-level thread/process proxies when native compilers or multi-node clusters are unavailable.
- Software DSM latency and 4–32 node crossover curves are modeled analytically rather than measured over physical InfiniBand/RDMA hardware.
- Future extensions: native `gcc`/`mpicc` remote compilation trigger directly from the API, WebSocket streaming progress telemetry, GPU/CUDA reduction comparison, and containerized multi-node Docker MPI cluster deployment.
