# GRIDMEM — PDC Complex Computing Problem (CCP) Workbench

A **unique, full-stack, zero-dependency, offline-ready** research workbench built for the Parallel and Distributed Computing (PDC) CCP:
**"Design and Performance Analysis of a Distributed Shared Memory System for Parallel Data Processing" (30 Marks)**.

## What Makes This Submission Stand Out
- **Zero-dependency live backend** (`server/server.mjs`) running real multi-threaded shared-memory benchmarks (`worker_threads + SharedArrayBuffer + Atomics`) and real multi-process distributed-memory benchmarks (`child_process.fork + IPC`) on the exact **10,000,000-integer dataset**.
- **Interactive offline web dashboard** (`frontend/`):
  - **Overview & CLO Tracker** — Live KPIs, cross-model charts, full 30-mark rubric matrix.
  - **Task 1 (5 Marks)** — Interactive 4-node × 8 GB DSM cluster with live MSI directory coherence, page-fault animation, invalidation log, and AMAT latency calculator.
  - **Task 2 (7 Marks)** — Exhaustive Node A (`+50`) / Node B (`−20`) interleaving builder, Strict/Sequential/Release consistency comparator, AND a **live 800-trial concurrent race-condition stress test**.
  - **Task 3 (6 Marks)** — Real 10M-int Sequential vs Reduction vs Unsynchronized vs Atomic vs Critical vs False Sharing benchmarks with Amdahl's Law overlay.
  - **Task 4 (7 Marks)** — Real multi-process Scatter / Compute / Reduce breakdown with live latency injection, load-imbalance skew sliders, and OpenMP vs MPI vs DSM crossover.
  - **Task 5 (5 Marks)** — All 5 CCP scenarios verbatim + interactive 4→32 node & latency decision simulator with radar chart.
  - **Report & Source Code** — Printable PDF-ready academic technical report + downloadable `.md` + live syntax-highlighted code explorer.
- **Complete Native C/C++ Implementations** (`cpp/src/`):
  - `sequential_sum.c`
  - `openmp_sum.c`
  - `mpi_sum.c`
  - `dsm_prototype.cpp`
  - `Makefile` & `build_windows.ps1`

## Quick Start (Zero Installation Required!)

### Windows
Double-click **`START.bat`** or run:
```powershell
node server/server.mjs
```
Then open **http://localhost:3080** in your browser.

### Re-run Full Benchmark Suite from CLI
```bash
node server/benchmark_runner.mjs
```

### Compile & Run Native C/C++ OpenMP & MPI (Linux / WSL / MinGW + MS-MPI)
```bash
cd cpp
make all
make run-all
```
Or on Windows PowerShell:
```powershell
.\cpp\build_windows.ps1
```

## Project Structure
```
dsm-pdc-workbench/
├── START.bat                     # One-click Windows launcher
├── README.md                     # This guide
├── cpp/
│   ├── Makefile                  # Linux/macOS/WSL/MinGW build
│   ├── build_windows.ps1         # Windows toolchain helper
│   └── src/
│       ├── sequential_sum.c      # Task 3 sequential 10M baseline
│       ├── openmp_sum.c          # Task 3 OpenMP (6 modes + false sharing)
│       ├── mpi_sum.c             # Task 4 MPI Scatterv/Reduce/Allreduce/SendRecv
│       └── dsm_prototype.cpp     # Tasks 1 & 2 C++17 4-node MSI DSM prototype
├── server/
│   ├── server.mjs                # Zero-dependency HTTP API + static server
│   ├── benchmark_runner.mjs      # Orchestrates real OS thread/process experiments
│   └── workers/
│       ├── omp_worker.mjs        # SharedArrayBuffer parallel worker
│       ├── mpi_worker.mjs        # Isolated child-process IPC worker
│       └── race_worker.mjs       # Real concurrent Task 2 race tester
├── frontend/
│   ├── index.html
│   ├── css/styles.css            # Dark research studio + @media print white paper
│   └── js/
│       ├── app.js                # State, router, live API client
│       ├── charts.js             # Zero-dependency crisp SVG chart library
│       └── views/                # Overview, Task 1–5, Report & Code
├── data/
│   └── latest_results.json       # Real measured hardware telemetry
└── report/
    └── TECHNICAL_REPORT.md       # Complete academic report (PDF printable in app)
```
