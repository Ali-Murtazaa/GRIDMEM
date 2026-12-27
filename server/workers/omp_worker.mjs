import { parentPort, workerData } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';

const {
  tid,
  threads,
  dataBuffer,
  resultBuffer,
  lockBuffer,
  startIdx,
  endIdx,
  mode,
  stride,
} = workerData;

const data = new Int32Array(dataBuffer);
const results = new BigInt64Array(resultBuffer);
const lock = new Int32Array(lockBuffer);

function acquireSpinlock() {
  while (Atomics.compareExchange(lock, 0, 0, 1) !== 0) {
    // Busy-wait spinlock mirroring coarse mutex contention
  }
}

function releaseSpinlock() {
  Atomics.store(lock, 0, 0);
}

const t0 = performance.now();

if (mode === 'reduction') {
  let local = 0n;
  for (let i = startIdx; i < endIdx; i++) {
    local += BigInt(data[i]);
  }
  results[tid * 8] = local; // 64-byte padded slot (8 * 8 bytes)
} else if (mode === 'reduction_fast') {
  let local = 0;
  for (let i = startIdx; i < endIdx; i++) {
    local += data[i];
  }
  results[tid * 8] = BigInt(local);
} else if (mode === 'false_sharing') {
  // Adjacent 8-byte slots in the SAME 64-byte CPU cache line (stride = 1)
  const slot = tid * stride;
  results[slot] = 0n;
  for (let i = startIdx; i < endIdx; i++) {
    results[slot] += BigInt(data[i]);
  }
} else if (mode === 'padded_local') {
  // Dedicated 64-byte cache line per thread (stride = 8 BigInt64 = 64 bytes)
  const slot = tid * stride;
  results[slot] = 0n;
  for (let i = startIdx; i < endIdx; i++) {
    results[slot] += BigInt(data[i]);
  }
} else if (mode === 'unsynchronized') {
  // Intentional DATA RACE: non-atomic Read-Modify-Write on shared slot 0
  for (let i = startIdx; i < endIdx; i++) {
    const tmp = results[0];
    results[0] = tmp + BigInt(data[i]);
  }
} else if (mode === 'atomic') {
  // Hardware atomic RMW on shared slot 0 (correct, high cache-line bouncing)
  for (let i = startIdx; i < endIdx; i++) {
    Atomics.add(results, 0, BigInt(data[i]));
  }
} else if (mode === 'critical') {
  // Coarse mutex critical section around each shared update
  for (let i = startIdx; i < endIdx; i++) {
    acquireSpinlock();
    results[0] = results[0] + BigInt(data[i]);
    releaseSpinlock();
  }
}

const t1 = performance.now();
parentPort.postMessage({ tid, elapsedMs: t1 - t0, processed: endIdx - startIdx });
