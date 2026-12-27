import { parentPort, workerData } from 'node:worker_threads';

const { role, sharedBuffer, syncBuffer, trials, mode } = workerData;
const shared = new Int32Array(sharedBuffer);
// sync layout: [0]=startFlag, [1]=lock, [2]=barrierCount, [3]=epoch
const sync = new Int32Array(syncBuffer);

function acquireLock() {
  while (Atomics.compareExchange(sync, 1, 0, 1) !== 0) {
    // spin
  }
}

function releaseLock() {
  Atomics.store(sync, 1, 0);
}

const results = [];

for (let t = 0; t < trials; t++) {
  // Simple two-thread barrier so Node A & Node B genuinely collide on X
  const expectedEpoch = t * 2;
  Atomics.add(sync, 2, 1);
  if (role === 'A') {
    while (Atomics.load(sync, 2) < expectedEpoch + 2) {
      // wait for B
    }
    shared[0] = 100; // reset X = 100
    Atomics.store(sync, 0, t + 1); // release B
  } else {
    while (Atomics.load(sync, 0) < t + 1) {
      // wait for A reset
    }
  }

  // Tiny variable jitter to expose realistic scheduling interleavings
  const jitter = (role === 'A' ? (t % 3) : ((t + 1) % 3)) * 12;
  for (let j = 0; j < jitter; j++) {
    // tiny delay loop
  }

  if (mode === 'unsynchronized') {
    // Unsynchronized read -> compute -> write (classic lost-update race!)
    const local = shared[0];
    // Brief compute gap mirroring network/ALU delay between Read and Write
    let spin = 0;
    for (let s = 0; s < 35; s++) spin += s;
    if (spin < 0) continue;
    shared[0] = role === 'A' ? local + 50 : local - 20;
  } else if (mode === 'atomic') {
    Atomics.add(shared, 0, role === 'A' ? 50 : -20);
  } else if (mode === 'mutex') {
    acquireLock();
    const local = shared[0];
    shared[0] = role === 'A' ? local + 50 : local - 20;
    releaseLock();
  }

  // Wait for both threads to finish the write before sampling final X
  Atomics.add(sync, 3, 1);
  while (Atomics.load(sync, 3) < (t + 1) * 2) {
    // barrier
  }

  if (role === 'A') {
    results.push(shared[0]);
  }
}

parentPort.postMessage({ role, results });
