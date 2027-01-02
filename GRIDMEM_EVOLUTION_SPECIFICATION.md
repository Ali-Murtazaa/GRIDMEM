# GRIDMEM — Intelligent Heterogeneous Cluster Evolution Specification

**Document type:** Product, architecture, and implementation specification  
**Project:** GRIDMEM  
**Starting point:** The existing GRIDMEM repository and ZIP archive reviewed with the user  
**Purpose:** Evolve GRIDMEM from its current DSM/OpenMP/MPI research and benchmarking application into a practical, cross-platform, heterogeneous multi-computer cluster while preserving its existing research capabilities and frontend identity.  
**Status:** Proposed target architecture. A feature is not considered implemented until it is present in the code and verified with evidence.

---

## 1. Project direction

GRIDMEM should evolve incrementally. This is **not** a request to discard the current project and build a new application from scratch.

The target is a system in which multiple physical computers can connect and cooperate. For example:

- Laptop A is the controller and may also work as a worker.
- Laptop B joins as a worker.
- Laptop C joins as another worker.
- The computers may have different CPUs, RAM capacities, GPUs, operating systems, and network connections.
- A user submits a supported workload to GRIDMEM.
- GRIDMEM examines the workload and the currently available cluster resources.
- The scheduler chooses whether the workload should run on one computer, be split across several computers, or run alongside other independent jobs.
- Workers execute real work on their own hardware and report real results and measurements.

The application must support both homogeneous clusters (similar machines) and heterogeneous clusters (different machines).

### 1.1 Main product goal

Build an intelligent, heterogeneous distributed computing platform that can:

1. Discover and register participating computers.
2. Monitor their available resources and health.
3. Execute approved workloads on real remote workers.
4. Split supported large workloads across multiple workers.
5. Run multiple independent workloads concurrently.
6. use CPU resources on compatible workers.
7. use GPU resources when the hardware, driver, and supported backend allow it.
8. provide an explicit Distributed Shared Memory (DSM) programming and memory abstraction.
9. preserve and extend the existing OpenMP and MPI research benchmarks.
10. compare execution strategies using measured results.
11. retain the current GRIDMEM frontend design and visual identity.

This is initially a private, user-controlled cluster—not a public cloud service and not a claim that computers' physical memory or GPUs become one shared hardware device.

---

## 2. Non-negotiable preservation rules

### 2.1 Preserve the existing frontend

**The current frontend must remain visually the same.**

Do not redesign, replace, re-theme, or rebuild the frontend just to accommodate the new architecture.

Preserve, unless the user explicitly approves a change:

- Existing theme and colour palette.
- Existing typography and font choices.
- Existing page backgrounds, cards, panels, borders, shadows, and spacing.
- Existing navigation, sidebar, header, tabs, and page structure.
- Existing dashboard layout and chart styling.
- Existing responsive behaviour.
- Existing icons, labels, and visual language.
- Existing interaction patterns and general user experience.

New features should be added inside the existing design system. Reuse existing components, CSS variables, styles, layout patterns, and JavaScript conventions. New pages, panels, charts, dialogs, and controls must look like they already belong to GRIDMEM.

Do not introduce a new frontend framework or UI library unless the existing project is proven unable to support a required feature and the user approves the change.

Before frontend work, inspect and document the existing frontend structure, theme variables, shared components, and page layouts. Treat the current UI as the visual reference.

**Acceptance condition:** A user familiar with the current GRIDMEM interface should recognize the evolved application as the same product. New capabilities may add information and controls, but must not cause an unrelated visual redesign.

### 2.2 Preserve existing research work

The following existing areas must be retained and improved rather than removed:

- Native OpenMP benchmarks.
- Native MPI benchmarks.
- MPI-3 RMA experiment.
- Existing DSM/MSI educational simulator.
- Memory consistency and race-condition demonstrations.
- Existing benchmark runner and result handling.
- Existing decision/suitability analysis.
- Existing reports and code-viewing functionality.
- Existing dashboard routes and API behaviour, except where a carefully tested extension is necessary.

Do not replace a real native benchmark with a browser simulation and then describe it as equivalent. Do not remove a benchmark because the new cluster architecture is easier to implement without it.

### 2.3 Protect the existing repository

Before editing:

- Inspect the current branch and `git status`.
- Confirm the current checkout matches the reviewed baseline or identify differences.
- Read the README, build instructions, source code, server, frontend, reports, and tests.
- Make a backup or use a dedicated feature branch.
- Do not delete files or make broad structural changes without a demonstrated reason.
- Do not commit or push unless the user explicitly requests it.

---

## 3. What the current GRIDMEM baseline already provides

The reviewed repository is a useful foundation. The current implementation includes:

| Existing area | Current role | Important limitation |
|---|---|---|
| Native OpenMP C benchmark | Real shared-memory parallel benchmark | OpenMP threads operate within one computer; OpenMP alone does not connect laptops |
| Native MPI summation benchmark | Real MPI message-passing benchmark | Existing runner primarily launches ranks locally; multi-host configuration and verification are needed |
| MPI-3 RMA experiment | Real MPI one-sided memory operations | Not a complete automatic DSM system |
| C++ DSM/MSI prototype | Educational directory/coherence model | Current model is local simulation, not actual network-connected DSM |
| Node.js benchmark runner | Runs local browser/Node and native benchmark paths | No general remote worker execution layer |
| Node.js server/API | Serves dashboard and local benchmark endpoints | No complete secure cluster registry, job queue, or remote worker protocol |
| DSM and consistency views | Demonstrate memory concepts and race behaviour | Not a real multi-machine memory-coherence runtime |
| Analysis/decision view | Compares workload suitability using scenarios and models | Not yet a live scheduler using real workers and measured cluster state |
| Dashboard and reports | Existing project UI and research presentation | Must be extended without changing the frontend's visual identity |

The current repository contains both real local native experiments and simulated or analytical models. Keep that distinction visible in code, reports, charts, and user-facing labels.

### 3.1 Required evidence labels

Every result and metric must be identified accurately as one of:

- **Measured:** collected from an actual execution on identified hardware.
- **Simulated:** generated by a simulation model.
- **Estimated:** calculated from a model or prediction.
- **Configured:** a value supplied by the user or administrator.
- **Unavailable:** not collected or not supported.

Never present an estimated or simulated result as a real measurement.

---

## 4. Target system architecture

The proposed architecture has a controller, a set of worker agents, a scheduler, workload executors, and a DSM service.

```text
                     GRIDMEM EXISTING FRONTEND
                 (same theme, layout and visual identity)
                                  |
                                  v
                       GRIDMEM CONTROLLER
             +---------------------------------------+
             | Existing dashboard and API            |
             | Cluster registry and authentication  |
             | Resource and health monitoring        |
             | Workload submission and job tracking  |
             | Workload analyzer and scheduler       |
             | Results, metrics and report service   |
             +---------------------------------------+
                      |        |        |
                 Secure worker communication
                      |        |        |
             +--------+        |        +--------+
             v                 v                 v
        WORKER A          WORKER B          WORKER C
       Laptop A          Laptop B          Laptop C
     +-----------+     +-----------+     +-----------+
     | Agent     |     | Agent     |     | Agent     |
     | CPU       |     | CPU       |     | CPU       |
     | RAM       |     | RAM       |     | RAM       |
     | GPU*      |     | GPU*      |     | GPU*      |
     | Executor  |     | Executor  |     | Executor  |
     +-----------+     +-----------+     +-----------+
             \                 |                 /
              \                |                /
               +------ Supported Workloads -----+
                              |
                              v
                    RESULTS AND MEASUREMENTS
```

`GPU*` means GPU execution is available only when the worker has compatible hardware, drivers, runtime libraries, and a supported workload backend.

### 4.1 Controller

The controller is responsible for:

- Accepting worker registrations.
- Authenticating workers.
- Maintaining a live cluster registry.
- Receiving resource and health reports.
- Accepting workload submissions.
- Validating workload requirements.
- Selecting an execution strategy.
- Allocating and dispatching work.
- Tracking job states and results.
- Collecting performance measurements.
- Exposing cluster information through the existing GRIDMEM API and frontend.

The controller may also be a worker, so its own CPU and other resources can be used when allowed.

### 4.2 Worker agent

A native worker agent runs on each participating computer.

It should:

- Register with the controller using a secure identity.
- Send periodic heartbeats.
- Report operating system, CPU, logical cores, RAM capacity and availability, GPU information when detectable, and agent version.
- Report current load and resource availability.
- Receive only authorized jobs.
- Validate job requests against local policy and supported executors.
- Execute approved workloads.
- Enforce resource and execution limits where supported.
- Return results, logs, status, and measured metrics.
- Handle cancellation and graceful shutdown.
- Reconnect safely after temporary network loss.

The first worker implementation should support Windows and Linux. Design platform-specific modules so macOS support can be added without rewriting the controller or workload protocol. Kali Linux should work through the Linux worker path where its dependencies and environment are compatible.

Native installation is the target. Docker must not be a mandatory requirement for the worker agent.

### 4.3 Cross-platform support

Target operating systems:

- Windows.
- Linux distributions.
- Kali Linux, using the Linux implementation.
- macOS.

Do not claim support for an operating system until its worker agent has been built and tested there. Keep OS-specific monitoring, process control, and GPU discovery behind platform interfaces.

---

## 5. Resource model: what can actually be shared

This distinction is central to the project's technical correctness.

### 5.1 CPU

CPU work can be executed remotely in a real way.

For example, the controller can assign one partition of a supported workload to Laptop B. Laptop B's worker agent starts the workload on Laptop B's CPU, computes the assigned portion, and returns the result.

The controller can also run separate independent jobs on different workers at the same time.

### 5.2 RAM

Physical RAM is **not merged into one giant hardware memory pool**.

If three laptops each have their own RAM, each machine continues to own and manage its own physical memory. GRIDMEM can provide a logical shared-memory abstraction through DSM, where data/pages/objects can be transferred and coordinated over the network.

The DSM layer must explicitly manage:

- Object or page ownership.
- Directory metadata.
- Reads and writes.
- Data transfer.
- Versioning or coherence state.
- Synchronization.
- Concurrent access.
- Failure and timeout handling.

The first practical implementation should use an explicit DSM object/page API. Do not claim transparent shared virtual memory or automatic page-fault handling across every OS unless that mechanism has actually been implemented and verified.

### 5.3 GPU

Remote GPU execution is possible for compatible workloads, but GPUs are not physically combined into one GPU.

A worker may execute a GPU-enabled partition on its own GPU and return the result. GPU support depends on the worker's hardware, drivers, libraries, and the selected backend.

Potential backends include:

- NVIDIA CUDA.
- AMD ROCm.
- Apple Metal.
- Microsoft DirectML.

These are not interchangeable and are not all supported on every operating system or GPU. Implement capability detection and a plugin/backend interface. Provide CPU fallback only when the workload permits it.

A worker with no compatible GPU must not be reported as a GPU worker.

### 5.4 Network

Network communication is a real resource and has overhead.

Measure separately:

- LAN/Wi-Fi communication.
- Ethernet communication where available.
- Remote/WAN communication where tested.
- Latency.
- Throughput.
- Transfer size and time.
- Failed/retried transfers.

A workload should not be distributed when network communication is expected to cost more than the parallel execution benefit.

---

## 6. Workload execution modes

GRIDMEM must support more than one execution pattern.

### Mode A — Single-worker execution

The full job runs on one suitable computer.

Use this when:

- The workload is too small to benefit from distribution.
- Network overhead would exceed the expected benefit.
- The task cannot be partitioned safely.
- Only one compatible worker is available.
- The selected GPU or other capability exists on one worker only.

### Mode B — Distributed execution

One large workload is partitioned into smaller pieces and distributed across multiple workers.

Example:

```text
One large supported workload
             |
             v
       GRIDMEM scheduler
        /      |      \
       v       v       v
   Worker A Worker B Worker C
   Part 1   Part 2   Part 3
       \       |       /
        \      |      /
         v     v     v
       Combine partial results
                 |
                 v
          Final job result
```

This requires a workload-specific partitioner and result-combination method. Do not assume arbitrary programs can be split automatically.

### Mode C — Independent concurrent jobs

Multiple separate jobs run at the same time on different workers or on available capacity across the cluster.

Example:

```text
Job 1 --------------------> Worker A
Job 2 --------------------> Worker B
Job 3 --------------------> Worker C
```

### Mode D — Hybrid execution

A supported workload may use MPI between computers and OpenMP threads within each computer.

For example:

- MPI connects the laptop-level processes.
- Each laptop uses OpenMP to parallelize work across its own CPU cores.

This is a hybrid MPI + OpenMP cluster execution model. Do not describe OpenMP alone as a multi-laptop networking technology.

### Mode selection

The scheduler should be able to choose between these modes based on the workload and current cluster state. It may also choose a mixed strategy for a batch of jobs.

---

## 7. Workload analyzer and intelligent scheduler

The scheduler is one of the most important target features.

It must not blindly distribute every task.

### 7.1 Workload description

Initially, workloads should use a supported plugin/interface and provide metadata such as:

- Workload type.
- Input size.
- Whether it can be partitioned.
- Partitioning method.
- Result aggregation method.
- Dependencies.
- CPU requirements.
- RAM requirements.
- GPU requirements and supported backends.
- Expected runtime, if known.
- Data-transfer requirements.
- Whether distributed execution is supported.
- Whether independent concurrent execution is possible.
- Retry and cancellation rules.

Do not promise perfect automatic analysis of arbitrary user code. Start with known workload types and a transparent interface.

### 7.2 Cluster state

The scheduler should consider:

- Worker availability and heartbeat.
- CPU model, cores, current load, and available capacity.
- RAM capacity and available memory.
- GPU type, memory, driver/runtime, and workload compatibility.
- Operating system and installed executors.
- Network latency and throughput between controller and workers.
- Current jobs and reservations.
- Data location and transfer volume.
- Worker reliability and recent failure history.
- Historical measured runtime for comparable workloads.

### 7.3 Scheduling approach

Start with a transparent, explainable cost model. For each feasible execution plan, estimate:

- Compute time.
- Communication and data-transfer time.
- Queue/wait time.
- Resource availability.
- Compatibility.
- Startup overhead.
- Aggregation cost.
- Risk of worker unavailability.

Choose the plan with the best predicted outcome for the user's objective, while respecting hard resource and compatibility limits.

The scheduler should explain its decision, for example:

> Selected distributed CPU execution on Workers A and C because the workload supports partitioning, both workers have available CPU capacity, and measured network overhead is below the estimated single-worker execution time.

If distribution is not beneficial, it should say so and choose a single worker.

### 7.4 Machine learning

Machine learning is **not a first-phase requirement**.

Begin with rule-based feasibility checks and measured historical performance, such as a median or exponential moving average runtime estimate. Consider ML only if enough trustworthy execution history exists and a model demonstrably improves decisions. Never invent training data or claim an ML model is intelligent without evaluation.

---

## 8. Real Distributed Shared Memory (DSM)

The existing DSM/MSI visual model should remain available as an educational simulator. A separate real DSM runtime can be added incrementally.

### 8.1 First real DSM milestone

Implement an explicit distributed object/page API across connected workers.

The initial design should include:

- A DSM service/runtime.
- Object or page identifiers.
- A directory service tracking ownership and versions.
- Explicit read and write operations.
- Data transfer between workers.
- Basic coherence policy.
- Locks or another clearly defined synchronization mechanism.
- Timeouts and worker-failure handling.
- Tests that run across at least two physical computers.

Choose a simple, documented coherence model first. Do not claim MSI/MESI correctness until the actual runtime implements and tests the corresponding state transitions.

### 8.2 Keep simulation separate

The current C++ DSM/MSI prototype remains useful for teaching, visualizing and comparing coherence behaviour. Label it as a simulator.

The real DSM runtime must have separate code paths and real network tests. Never combine simulated latency with real execution timings in the same result without clear labels.

### 8.3 Performance expectations

Network DSM can be much slower than local memory. WAN-based page-level sharing may be impractical for many workloads. The system should measure this and explain when remote object/page access is unsuitable.

---

## 9. MPI and OpenMP integration

Preserve the current native benchmarks and extend them carefully.

### 9.1 OpenMP

- Keep existing sequential and OpenMP benchmark variants.
- Keep race, atomic, critical, reduction, false-sharing and padding experiments.
- Measure thread scaling on an individual worker.
- Use OpenMP within each computer for local CPU parallelism.
- Do not claim that the existing OpenMP benchmark connects multiple laptops.

### 9.2 MPI

- Keep the existing MPI sum benchmark and RMA experiment.
- Add multi-host configuration, such as a hostfile or explicit worker allocation, where supported by the installed MPI implementation.
- Allow the controller to prepare a permitted MPI job across registered workers.
- Capture rank count, host allocation, timing, exit status and output.
- Test on at least two physical machines before reporting multi-host performance.

MPI launchers, network configuration, authentication and platform compatibility vary. Support only tested combinations.

### 9.3 Hybrid MPI + OpenMP

After basic remote worker execution and multi-host MPI are stable, add a hybrid benchmark where each machine launches MPI ranks and each rank uses local OpenMP threads.

Report:

- Number of physical workers.
- MPI ranks per worker.
- OpenMP threads per rank.
- CPU model and core count.
- Network type.
- Input size.
- Runtime and speedup.
- Correctness verification.

---

## 10. Security and safe execution

A cluster worker executes code or workloads on another computer. Security cannot be an afterthought.

Minimum requirements:

- Unique worker identity.
- Secure worker registration and revocation.
- Authenticated controller-worker communication.
- TLS for network connections.
- Authorization for job submission, cancellation and worker administration.
- Outbound worker connections where practical; do not require exposing arbitrary worker ports to the public internet.
- No unauthenticated remote command endpoint.
- No arbitrary shell execution from untrusted job payloads.
- Workload allow-list or explicit trusted workload packages.
- Input validation and size limits.
- Execution timeouts and cancellation.
- Resource limits where the operating system supports them.
- Safe storage of tokens and keys.
- No secrets in source control or logs.
- Audit events for worker registration and job execution.

For internet connections, design for NAT and firewall constraints. A relay or VPN such as WireGuard may be an optional deployment method. Do not claim remote internet connectivity works until tested across separate networks.

---

## 11. Frontend evolution — same design, more capability

The frontend is not being redesigned.

Add new functionality using the existing GRIDMEM theme and layout. Suggested additions, placed within the current visual structure:

### 11.1 Cluster monitoring

Show:

- Registered workers.
- Online/offline/connecting state.
- Operating system.
- CPU usage and available cores.
- RAM usage and available memory.
- GPU availability and detected backend.
- Current jobs.
- Last heartbeat.
- Network status where measured.

### 11.2 Job submission and monitoring

Show:

- Workload name/type.
- Input and requirements.
- Selected execution mode.
- Selected workers.
- Queue/running/completed/failed/cancelled state.
- Progress when the workload can report it.
- Actual output and logs.
- Measured runtime and resource metrics.

### 11.3 Scheduler explanation

Show why the scheduler selected a worker or execution mode. Distinguish measured inputs from estimates.

### 11.4 Existing views

Keep the existing DSM, consistency, OpenMP, MPI, analysis, dashboard, code and report views. Extend them where appropriate to show real cluster experiments alongside the existing local and simulated results, with clear labels.

Do not make a separate new-looking application or replace the current navigation. The user should experience GRIDMEM as one coherent application.

---

## 12. Data and measurement requirements

Every real job should record, where available:

- Job ID and workload version.
- Submission and start/end timestamps.
- Execution mode.
- Worker IDs and machine information.
- Input size.
- CPU usage and time.
- RAM usage/peak.
- GPU utilization and memory, if supported.
- Network bytes and transfer duration.
- Queue time.
- Execution time.
- Aggregation time.
- Exit status.
- Correctness/result validation.
- Retries, failures and cancellation reason.

Use consistent units and timestamps.

Do not compare results from different hardware as if the hardware were identical. Include machine specifications and network conditions in benchmark reports.

For simulated or analytical experiments, preserve their existing labels and metadata.

---

## 13. Workload suite

Build a small, meaningful set of supported workloads rather than claiming arbitrary code can be distributed.

Suggested progression:

1. **Parallel summation:** extend the existing workload and verify correctness across workers.
2. **Matrix multiplication:** provide a partitionable workload with a well-defined result-combination method.
3. **Heat diffusion/stencil:** add a workload with explicit data-exchange requirements and boundary handling.
4. **Independent batch jobs:** run multiple independent workloads concurrently.
5. **GPU-enabled workload:** add only after a compatible worker and backend are available.

Use controlled synthetic inputs where appropriate, but label them as synthetic. Add real-world/open datasets only when licensing, size and reproducibility are addressed.

Every workload must have correctness tests, not just timing output.

---

## 14. Phased implementation roadmap

The work should be implemented in reviewable phases. Keep the application runnable after each phase.

### Phase 0 — Repository audit and preservation baseline

- Verify the current repository and branch.
- Record `git status`.
- Inspect all existing frontend files and capture the current visual baseline.
- Identify current APIs, benchmark execution paths, native build instructions and tests.
- Run existing syntax checks and tests that are supported in the environment.
- Record which features are real, simulated, estimated or unavailable.
- Create a safe branch or backup before implementation.

**Acceptance criteria:**
- Baseline report exists.
- No existing files are changed during the audit.
- Existing frontend theme and layout are documented as preservation requirements.
- Existing tests and commands are recorded honestly.

### Phase 1 — Real worker connection

- Define controller-worker protocol.
- Implement a native worker agent for the first supported operating systems.
- Add secure worker registration and identity.
- Add heartbeat and online/offline status.
- Add resource discovery for CPU, RAM, OS and basic GPU information.
- Add a cluster registry to the controller.
- Add cluster monitoring inside the existing frontend without redesigning it.

**Acceptance criteria:**
- At least two separate physical computers can register.
- The controller can distinguish the workers.
- Live heartbeat and real resource readings are visible.
- Worker disconnection is detected.
- No simulated worker is presented as a real worker.

### Phase 2 — Real remote CPU job execution

- Define a safe workload package/interface.
- Implement job submission and queueing.
- Dispatch an approved workload to a selected worker.
- Execute it on that worker's CPU.
- Return actual output, exit status, logs and runtime.
- Add cancellation and timeout behaviour.
- Add integration tests across two physical machines.

**Acceptance criteria:**
- A job submitted from the controller executes on another physical computer.
- The returned result is verified for correctness.
- The worker and execution host are recorded.
- Runtime is measured, not fabricated.
- Unsafe arbitrary remote shell execution is not introduced.

### Phase 3 — Multiple jobs and distributed workloads

- Implement independent concurrent job scheduling.
- Add workload partitioning and aggregation interfaces.
- Extend parallel summation as the first multi-worker partitioned workload.
- Add failure handling and partial-result validation.
- Compare single-worker and distributed execution.

**Acceptance criteria:**
- Multiple independent jobs can run on different workers.
- One supported large workload can be split across at least two physical workers.
- The final combined result matches the reference result.
- Network and aggregation overhead are measured.

### Phase 4 — Workload analyzer and scheduler

- Define workload metadata and capability requirements.
- Read live worker state.
- Add feasibility checks.
- Add a transparent cost model for single-worker, distributed and independent-job execution.
- Account for communication, startup, queue and aggregation overhead.
- Explain scheduler decisions in the existing frontend.
- Store measured execution history for future estimates.

**Acceptance criteria:**
- Scheduler chooses only feasible workers and execution modes.
- It can choose single-worker execution when distribution is not worthwhile.
- It can choose distributed execution for supported workloads when beneficial.
- It can schedule independent jobs concurrently.
- Each decision includes an explanation and separates measurements from estimates.

### Phase 5 — Real DSM runtime

- Keep the existing DSM simulator unchanged as a simulator.
- Design and implement explicit DSM objects/pages.
- Implement directory and ownership metadata.
- Implement reads, writes, transfers and synchronization.
- Add multi-worker correctness tests.
- Measure network and access overhead.

**Acceptance criteria:**
- At least two physical workers can exchange and access DSM-managed data through the defined API.
- Concurrent access tests validate the documented coherence/synchronization rules.
- The runtime is not described as transparent shared physical RAM.
- Simulated and real DSM results remain separate.

### Phase 6 — Multi-host MPI and hybrid MPI + OpenMP

- Extend MPI launch configuration for multiple registered hosts.
- Add safe worker allocation and launch handling.
- Verify multi-host MPI on physical computers.
- Add a hybrid MPI + OpenMP benchmark.
- Preserve all existing local OpenMP/MPI experiments.

**Acceptance criteria:**
- A multi-host MPI workload runs successfully on at least two physical computers.
- Correctness and host/rank allocation are verified.
- Hybrid configuration is reported accurately.
- Single-machine results are not described as multi-machine network results.

### Phase 7 — GPU execution and broader platform support

- Add worker GPU capability detection.
- Implement one GPU backend for hardware actually available for testing.
- Add workload compatibility checks and CPU fallback where valid.
- Add macOS support and broaden Windows/Linux testing.
- Add remote internet worker connectivity and test it across separate networks.
- Add more workload types and reliability improvements.

**Acceptance criteria:**
- GPU execution is demonstrated on a real compatible GPU.
- Backend, device, driver and workload are recorded.
- Unsupported workers are not shown as GPU-capable.
- Additional operating systems and WAN connectivity are claimed only after real tests.

---

## 15. Testing strategy

Use several levels of testing:

1. Unit tests for scheduler decisions, workload metadata, resource parsing and DSM state transitions.
2. Integration tests for controller APIs and worker protocol.
3. Multi-process tests for local execution and concurrency.
4. Multi-machine tests for worker registration, remote execution, MPI and DSM.
5. Failure tests for lost heartbeat, worker shutdown, timeouts and retries.
6. Correctness tests for every distributed workload.
7. Frontend regression checks to ensure the existing theme, layout and interactions remain intact.
8. Performance tests with repeated runs and recorded hardware/network conditions.

Do not weaken or delete existing tests to make new tests pass. Record missing hardware, drivers, operating systems or network conditions as unverified rather than pretending a test passed.

---

## 16. Required engineering practices

- Keep controller, worker, scheduler, workload, DSM and benchmark responsibilities separated.
- Prefer small interfaces and explicit contracts.
- Reuse existing code when safe.
- Avoid duplicate dashboard/server systems.
- Avoid unnecessary dependencies.
- Keep platform-specific code isolated.
- Keep secrets and local machine details out of Git.
- Provide installation and run instructions for every supported OS.
- Version the worker protocol and workload interface.
- Log enough information to diagnose jobs without leaking secrets.
- Make errors visible and actionable.
- Document limitations and unsupported combinations.

---

## 17. Required implementation report after each phase

After each phase, provide:

1. **Phase completed:** exact phase and scope.
2. **Files created:** full list.
3. **Files modified:** full list.
4. **Files preserved:** confirm that existing frontend and benchmark files were not unnecessarily replaced.
5. **Architecture:** explain the actual flow between controller, workers, scheduler and executors.
6. **Frontend:** confirm whether existing theme/layout were preserved; list any UI changes.
7. **Real vs simulated:** identify every path accurately.
8. **Security:** explain implemented authentication, authorization and execution restrictions.
9. **Tests:** exact commands, test counts and results.
10. **Physical verification:** machines, OSes, worker IDs and actual tests performed.
11. **Measurements:** report only values actually measured, with hardware and network context.
12. **Unverified items:** state what could not be tested.
13. **Known limitations:** be specific.
14. **Run instructions:** exact commands for controller and workers.
15. **Git status:** branch, changed files and uncommitted changes. Do not commit or push without permission.
16. **Next phase:** list the next acceptance criteria.

Never claim a feature is complete merely because code was generated. A feature is complete only when its acceptance criteria have passed.

---

## 18. Final product definition

The intended outcome is:

> **GRIDMEM is a research-driven, intelligent heterogeneous distributed computing platform that connects physical computers, monitors their real resources, and schedules supported workloads for single-worker, distributed, or concurrent execution. It provides an explicit distributed-memory abstraction, integrates native OpenMP and MPI experiments, and evaluates performance using measured results while retaining clearly labelled educational simulations.**

The product must remain honest about the boundaries between:

- Local execution and remote execution.
- Single-machine MPI and multi-host MPI.
- OpenMP shared-memory parallelism and cluster communication.
- A DSM simulator and a real DSM runtime.
- Logical distributed memory and physical RAM.
- GPU task offloading and physical GPU pooling.
- Measured results and analytical predictions.

Most importantly, the evolved product must still look and feel like the existing GRIDMEM application. **Preserve the frontend's current theme and design; extend it rather than replacing it.**
