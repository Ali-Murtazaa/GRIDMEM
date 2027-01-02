// server/cluster/mpi_hosts.mjs
// Phase 6: Safe multi-host MPI & hybrid MPI+OpenMP launch plan builder.
// Validates every hostname/IP strictly to prevent command injection. Never invokes a shell.
import { isValidHostnameOrIp } from './protocol.mjs';

export function buildMultiHostMpiPlan({
  workers = [],
  ranksPerWorker = 1,
  ompThreadsPerRank = 2,
  workload = 'mpi_sum',
  n = 10_000_000,
  mpiFlavor = 'msmpi',
} = {}) {
  const safeRanksPerWorker = Math.max(1, Math.min(Number(ranksPerWorker) || 1, 16));
  const safeOmpThreads = Math.max(1, Math.min(Number(ompThreadsPerRank) || 1, 32));
  const safeN = Math.max(1000, Math.min(Number(n) || 10_000_000, 200_000_000));
  const safeBinary = workload === 'dsm_rma' ? 'dsm_rma' : 'mpi_sum';

  const validWorkers = workers.filter((w) => w.status === 'online' && isValidHostnameOrIp(w.host));
  const uniqueHosts = [...new Set(validWorkers.map((w) => w.host))];
  const isMultiHost = uniqueHosts.length >= 2;
  const totalRanks = Math.max(1, uniqueHosts.length) * safeRanksPerWorker;

  let command = '';
  let hostfileContent = '';
  if (mpiFlavor === 'openmpi') {
    hostfileContent = uniqueHosts.map((h) => `${h} slots=${safeRanksPerWorker}`).join('\n');
    command = `OMP_NUM_THREADS=${safeOmpThreads} mpirun --hostfile hostfile.txt -np ${totalRanks} ./cpp/bin/${safeBinary} -n ${safeN} --json`;
  } else {
    const hostArgs = uniqueHosts.length > 0
      ? uniqueHosts.map((h) => `${h} ${safeRanksPerWorker}`).join(' ')
      : `localhost ${safeRanksPerWorker}`;
    command = `set OMP_NUM_THREADS=${safeOmpThreads} && mpiexec -hosts ${Math.max(1, uniqueHosts.length)} ${hostArgs} C:\\GRIDMEM\\cpp\\bin\\${safeBinary}.exe -n ${safeN} --json`;
    hostfileContent = uniqueHosts.join('\n');
  }

  return {
    mpiFlavor,
    physicalWorkers: uniqueHosts.length,
    isMultiHost,
    ranksPerWorker: safeRanksPerWorker,
    ompThreadsPerRank: safeOmpThreads,
    totalRanks,
    hosts: uniqueHosts,
    hostfileContent,
    command,
    verificationStatus: isMultiHost ? 'READY_FOR_MULTI_HOST_VERIFICATION' : 'SINGLE_MACHINE_ONLY',
    note: isMultiHost
      ? 'Copy the compiled binary to the same path on all listed hosts, start smpd (Windows) or configure passwordless SSH (Linux), then run the command.'
      : 'Fewer than 2 distinct worker hosts are currently online. Single-machine MPI runs are NOT multi-machine network measurements.',
  };
}
