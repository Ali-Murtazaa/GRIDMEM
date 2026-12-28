/**
 * mpi_sum.c
 * ---------
 * Course: Parallel and Distributed Computing (PDC) - CCP
 * Task 4: Distributed-memory parallel summation using MPI.
 *
 * Features:
 *   - Handles arbitrary dataset sizes (including non-divisible N) via
 * MPI_Scatterv.
 *   - Measures separate phase timings using MPI_Wtime():
 *       * scatter_ms : Master -> Workers data distribution
 *       * compute_ms : Local partial sum computation
 *       * reduce_ms  : Collective aggregation (MPI_Reduce / MPI_Allreduce /
 * manual tree)
 *       * total_ms   : End-to-end distributed execution time
 *   - Reports comm_ms = max(0, total_ms - compute_ms) so comm_pct stays in [0,
 * 100].
 *   - Also gathers per_rank_compute_ms for straggler / load-imbalance
 * visualization.
 */

#include <mpi.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>


static int64_t expected_sum_formula(size_t n) {
  size_t full_blocks = n / 100;
  size_t rem = n % 100;
  return (int64_t)full_blocks * 5050LL + (int64_t)(rem * (rem + 1) / 2);
}

/* Explicit point-to-point binary tree reduction using MPI_Send / MPI_Recv */
static int64_t manual_tree_reduce(int64_t local_sum, int rank, int size,
                                  MPI_Comm comm) {
  int64_t acc = local_sum;
  for (int step = 1; step < size; step <<= 1) {
    if (rank % (2 * step) == 0) {
      int src = rank + step;
      if (src < size) {
        int64_t incoming = 0;
        MPI_Recv(&incoming, 1, MPI_INT64_T, src, step, comm, MPI_STATUS_IGNORE);
        acc += incoming;
      }
    } else {
      int dst = rank - step;
      MPI_Send(&acc, 1, MPI_INT64_T, dst, step, comm);
      break;
    }
  }
  return acc;
}

int main(int argc, char **argv) {
  MPI_Init(&argc, &argv);

  int rank = 0, size = 1;
  MPI_Comm_rank(MPI_COMM_WORLD, &rank);
  MPI_Comm_size(MPI_COMM_WORLD, &size);

  size_t n = 10000000ULL;
  const char *mode = "reduce";
  int json_mode = 0;

  for (int i = 1; i < argc; i++) {
    if (strcmp(argv[i], "-n") == 0 && i + 1 < argc) {
      n = (size_t)strtoull(argv[++i], NULL, 10);
    } else if (strcmp(argv[i], "--mode") == 0 && i + 1 < argc) {
      mode = argv[++i];
    } else if (strcmp(argv[i], "--json") == 0) {
      json_mode = 1;
    }
  }

  if (n < 1000)
    n = 1000;

  int *counts = (int *)malloc((size_t)size * sizeof(int));
  int *displs = (int *)malloc((size_t)size * sizeof(int));
  size_t base = n / (size_t)size;
  size_t rem = n % (size_t)size;
  int offset = 0;
  for (int r = 0; r < size; r++) {
    counts[r] = (int)(base + ((size_t)r < rem ? 1 : 0));
    displs[r] = offset;
    offset += counts[r];
  }

  int local_n = counts[rank];
  int32_t *full_data = NULL;
  int32_t *local_data = (int32_t *)malloc((size_t)local_n * sizeof(int32_t));
  double *all_compute_ms = NULL;

  if (rank == 0) {
    full_data = (int32_t *)malloc(n * sizeof(int32_t));
    all_compute_ms = (double *)malloc((size_t)size * sizeof(double));
    if (!full_data || !all_compute_ms) {
      fprintf(stderr, "Rank 0 allocation failed\n");
      MPI_Abort(MPI_COMM_WORLD, 1);
    }
    for (size_t i = 0; i < n; i++) {
      full_data[i] = (int32_t)((i % 100) + 1);
    }
  }

  /* Synchronize before timing */
  MPI_Barrier(MPI_COMM_WORLD);
  double t_start = MPI_Wtime();

  /* Phase 1: Explicit Data Distribution (Scatter) */
  MPI_Scatterv(full_data, counts, displs, MPI_INT32_T, local_data, local_n,
               MPI_INT32_T, 0, MPI_COMM_WORLD);
  double t_after_scatter = MPI_Wtime();

  /* Phase 2: Independent Local Computation */
  int64_t local_sum = 0;
  for (int i = 0; i < local_n; i++) {
    local_sum += local_data[i];
  }
  double t_after_compute = MPI_Wtime();

  /* Phase 3: Explicit Result Aggregation */
  int64_t global_sum = 0;
  if (strcmp(mode, "allreduce") == 0) {
    MPI_Allreduce(&local_sum, &global_sum, 1, MPI_INT64_T, MPI_SUM,
                  MPI_COMM_WORLD);
  } else if (strcmp(mode, "send_recv") == 0) {
    global_sum = manual_tree_reduce(local_sum, rank, size, MPI_COMM_WORLD);
  } else {
    MPI_Reduce(&local_sum, &global_sum, 1, MPI_INT64_T, MPI_SUM, 0,
               MPI_COMM_WORLD);
  }
  double t_end = MPI_Wtime();

  /* Collect phase durations */
  double local_scatter_ms = (t_after_scatter - t_start) * 1000.0;
  double local_compute_ms = (t_after_compute - t_after_scatter) * 1000.0;
  double local_reduce_ms = (t_end - t_after_compute) * 1000.0;
  double local_total_ms = (t_end - t_start) * 1000.0;

  double scatter_ms = 0.0, compute_ms = 0.0, reduce_ms = 0.0, total_ms = 0.0;
  MPI_Reduce(&local_scatter_ms, &scatter_ms, 1, MPI_DOUBLE, MPI_MAX, 0,
             MPI_COMM_WORLD);
  MPI_Reduce(&local_compute_ms, &compute_ms, 1, MPI_DOUBLE, MPI_MAX, 0,
             MPI_COMM_WORLD);
  MPI_Reduce(&local_reduce_ms, &reduce_ms, 1, MPI_DOUBLE, MPI_MAX, 0,
             MPI_COMM_WORLD);
  MPI_Reduce(&local_total_ms, &total_ms, 1, MPI_DOUBLE, MPI_MAX, 0,
             MPI_COMM_WORLD);
  MPI_Gather(&local_compute_ms, 1, MPI_DOUBLE, all_compute_ms, 1, MPI_DOUBLE, 0,
             MPI_COMM_WORLD);

  if (rank == 0) {
    int64_t expected = expected_sum_formula(n);
    double comm_ms = total_ms - compute_ms;
    if (comm_ms < 0.0)
      comm_ms = 0.0;
    double comm_ratio = (total_ms > 0.0) ? (comm_ms / total_ms) * 100.0 : 0.0;
    if (comm_ratio > 100.0)
      comm_ratio = 100.0;

    double min_c = all_compute_ms[0];
    double sum_c = 0.0;
    for (int r = 0; r < size; r++) {
      if (all_compute_ms[r] < min_c)
        min_c = all_compute_ms[r];
      sum_c += all_compute_ms[r];
    }
    double avg_c = sum_c / (double)size;
    double imb_ratio = (min_c > 0.0) ? (compute_ms / min_c) : 1.0;
    int valid = (global_sum == expected);

    if (json_mode) {
      printf("{\"engine\":\"native-c-mpi\",\"mode\":\"%s\",\"processes\":%d,"
             "\"n\":%zu,\"scatter_ms\":%.4f,\"compute_ms\":%.4f,\"avg_compute_"
             "ms\":%.4f,"
             "\"reduce_ms\":%.4f,\"comm_ms\":%.4f,\"total_ms\":%.4f,\"comm_"
             "pct\":%.2f,"
             "\"load_imbalance_ratio\":%.3f,\"sum\":%lld,\"expected\":%lld,"
             "\"correct\":%s,\"per_rank_compute_ms\":[",
             mode, size, n, scatter_ms, compute_ms, avg_c, reduce_ms, comm_ms,
             total_ms, comm_ratio, imb_ratio, (long long)global_sum,
             (long long)expected, valid ? "true" : "false");
      for (int r = 0; r < size; r++) {
        if (r > 0)
          printf(",");
        printf("%.4f", all_compute_ms[r]);
      }
      printf("]}\n");
    } else {
      printf("=== MPI Distributed Sum (%s, np=%d, N=%zu) ===\n", mode, size, n);
      printf("Scatter Time  : %.4f ms (max across ranks)\n", scatter_ms);
      printf("Compute Time  : %.4f ms (max across ranks, avg=%.4f ms)\n",
             compute_ms, avg_c);
      printf("Reduce Time   : %.4f ms (max across ranks)\n", reduce_ms);
      printf("Total Time    : %.4f ms (Comm Overhead: %.2f%%)\n", total_ms,
             comm_ratio);
      printf("Load Imbalance: %.2fx\n", imb_ratio);
      printf("Global Sum    : %lld (Expected: %lld -> %s)\n",
             (long long)global_sum, (long long)expected,
             valid ? "MATCH" : "MISMATCH");
    }
  }

  free(all_compute_ms);
  free(full_data);
  free(local_data);
  free(counts);
  free(displs);
  MPI_Finalize();
  return 0;
}
