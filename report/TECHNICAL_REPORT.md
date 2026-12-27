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

> **Scientific Transparency Note:** On the evaluation host (`AMD Ryzen 5 8645HS`, 12 logical cores, 15.27 GB RAM, Windows 11), no native `gcc`/`mpicc` compiler was installed at submission time. Live experimental numbers reported below were measured directly from real OS threads and isolated OS processes using the proxy runtime engines (`SharedArrayBuffer` for shared memory, `child_process` IPC for distributed memory). All native C/C++ OpenMP, MPI, and DSM source files are included under `cpp/src/` with a `Makefile` and `build_windows.ps1` for compilation on any Linux, WSL, or MinGW/MS-MPI lab machine.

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

### 2.3 Empirical Live Verification (800 Real Concurrent Trials)
Executed live on `AMD Ryzen 5 8645HS` using two concurrent OS threads sharing `X = 100` (`SharedArrayBuffer`):

| Synchronization Mode | `X = 80` (Lost A) | `X = 130` (Correct) | `X = 150` (Lost B) | Correctness Rate | Elapsed Time |
| --- | --- | --- | --- | --- | --- |
| **Unsynchronized** | 334 (41.8%) | **25 (3.13%)** | 441 (55.1%) | **3.13% (FAIL)** | 94.59 ms |
| **Atomic (`Atomics.add`)** | 0 (0.0%) | **800 (100.0%)** | 0 (0.0%) | **100.0% (PASS)** | 78.52 ms |
| **Mutex (Spinlock)** | 0 (0.0%) | **800 (100.0%)** | 0 (0.0%) | **100.0% (PASS)** | 84.77 ms |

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
- `N = 10,000,000` 32-bit integers (`40 MB`), initialized deterministically as `A[i] = (i % 100) + 1`.
- Closed-form expected sum: `(10,000,000 / 100) * (100 * 101 / 2) = 100,000 * 5,050 = 505,000,000`.
- Sequential baseline (avg of 3 runs): **`22.949 ms`** (**435.7 M ints/s**), verified sum = `505,000,000`.

### 3.2 Measured Parallel Scaling Results (`N = 10M` Reduction & `N = 250K` Contended Sync)

| Mode | Dataset N | Threads | Compute (ms) | Wall (ms) | Compute Speedup | Sum | Error | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Sequential | 10M | 1 | 22.949 | 22.949 | 1.00× | 505,000,000 | 0 | MATCH |
| `reduction` | 10M | 1 | 18.482 | 168.884 | 1.24× | 505,000,000 | 0 | MATCH |
| `reduction` | 10M | 2 | 11.346 | 100.450 | 2.02× | 505,000,000 | 0 | MATCH |
| `reduction` | 10M | 4 | 7.168 | 109.007 | **3.20×** | 505,000,000 | 0 | MATCH |
| `reduction` | 10M | 8 | **6.274** | 124.251 | **3.66×** | 505,000,000 | 0 | MATCH |
| `unsynchronized` | 250K | 2 | 6.003 | 81.471 | 1.05× | **6,549,646** | **−6,075,354** | **RACE!** |
| `unsynchronized` | 250K | 4 | 5.154 | 83.397 | 1.22× | **6,850,619** | **−5,774,381** | **RACE!** |
| `unsynchronized` | 250K | 8 | 11.486 | 116.414 | 0.55× | **7,179,821** | **−5,445,179** | **RACE!** |
| `atomic` | 250K | 4 | 8.070 | 93.810 | 0.78× | 12,625,000 | 0 | MATCH |
| `critical` | 250K | 8 | **37.601** | 149.305 | **0.17×** | 12,625,000 | 0 | MATCH |
| `false_sharing` | 250K | 2 | 5.860 | 81.331 | 1.08× | 12,625,000 | 0 | MATCH |
| `padded_local` | 250K | 2 | **4.869** | 85.773 | **1.30×** | 12,625,000 | 0 | MATCH |

*(Contended 250K sequential baseline: `6.311 ms`, expected sum = `12,625,000`.)*

### 3.3 Performance Analysis
- **Compute Scaling & Bandwidth Ceiling:** `reduction` scales smoothly from 1T→2T→4T (`3.20×`), then flattens at 8T (`3.66×`). Simple integer summation is **memory-bandwidth bound**, not ALU bound.
- **Thread-Creation Overhead:** Notice `wallMs` includes OS thread spawning (`89–150 ms`). In native OpenMP, keeping a persistent team via `#pragma omp parallel` outside loops eliminates repeated spawn costs.
- **Catastrophic Race Conditions:** Omitting synchronization lost **43%–48%** of all updates — totally invalidating the scientific result!
- **Synchronization Cost:** Fine-grained mutex locking (`critical`) at 8 threads ran **6× slower than sequential** (`37.6 ms` vs `6.3 ms`) due to serialization and lock contention. Hardware `atomic` was faster (`6.7–8.1 ms`) yet still suffered single-cache-line bouncing.
- **False Sharing:** Adjacent 8-byte accumulators on the same 64-byte cache line slowed 2T execution by **~20%** (`5.86 ms` vs `4.87 ms` padded).

---

## Task 4: Distributed-Memory Programming Using MPI (7 Marks)

### 4.1 Measured Distributed-Memory Results (`N = 10,000,000`, `mode=reduce`, `latency=0 ms`)

| Procs | Scatter (ms) | Compute (ms) | Reduce (ms) | Total (ms) | Comm Overhead % | Compute Speedup | Load Imb. Ratio | Valid |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 51.52 | 18.87 | 0.012 | 126.84 | 85.1% | 1.70× | 1.00× | OK |
| 2 | 37.62 | 10.51 | 0.012 | 111.91 | 90.6% | 3.04× | 1.31× | OK |
| 4 | 61.48 | **7.29** | 0.008 | 130.39 | **94.4%** | **4.39×** | 1.10× | OK |
| 8 | 72.63 | 10.64 | 0.009 | 146.63 | 92.7% | 3.01× | **2.62×** | OK |

*(MPI sequential ref: `32.001 ms`. All sums verified: `505,000,000`.)*

With **`2 ms` injected network latency + `15%` straggler load imbalance (`send_recv` binary tree)**:
- At 8 processes, `totalMs` climbs to **`167.74 ms`**, `reduceMs` climbs to **`0.931 ms`** (`log2(8) = 3` tree hops), `commPct` hits **`94.0%`**, and load imbalance rises to **`2.14×`**.

### 4.2 Why Adding MPI Processes Does Not Always Reduce Execution Time
1. **Communication Dominates Compute:** Scattering 40 MB takes `38–73 ms` while local summation finishes in only `7–10 ms` — communication accounts for **85–94%** of total runtime!
2. **Process & Synchronization Overhead:** Spawning isolated OS processes (`16→86 ms`) and waiting at global `MPI_Reduce` barriers amplify any straggler rank.
3. **Amdahl's Law & Load Imbalance:** The slowest rank (`10.64 ms` vs `4.06 ms` fastest at 8P = `2.62×` skew) dictates when reduction can complete.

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
- **Native C/C++ Source Code:** `cpp/src/sequential_sum.c`, `cpp/src/openmp_sum.c`, `cpp/src/mpi_sum.c`, `cpp/src/dsm_prototype.cpp`
- **Build Scripts:** `cpp/Makefile`, `cpp/build_windows.ps1`
- **Raw Measured Telemetry:** `data/latest_results.json`
- **Technical Report (this document):** `report/TECHNICAL_REPORT.md`
