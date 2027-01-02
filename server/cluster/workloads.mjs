// server/cluster/workloads.mjs
// Allow-listed, deterministic, verified workload executors + partitioners/aggregators.
// Zero arbitrary shell execution.
import { performance } from 'node:perf_hooks';

export function expectedParallelSum(n) {
  const fullBlocks = Math.floor(n / 100);
  const rem = n % 100;
  return (BigInt(fullBlocks) * 5050n + BigInt((rem * (rem + 1)) / 2)).toString();
}

export function partitionParallelSum(n, parts) {
  const count = Math.max(1, Math.min(parts, n));
  const base = Math.floor(n / count);
  const rem = n % count;
  const slices = [];
  let offset = 0;
  for (let i = 0; i < count; i++) {
    const len = base + (i < rem ? 1 : 0);
    slices.push({
      partitionIndex: i,
      totalPartitions: count,
      startIdx: offset,
      endIdx: offset + len,
      elementCount: len,
    });
    offset += len;
  }
  return slices;
}

export function executeParallelSumRange(startIdx, endIdx) {
  const t0 = performance.now();
  let sum = 0n;
  // Accumulate in Number chunks safely (< 2^52) then fold into BigInt for speed & exactness
  let chunk = 0;
  let counter = 0;
  for (let i = startIdx; i < endIdx; i++) {
    chunk += (i % 100) + 1;
    counter++;
    if (counter === 10_000_000) {
      sum += BigInt(chunk);
      chunk = 0;
      counter = 0;
    }
  }
  sum += BigInt(chunk);
  const execMs = performance.now() - t0;
  return {
    partialSum: sum.toString(),
    elementCount: endIdx - startIdx,
    execMs: Number(execMs.toFixed(3)),
  };
}

export function aggregateParallelSum(partials, n) {
  const t0 = performance.now();
  let total = 0n;
  let totalElements = 0;
  for (const p of partials) {
    total += BigInt(p.partialSum);
    totalElements += Number(p.elementCount || 0);
  }
  const expected = expectedParallelSum(n);
  const aggregationMs = performance.now() - t0;
  return {
    sum: total.toString(),
    expected,
    elementCount: totalElements,
    correct: total.toString() === expected && totalElements === n,
    aggregationMs: Number(aggregationMs.toFixed(3)),
  };
}

export function partitionMatrixMultiply(size, parts) {
  const count = Math.max(1, Math.min(parts, size));
  const base = Math.floor(size / count);
  const rem = size % count;
  const slices = [];
  let row = 0;
  for (let i = 0; i < count; i++) {
    const rows = base + (i < rem ? 1 : 0);
    slices.push({
      partitionIndex: i,
      totalPartitions: count,
      size,
      rowStart: row,
      rowEnd: row + rows,
    });
    row += rows;
  }
  return slices;
}

export function executeMatrixMultiplyRows(size, rowStart, rowEnd) {
  const t0 = performance.now();
  let checksum = 0n;
  let rowSum;
  // Deterministic A[i][k] = ((i + k) % 7) + 1, B[k][j] = ((k * 2 + j) % 5) + 1
  for (let i = rowStart; i < rowEnd; i++) {
    rowSum = 0;
    for (let j = 0; j < size; j++) {
      let acc = 0;
      for (let k = 0; k < size; k++) {
        acc += (((i + k) % 7) + 1) * (((k * 2 + j) % 5) + 1);
      }
      rowSum += acc;
    }
    checksum += BigInt(rowSum);
  }
  const execMs = performance.now() - t0;
  return {
    partialChecksum: checksum.toString(),
    rowsComputed: rowEnd - rowStart,
    execMs: Number(execMs.toFixed(3)),
  };
}

export function expectedMatrixMultiplyChecksum(size) {
  // Exact O(size^2) verification formula without recomputing the full O(size^3) product
  const colSumB = new Float64Array(size);
  for (let k = 0; k < size; k++) {
    let s = 0;
    for (let j = 0; j < size; j++) {
      s += ((k * 2 + j) % 5) + 1;
    }
    colSumB[k] = s;
  }
  let total = 0n;
  for (let i = 0; i < size; i++) {
    let rowTotal = 0;
    for (let k = 0; k < size; k++) {
      rowTotal += (((i + k) % 7) + 1) * colSumB[k];
    }
    total += BigInt(Math.round(rowTotal));
  }
  return total.toString();
}

export function aggregateMatrixMultiply(partials, size) {
  const t0 = performance.now();
  let total = 0n;
  let rows = 0;
  for (const p of partials) {
    total += BigInt(p.partialChecksum);
    rows += Number(p.rowsComputed || 0);
  }
  const expected = expectedMatrixMultiplyChecksum(size);
  const aggregationMs = performance.now() - t0;
  return {
    checksum: total.toString(),
    expected,
    rowsComputed: rows,
    correct: total.toString() === expected && rows === size,
    aggregationMs: Number(aggregationMs.toFixed(3)),
  };
}

export function executeHeatStencil(n, iters) {
  const t0 = performance.now();
  let curr = new Float64Array(n);
  let next = new Float64Array(n);
  curr[0] = 100.0;
  curr[n - 1] = 50.0;
  for (let step = 0; step < iters; step++) {
    next[0] = 100.0;
    next[n - 1] = 50.0;
    for (let i = 1; i < n - 1; i++) {
      next[i] = 0.25 * curr[i - 1] + 0.5 * curr[i] + 0.25 * curr[i + 1];
    }
    const tmp = curr;
    curr = next;
    next = tmp;
  }
  let sum = 0;
  let maxVal = 0;
  for (let i = 0; i < n; i++) {
    sum += curr[i];
    if (curr[i] > maxVal) maxVal = curr[i];
  }
  const execMs = performance.now() - t0;
  return {
    checksum: Number(sum.toFixed(4)),
    maxTemp: Number(maxVal.toFixed(4)),
    boundaryLeft: curr[0],
    boundaryRight: curr[n - 1],
    n,
    iters,
    execMs: Number(execMs.toFixed(3)),
    correct: Number.isFinite(sum) && curr[0] === 100 && curr[n - 1] === 50 && sum > 0,
  };
}

export function executeWorkloadTask(task) {
  const startMemMB = process.memoryUsage().rss / (1024 * 1024);
  let output;
  if (task.workload === 'parallel_sum') {
    const startIdx = task.partition ? task.partition.startIdx : 0;
    const endIdx = task.partition ? task.partition.endIdx : task.params.n;
    output = executeParallelSumRange(startIdx, endIdx);
  } else if (task.workload === 'matrix_multiply') {
    const rowStart = task.partition ? task.partition.rowStart : 0;
    const rowEnd = task.partition ? task.partition.rowEnd : task.params.size;
    output = executeMatrixMultiplyRows(task.params.size, rowStart, rowEnd);
  } else if (task.workload === 'heat_stencil') {
    output = executeHeatStencil(task.params.n, task.params.iters);
  } else {
    throw new Error(`Unsupported workload: ${task.workload}`);
  }
  const peakMemMB = Number(Math.max(startMemMB, process.memoryUsage().rss / (1024 * 1024)).toFixed(2));
  return { output, peakMemMB };
}

export function estimateWorkloadBytes(workload, params) {
  if (workload === 'parallel_sum') return params.n * 4;
  if (workload === 'matrix_multiply') return params.size * params.size * 8 * 2;
  if (workload === 'heat_stencil') return params.n * 8 * 2;
  return 0;
}

export function canPartitionWorkload(workload) {
  return workload === 'parallel_sum' || workload === 'matrix_multiply';
}
