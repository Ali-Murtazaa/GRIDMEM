// server/cluster/resources.mjs
// Real host resource & GPU capability discovery. Never fabricates readings.
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { EVIDENCE_LABELS, WORKLOAD_ALLOWLIST } from './protocol.mjs';

let prevCpuSnapshot = null;

function readCpuTimes() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    for (const key of Object.keys(cpu.times)) {
      total += cpu.times[key];
    }
    idle += cpu.times.idle;
  }
  return { idle, total };
}

export function measureCpuUtilizationPct() {
  const curr = readCpuTimes();
  if (!prevCpuSnapshot) {
    prevCpuSnapshot = curr;
    return null; // Not yet measured (requires two samples)
  }
  const idleDelta = curr.idle - prevCpuSnapshot.idle;
  const totalDelta = curr.total - prevCpuSnapshot.total;
  prevCpuSnapshot = curr;
  if (totalDelta <= 0) return null;
  const used = (1 - idleDelta / totalDelta) * 100;
  return Number(Math.max(0, Math.min(100, used)).toFixed(1));
}

function tryExec(cmd, args, timeout = 2500) {
  try {
    return execFileSync(cmd, args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout,
      shell: false,
      windowsHide: true,
    }).toString().trim();
  } catch {
    return null;
  }
}

export function detectGpuCapabilities() {
  // 1. NVIDIA CUDA via nvidia-smi
  const nvidiaOut = tryExec('nvidia-smi', [
    '--query-gpu=name,memory.total,memory.free,driver_version,utilization.gpu',
    '--format=csv,noheader,nounits',
  ]);
  if (nvidiaOut) {
    const devices = nvidiaOut
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [name, totalMiB, freeMiB, driver, utilPct] = line.split(',').map((s) => s.trim());
        return {
          vendor: 'NVIDIA',
          name: name || 'NVIDIA GPU',
          backend: 'CUDA',
          memoryTotalMB: Number(totalMiB) || null,
          memoryFreeMB: Number(freeMiB) || null,
          driverVersion: driver || null,
          utilizationPct: utilPct !== undefined && utilPct !== '' && !Number.isNaN(Number(utilPct))
            ? Number(utilPct)
            : null,
        };
      });
    if (devices.length > 0) {
      return {
        available: true,
        backend: 'CUDA',
        devices,
        evidence: EVIDENCE_LABELS.MEASURED,
        note: 'Detected via nvidia-smi (GPU kernel execution requires a compatible CUDA workload build).',
      };
    }
  }

  // 2. AMD ROCm via rocm-smi
  const rocmOut = tryExec('rocm-smi', ['--showproductname', '--csv']);
  if (rocmOut && /card/i.test(rocmOut)) {
    return {
      available: true,
      backend: 'ROCm',
      devices: [{ vendor: 'AMD', name: 'AMD ROCm GPU', backend: 'ROCm', raw: rocmOut.slice(0, 200) }],
      evidence: EVIDENCE_LABELS.MEASURED,
      note: 'Detected via rocm-smi (GPU kernel execution requires a compatible ROCm workload build).',
    };
  }

  // 3. macOS Apple Silicon / Metal (report only if actually on darwin)
  if (process.platform === 'darwin') {
    const metalOut = tryExec('system_profiler', ['SPDisplaysDataType'], 4000);
    if (metalOut && /Metal/i.test(metalOut)) {
      const chipMatch = metalOut.match(/Chipset Model:\s*(.+)/);
      return {
        available: true,
        backend: 'Metal',
        devices: [{
          vendor: 'Apple',
          name: chipMatch ? chipMatch[1].trim() : 'Apple GPU',
          backend: 'Metal',
        }],
        evidence: EVIDENCE_LABELS.MEASURED,
        note: 'Detected via system_profiler (Metal backend not yet implemented for GRIDMEM workloads).',
      };
    }
  }

  return {
    available: false,
    backend: null,
    devices: [],
    evidence: EVIDENCE_LABELS.UNAVAILABLE,
    note: 'No supported CUDA/ROCm/Metal GPU CLI detected on this host.',
  };
}

let cachedGpu = null;

export function collectHostResources({ refreshGpu = false } = {}) {
  const cpus = os.cpus();
  const totalMemBytes = os.totalmem();
  const freeMemBytes = os.freemem();
  const usedMemBytes = totalMemBytes - freeMemBytes;
  const cpuUtilPct = measureCpuUtilizationPct();

  if (!cachedGpu || refreshGpu) {
    cachedGpu = detectGpuCapabilities();
  }

  return {
    hostname: os.hostname(),
    platform: os.platform(),
    arch: os.arch(),
    release: os.release(),
    nodeVersion: process.version,
    cpuModel: cpus[0]?.model?.trim() || 'Unknown CPU',
    logicalCores: cpus.length,
    cpuUtilPct,
    cpuUtilEvidence: cpuUtilPct === null ? EVIDENCE_LABELS.UNAVAILABLE : EVIDENCE_LABELS.MEASURED,
    memoryTotalMB: Math.round(totalMemBytes / (1024 * 1024)),
    memoryFreeMB: Math.round(freeMemBytes / (1024 * 1024)),
    memoryUsedMB: Math.round(usedMemBytes / (1024 * 1024)),
    memoryUsedPct: Number(((usedMemBytes / totalMemBytes) * 100).toFixed(1)),
    memoryEvidence: EVIDENCE_LABELS.MEASURED,
    uptimeSec: Math.round(os.uptime()),
    gpu: cachedGpu,
    supportedWorkloads: [...WORKLOAD_ALLOWLIST],
    evidence: EVIDENCE_LABELS.MEASURED,
    sampledAt: new Date().toISOString(),
  };
}
