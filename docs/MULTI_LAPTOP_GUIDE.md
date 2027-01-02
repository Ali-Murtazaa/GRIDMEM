# GRIDMEM — Multi-Laptop Verification Guide

This guide explains how to connect **2 to 4 physical computers** (Windows, Linux, or Kali Linux) to run real remote CPU jobs, partitioned workloads, explicit DSM API tests, and multi-host MPI.

## 1. Prerequisites
- All laptops on the same private LAN / Wi-Fi (or connected via VPN such as WireGuard).
- **Node.js >= 20** installed on every laptop (`node -v`).
- Only **Laptop A (Controller)** needs inbound TCP port `3080` allowed on Windows Firewall / `ufw` (Private network). Workers connect **outbound** — no inbound worker ports required.

## 2. Start the Controller (Laptop A)
```powershell
# Optional: set your own admin token (otherwise one is auto-generated and printed on startup)
$env:GRIDMEM_ADMIN_TOKEN = "my-strong-local-admin-token"
node server/server.mjs
```
Find Laptop A's LAN IP (`ipconfig` on Windows, `ip a` on Linux), e.g. `192.168.1.10`.
Open `http://localhost:3080/cluster`, paste the **Admin Token**, click **Save Token**, then click **+ Create Enrollment Token**.

## 3. Optional TLS (Recommended Outside a Trusted Home LAN)
```powershell
# Laptop A (Controller)
$env:GRIDMEM_TLS_CERT = "C:\path\to\cert.pem"
$env:GRIDMEM_TLS_KEY  = "C:\path\to\key.pem"
node server/server.mjs

# Laptop B (Worker)
node worker/worker_agent.mjs --controller https://192.168.1.10:3080 --ca path/to/ca.pem --token <TOKEN> --name Laptop-B
```

## 4. Connect Workers (Laptop B, Laptop C, ...)
Copy the repository (or `worker/worker_agent.mjs` and `server/cluster/` folder) to each worker laptop and run:
```bash
# Windows / Linux / Kali Linux
node worker/worker_agent.mjs --controller http://192.168.1.10:3080 --token <ENROLL_TOKEN> --name Laptop-B
```
Verify each worker appears as **online** on `http://localhost:3080/cluster` with its real CPU, RAM, OS, GPU status, and measured RTT.

## 5. Run Real Distributed Jobs
On `/cluster`:
1. Select `parallel_sum`, mode `distributed`, `N = 10000000`.
2. Click **Analyze & Dispatch Job**.
3. Confirm the job completes with `MATCH` (`505000000`), showing both workers in the **Workers** column and real measured `Exec (ms)` / `Wall (ms)`.
4. Repeat with `matrix_multiply` (`size = 128`) and `heat_stencil` (`auto` chooses single-worker because it is not partitionable).

## 6. Run Multi-Host MPI (Optional)
Copy the exact same compiled binary to the same path on every laptop:
- **Windows (MS-MPI):** start `smpd -d 0` as Administrator on each laptop, then run the exact command shown under **Multi-Host MPI & Hybrid Plan** on `/cluster`.
- **Linux / Kali (OpenMPI):** install `openmpi-bin libopenmpi-dev`, compile with `mpicc -O3 -std=c11 cpp/src/mpi_sum.c -o cpp/bin/mpi_sum`, set up passwordless SSH, and run the generated `mpirun --hostfile hostfile.txt ...` command.

> **Honesty Note:** Do not report single-PC runs as multi-machine network measurements. Only record results after running across separate physical hosts.
