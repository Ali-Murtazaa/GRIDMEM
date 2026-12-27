import { performance } from 'node:perf_hooks';

function sleepMs(ms) {
  if (ms <= 0) return;
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // Busy-wait for deterministic sub-ms/ms network latency emulation
  }
}

// Each MPI-proxy worker runs in its own isolated OS process with separate memory space.
process.on('message', (msg) => {
  if (msg.type === 'compute') {
    const tRecv = performance.now();
    const { rank, chunk, extraWorkIters, latencyMs } = msg;

    // Optional artificial network arrival latency
    if (latencyMs > 0) {
      sleepMs(latencyMs * 0.5);
    }

    const tComputeStart = performance.now();
    let localSum = 0;
    const len = chunk.length;
    for (let i = 0; i < len; i++) {
      localSum += chunk[i];
    }

    // Optional load-imbalance simulation (straggler rank extra cycles)
    if (extraWorkIters > 0) {
      let sink = 0;
      for (let k = 0; k < extraWorkIters; k++) {
        sink += (k % 100) + 1;
      }
      if (sink === -1) localSum += sink; // prevent dead-code elimination
    }

    const tComputeEnd = performance.now();

    // Return latency emulation
    if (latencyMs > 0) {
      sleepMs(latencyMs * 0.5);
    }

    process.send({
      type: 'result',
      rank,
      localSum,
      count: len,
      computeMs: tComputeEnd - tComputeStart,
      workerTotalMs: performance.now() - tRecv,
    });
  } else if (msg.type === 'shutdown') {
    process.exit(0);
  }
});
