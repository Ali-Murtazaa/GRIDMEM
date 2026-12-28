# GRIDMEM: Design and Performance Analysis of a Distributed Shared Memory System for Parallel Data Processing

**Course:** Parallel and Distributed Computing (PDC)  
**Assessment:** Complex Computing Problem (CCP) — Total Marks: **30**  
**Topic:** Distributed Shared Memory (DSM), OpenMP (Shared Memory), and MPI (Distributed Memory)  
**CLO Mapping:** *"Analyze complex problems with shared memory and distributed memory programming with OpenMP and MPI."*

---

## Executive Summary

This report presents a complete architectural, theoretical, and experimental analysis of **Distributed Shared Memory (DSM)** compared directly against **shared-memory programming (OpenMP)** and **distributed-memory message passing (MPI)**. Beyond static analysis, this submission delivers a **full-stack interactive research workbench** combining:

1. Compile-ready native **C/C++ source code** (`sequential_sum.c`, `openmp_sum.c`, `mpi_sum.c`, and `dsm_prototype.cpp`).
2. A **zero-dependency Node.js backend** executing real multi-threaded shared-memory experiments (`worker_threads + SharedArrayBuffer + Atomics`) and real multi-process distributed-memory experiments (`child_process.fork + IPC`) on the exact **10,000,000-integer dataset** (`40 MB`).
3. An **offline-capable interactive web dashboard** featuring an animated 4-node MSI coherence simulator, a live Node A/B race-condition lab, real-time performance charts, latency/imbalance injection controls, a 4-to-32-node decision engine, and this printable report.

> **Scientific Transparency Note:** All native C/C++ benchmarks below were compiled and measured on **`Intel(R) Core(TM) i5-10200H CPU @ 2.40GHz`** (`8` logical cores, `15.78 GB` RAM, Windows 11) using **MSYS2 UCRT64 GCC `16.2.0`** (OpenMP via `libgomp`) and **Microsoft MPI `10.1`** (`-lmsmpi`, `mpiexec`). Native OpenMP and MPI timings are **medians of 5 runs**. Each result is labeled **Native**, **Demo** (Node.js fallback), or **Simulated** (analytical model). The Node.js `worker_threads` / `child_process` runtime remains available as an automatic fallback when native binaries are missing or when injected latency/imbalance is requested.

---

## Task 1: Analysis of Distributed Shared Memory Architecture (5 Marks)

### 1.1 System Model
Four interconnected computing nodes (`Node 0`–`Node 3`) each contain one multicore processor, **8 GB of private physical DRAM**, a local partition of the dataset, and a network link (e.g., 10GbE / RDMA). Together they expose a single **32 GB logically shared virtual address space**.

```text
+-------------------------------------------------------------------------+
|        LOGICAL GLOBAL SHARED ADDRESS SPACE (4 x 8 GB = 32 GB DSM)       |
|                                                                         |
|  +---------------------------+           +---------------------------+  |
|  | Node 0 (Multicore, 8 GB)  |           | Node 1 (Multicore, 8 GB)  |  |
|  | Home: Page 0 (X = 100)    |           | Home: Page 1 (Chunk A)    |  |
|  | Local Page Table + Cache  |           | Local Page Table + Cache  |  |
|  +-------------+-------------+           +-------------+-------------+  |
|                |                                       |                |
|                +----------[ 10GbE / RDMA ]-------------+                |
|                |       Central / Distributed           |                |
|                |       MSI Coherence Directory         |                |
|                +----------[   Interconnect ]-----------+                |
|                |                                       |                |
|  +-------------+-------------+           +-------------+-------------+  |
|  | Node 2 (Multicore, 8 GB)  |           | Node 3 (Multicore, 8 GB)  |  |
|  | Home: Page 2 (Chunk B)    |           | Home: Page 3 (Stats)      |  |
|  | Local Page Table + Cache  |           | Local Page Table + Cache  |  |
|  +---------------------------+           +---------------------------+  |
+-------------------------------------------------------------------------+
```

### 1.2 How DSM Provides a Shared Address Space
- **Unified Virtual Mapping:** Every node maps the same virtual address range (`0x0000_0000`–`0x07_FFFF_FFFF`) into its OS page table. Pages stored locally are marked **Present**; remote pages are marked **Not Present** (or read-only for shared replicas).
- **Page-Fault Trap Handling:** When Node `i` dereferences a remote address, the MMU triggers a page fault intercepted by the DSM runtime. The runtime queries the **Directory** to locate the current owner, fetches the 4 KB page over the interconnect, maps it into local physical RAM, updates state metadata (**MSI: Modified / Shared / Invalid**), and retries the faulting instruction transparently.
- **Directory-Based Coherence:** A directory records each page's authoritative **owner**, **version**, global **state** (`M`/`S`/`I`), and **sharer bitmask**. On writes, all remote `Shared` copies are invalidated (or updated) before the writer commits.

### 1.3 Comparison: Shared Memory vs Distributed Memory vs DSM

| Dimension | Shared Memory (SMP / OpenMP) | Distributed Memory (MPP / MPI) | Distributed Shared Memory (DSM) |
| --- | --- | --- | --- |
| Physical Memory | Single shared DRAM pool | Separate DRAM per node | Separate DRAM, logically unified |
| Address Space | Hardware global address space | Disjoint private spaces | Software-virtualized global space |
| Communication | Implicit load/store | Explicit `Send`/`Recv`/`Reduce` | Implicit page-fault / diff messages |
| Access Latency | ~60–100 ns local DRAM | 1–50 µs explicit batched msgs | ~80 ns hit; 10–150+ µs remote fault |
| False Sharing | 64-byte cache-line granularity | None (no shared pages) | **Severe** (4 KB page granularity) |
| Scalability | Limited (1–2 nodes / NUMA) | Very High (100–10,000+ nodes) | Moderate (4–16 nodes practical) |
| Programmability | High (pragmas) | Lower (manual partitioning) | High abstraction, hard perf tuning |

### 1.4 Remote Memory Access Impact (AMAT Analysis)
Using the Average Memory Access Time formula:

`AMAT = t_local + p_fault * t_remote`

With `t_local = 0.08 µs` (80 ns) and `t_remote = 12 µs` (optimistic 10GbE/RDMA page fetch):
- At **1% remote fault rate:** `AMAT = 0.08 + 0.01 * 12 = 0.20 µs` (**2.5× slower** than local RAM).
- At **5% remote fault rate:** `AMAT = 0.08 + 0.05 * 12 = 0.68 µs` (**8.5× slower** than local RAM).
- At `t_remote = 100 µs` (commodity Ethernet) and 5% faults: `AMAT = 5.08 µs` (**63.5× slower**!).

### 1.5 Consistency Challenges & When DSM Fits
- **Challenges:** Stale cached copies, concurrent write–write conflicts, invalidation broadcast storms (`O(N)` per write), and **page-level false sharing** (two independent variables landing on the same 4 KB page ping-pong across nodes).
- **When DSM Beats Conventional MPI:** (1) Irregular, pointer-rich structures (graphs, dynamic trees) where manual MPI partitioning is complex; (2) Read-mostly shared reference tables; (3) Small clusters (2–8 nodes) with low-latency RDMA; (4) Rapid porting of legacy shared-memory code.

---

## Task 2: Memory Consistency and Synchronization Analysis (7 Marks)

### 2.1 Scenario & Explicit Assumptions
Two nodes, **Node A** (`X = X + 50`) and **Node B** (`X = X - 20`), access logically shared variable `X = 100` without synchronization:
- Step 1: Both nodes execute `Read X`
- Step 2: Compute locally (`+50` / `-20`)
- Step 3: Both nodes execute `Write X`
- Step 4: Both nodes execute `Read X`

**Explicit Assumptions:** Individual reads and writes of `X` are atomic (no torn bytes), each node preserves its own program order (`Read` before `Write`), and initially no mutual exclusion lock guards the read-modify-write (RMW) sequence.

### 2.2 Exhaustive Interleaving Analysis (6 Valid Schedules)

| Schedule (Program Order Preserved) | Execution Trace | Final X | Outcome Classification |
| --- | --- | --- | --- |
| `A:R → A:W → B:R → B:W` | A reads 100, writes 150; B reads 150, writes 130 | **130** | Correct (Serial A→B) |
| `B:R → B:W → A:R → A:W` | B reads 100, writes 80; A reads 80, writes 130 | **130** | Correct (Serial B→A) |
| `A:R → B:R → B:W → A:W` | Both read 100; B writes 80; A overwrites with 150 | **150** | **Lost Update** (`-20` lost) |
| `A:R → B:R → A:W → B:W` | Both read 100; A writes 150; B overwrites with 80 | **80** | **Lost Update** (`+50` lost) |
| `B:R → A:R → A:W → B:W` | Both read 100; A writes 150; B overwrites with 80 | **80** | **Lost Update** (`+50` lost) |
| `B:R → A:R → B:W → A:W` | Both read 100; B writes 80; A overwrites with 150 | **150** | **Lost Update** (`-20` lost) |

**Step 4 Visibility:** Under coherent memory, both nodes eventually read the winning value (`80`, `130`, or `150`). Under **relaxed/incoherent caching** without invalidation flush, Node A and Node B can temporarily read **different stale values** simultaneously (e.g., A sees `150` while B sees `80`!).

### 2.3 Empirical Live Verification (800 Concurrent Trials — **Demo** Proxy)
Executed on **`Intel(R) Core(TM) i5-10200H CPU @ 2.40GHz`** using two concurrent Node.js `worker_threads` sharing `X = 100` (`SharedArrayBuffer`):

| Synchronization Mode | Source | Correctness Rate (`X = 130`) | Classification |
| --- | --- | --- | --- |
| **Unsynchronized** | **Demo** | **17.75%** | **FAIL (Lost Updates)** |
| **Atomic (`Atomics.add`)** | **Demo** | **100.0%** | **PASS** |
| **Mutex (Spinlock)** | **Demo** | **100.0%** | **PASS** |

### 2.4 Memory Consistency Models Compared
1. **Strict Consistency:** Reads must return the most recent write in absolute global wall-clock time. *Theoretically cleanest, physically impossible in DSM* due to network propagation latency and clock drift.
2. **Sequential Consistency (Lamport):** Every node sees the same total order of operations while respecting each node's local program order. Ensures global agreement, **but still cannot prevent RMW lost updates** without locking, and requires expensive total-order serialization.
3. **Release Consistency (RC):** Distinguishes data operations from synchronization operations (`acquire` / `release`). Writes are buffered locally and propagated in bulk diffs at `release()` boundaries, becoming visible to peers after `acquire()`. *Best practical model for Software DSM.*

### 2.5 Proposed Synchronization & Scalability Tradeoff
- **Mechanism:** Distributed **Home-Node / Token Reader–Writer Lock** paired with **Release Consistency** (or remote `FETCH_AND_ADD` RPC for single-variable counters).
- **Execution Time & Scalability Impact:** Every lock round-trip adds network latency (`1–2 RTTs`). Under heavy write contention, nodes wait in a serial queue, bounding speedup by Amdahl's Law (`S_max = 1 / s`). Mitigation: batch updates inside larger critical sections, privatize accumulators (reductions), or shard hot variables onto distinct 4 KB pages.

---

## Task 3: Shared-Memory Programming Using OpenMP (6 Marks)

### 3.1 Dataset & Expected Checksum
- `N = 10,000,000` 32-bit integers (`38.15 MiB`), initialized deterministically as `A[i] = (i % 100) + 1`.
- Closed-form expected sum: `(10,000,000 / 100) * (100 * 101 / 2) = 100,000 * 5,050 = 505,000,000`.
- Snapshot: `data/latest_results.json` (`2026-12-28T20:55:45.809Z`).
- OpenMP suite sequential baseline (`openmp_sum.exe`, median of 5 runs): **`5.187 ms`** (`250K` baseline: **`0.080 ms`**).

### 3.2 Measured Native OpenMP Results (**Native**, 5-run median, `QueryPerformanceCounter`)

| Mode | Dataset N | Threads | Median (ms) | Speedup | Sum | Status |
| --- | --- | --- | --- | --- | --- | --- |
| Sequential | 10M | 1 | 5.187 | 1.00× | 505,000,000 | MATCH |
| `reduction` | 10M | 1 | 5.913 | 0.88× | 505,000,000 | MATCH |
| `reduction` | 10M | 2 | 3.922 | 1.32× | 505,000,000 | MATCH |
| `reduction` | 10M | 4 | 3.732 | 1.39× | 505,000,000 | MATCH |
| `reduction` | 10M | 8 | **2.548** | **2.04×** | 505,000,000 | MATCH |
| `unsynchronized` | 10M | 2 | 3.822 | — | **252,500,000** | **RACE!** |
| `unsynchronized` | 10M | 4 | 5.175 | — | **252,500,000** | **RACE!** |
| `unsynchronized` | 10M | 8 | 2.274 | — | **126,250,000** | **RACE!** |
| `false_sharing` | 10M | 2 / 4 / 8 | 3.561 / 8.177 / 2.460 | — | 505,000,000 | MATCH |
| `padded_local` | 10M | 2 / 4 / 8 | 3.772 / 13.351 / 2.776 | — | 505,000,000 | MATCH |
| `atomic` | 250K | 1 / 2 / 4 / 8 | 2.280 / 2.439 / 13.033 / 6.982 | 0.035× / 0.033× / 0.006× / 0.011× | 12,625,000 | MATCH |
| `critical` | 250K | 1 / 2 / 4 / 8 | 7.529 / 13.034 / 13.766 / **23.247** | 0.011× / 0.006× / 0.006× / **0.003×** | 12,625,000 | MATCH |

### 3.3 Performance Analysis
- **Modest Speedup & Memory-Bandwidth Ceiling:** On this 4-core / 8-thread laptop CPU (`i5-10200H`), `reduction` reached **`2.04×`** at 8 threads (`2.548 ms` vs `5.187 ms` sequential). Simple integer summation is memory-bandwidth bound and noisy on a shared desktop OS.
- **1-Thread OpenMP Overhead:** `reduction` at 1T (`5.913 ms`) was slightly slower than plain sequential (`5.187 ms`) due to OpenMP runtime dispatch overhead.
- **Data Races:** Omitting synchronization lost **50%–75%** of updates at 2T–8T — faster wall time is meaningless when the sum is wrong.
- **Synchronization Cost:** On 250K updates (`0.080 ms` sequential), `atomic` at 8T took `6.982 ms` and `critical` took **`23.247 ms`**.
- **False Sharing:** On this run, `false_sharing` vs `padded_local` showed no clear penalty (`3.561` vs `3.772 ms` at 2T; `2.460` vs `2.776 ms` at 8T) — GCC register/scheduling behavior and OS jitter dominated at this small per-run duration.

---

## Task 4: Distributed-Memory Programming Using MPI (7 Marks)

### 4.1 Measured Native MPI Results (**Native** MS-MPI, 5-run median, `N = 10,000,000`, `mode=reduce`)

| Procs | Scatter (ms) | Compute (ms) | Reduce (ms) | Comm (ms) | Total (ms) | Comm % | Load Imb. Ratio | Valid |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 28.075 | 7.490 | 0.036 | 29.034 | 36.525 | 79.5% | 1.00× | OK |
| 2 | 21.519 | 4.186 | 0.045 | 22.640 | 26.826 | 84.4% | 1.05× | OK |
| 4 | 23.492 | 2.340 | 7.613 | 23.799 | 26.139 | 91.0% | 1.36× | OK |
| 8 | 29.995 | **1.017** | 12.572 | 30.760 | 31.777 | **96.8%** | 1.39× | OK |

*(All sums verified: `505,000,000`. Sequential reference: `7.617 ms`. `comm_ms = max(0, total_ms - compute_ms)` so `comm_pct` is bounded in `[0, 100]`. Demo latency/imbalance runs are stored separately under `mpiDemo` so Native MPI results are never overwritten.)*

**Manual Binary-Tree `MPI_Send`/`MPI_Recv` (`mode=send_recv`, Native, 5-run median):**
- 1P: `24.620 ms` (`77.1%` comm) · 2P: `24.412 ms` (`85.0%`) · 4P: `23.687 ms` (`92.6%`) · 8P: `26.572 ms` (`96.4%`). All sums verified `505,000,000`.

### 4.2 Why Adding MPI Processes Does Not Always Reduce Execution Time
1. **Communication Dominates Compute:** Scattering 38.15 MiB takes `21.5–30.0 ms` while local summation finishes in only `1.02–7.49 ms` — communication accounts for **79.5%–96.8%** of total runtime.
2. **Slower Than Sequential:** Even though the compute phase shrinks from `7.490` → `1.017 ms`, end-to-end total time (`26.139–36.525 ms`) remains **3.4×–4.8× slower** than the MPI sequential reference (`7.617 ms`).
3. **Oversubscription & Load Imbalance:** On a 4-physical-core / 8-thread CPU, load imbalance rises from `1.00×` (1P) to `1.39×` (8P).

### 4.3 Real MPI One-Sided RMA Shared-Window Experiment (`cpp/src/dsm_rma.c` — **Native**, 1 PC)

Measured on host `Devil` (`np = 4`, `4096-byte` window payload = `512 × int64_t`, `1,000` ops/run, **median of 5 runs**, `Verify Get = MATCH`, `Verify Put->Get = MATCH` with new distinct values written and read back):

| Access Pattern | Mechanism | Median Time (µs / op) | vs Local MPI Op |
| --- | --- | --- | --- |
| Direct local DRAM | `memcpy` (no MPI lock) | `0.0870 µs` | — |
| Local `MPI_Get` | `MPI_Win_lock` + `MPI_Get` + `MPI_Win_unlock` (rank 0 → 0) | `1.4368 µs` | `1.00×` |
| Remote `MPI_Get` | `MPI_Win_lock` + `MPI_Get` + `MPI_Win_unlock` (rank 0 → 1) | `12.5706 µs` | **`8.75×`** |
| Local `MPI_Put` | `MPI_Win_fence` + `MPI_Put` (rank 0 → 0) | `3.5590 µs` | `1.00×` |
| Remote `MPI_Put` | `MPI_Win_fence` + `MPI_Put` (rank 0 → 1) | `12.9323 µs` | **`3.63×`** |

> **Important Limitation:** This program uses MPI-3 one-sided RMA windows (`MPI_Win_allocate`, `MPI_Win_lock`, `MPI_Get`, `MPI_Put`, `MPI_Win_fence`). It is **NOT** a full Distributed Shared Memory system with automatic cache coherence or page-fault trapping. Moreover, **single-PC results use local shared-memory/loopback transport and are NOT real network measurements**. *(Note: MS-MPI 10.1 hung on repeated passive-target `MPI_Win_lock(MPI_LOCK_EXCLUSIVE)` + `MPI_Put` across ranks, so `Put` uses active-target `MPI_Win_fence` epochs.)*

### 4.3 MPI Message Passing vs DSM Shared Access
MPI does **not** implement DSM. Each rank has a strictly private address space and exchanges data explicitly via `MPI_Scatterv` and `MPI_Reduce` (or `MPI_Send`/`MPI_Recv`). This eliminates hidden page faults and false sharing at the cost of manual data partitioning. MPI outperforms OpenMP when **(a)** datasets exceed a single node's RAM, **(b)** clusters span multiple machines, or **(c)** compute-to-communication ratio is high.

---

## Task 5: Critical Analysis and Performance Evaluation (5 Marks)

| # | Computing Scenario | Challenges | OpenMP | MPI | DSM | Recommended Approach & Justification |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Multiple threads access frequently updated shared variables | Data races, false sharing, mutex serialization | **96** | 35 | 22 | **OpenMP** — Intra-node cache coherence (~10–40 ns) & `reduction` beat cross-node latency by >1,000×. |
| 2 | Large dataset divided among independent computing nodes | Partitioning, stragglers, memory capacity | 30 | **97** | 62 | **MPI** — Embarrassingly parallel local compute + tiny `O(log P)` reduction; scales beyond single-node RAM. |
| 3 | Multiple nodes frequently access & modify logically shared data | Write conflicts, page ping-pong, lock queues | 18 | 68 | **79** | **DSM (Release Consistency)** — Best programmability on 4–8 nodes if RDMA is fast; switch to explicit MPI RMA for ultra-hot writes. |
| 4 | High communication latency between nodes | Network RTT stalls CPU on every remote miss | 45 | **92** | 18 | **MPI (Coarse-Grained)** — Explicit batching & async `Isend/Irecv` hide RTT; DSM stalls silently per fault. |
| 5 | System must scale from 4 to 32 computing nodes | Directory bottleneck, `O(N)` invalidations | 10 | **96** | 28 | **Hybrid MPI + OpenMP** — MPI spans 32 nodes with `O(log2 32 = 5)` collectives; OpenMP utilizes cores inside each node. |

---

## Deliverables Index
- **Interactive Full-Stack Dashboard:** `frontend/` + `server/server.mjs` (`http://localhost:3080`)
- **Native C/C++ Source Code:** `cpp/src/sequential_sum.c`, `cpp/src/openmp_sum.c`, `cpp/src/mpi_sum.c`, `cpp/src/dsm_rma.c`, `cpp/src/dsm_prototype.cpp`
- **Setup & Build Scripts:** `setup_windows.ps1`, `cpp/build_windows.ps1`, `cpp/Makefile`
- **Raw Measured Telemetry:** `data/latest_results.json`
- **Technical Report (this document):** `report/TECHNICAL_REPORT.md`
