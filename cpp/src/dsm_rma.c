/**
 * dsm_rma.c
 * ---------
 * Course: Parallel and Distributed Computing (PDC) - CCP
 * Stage 3: One-sided MPI Remote Memory Access (RMA) experiment approximating
 *          distributed shared-window reads/writes (local vs remote access).
 *
 * Uses MPI-3 one-sided APIs:
 *   - MPI_Win_allocate : Allocate a window exposed to all ranks
 *   - MPI_Win_lock     : Passive-target epoch synchronization (shared Get)
 *   - MPI_Get          : Read from a target rank's window (local or remote)
 *   - MPI_Put          : Write new values to a target rank's window
 *   - MPI_Win_fence    : Active-target epoch sync for Put (avoids MS-MPI 10.1
 *                        passive-target MPI_LOCK_EXCLUSIVE Put hang)
 *   - MPI_Win_unlock   : Complete and flush passive-target Get epoch
 *
 * Verifies BOTH:
 *   1. Initial window read via MPI_Get (verify_ok)
 *   2. Writing NEW distinct values via MPI_Put and reading every element back
 *      via MPI_Get to prove the target window actually updated (put_verify_ok)
 *
 * IMPORTANT LIMITATIONS:
 *   1. This is NOT a full Distributed Shared Memory (DSM) system with automatic
 *      hardware/OS page-fault trapping or automatic MSI/MESI cache coherence.
 *   2. Single-PC runs use local shared-memory/loopback transport, NOT a real network.
 */

#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <mpi.h>

static int cmp_double(const void *a, const void *b) {
    double da = *(const double *)a;
    double db = *(const double *)b;
    return (da > db) - (da < db);
}

static double median_of(double *arr, int count) {
    qsort(arr, (size_t)count, sizeof(double), cmp_double);
    if (count % 2 == 1) return arr[count / 2];
    return 0.5 * (arr[count / 2 - 1] + arr[count / 2]);
}

static double measure_get_us(MPI_Win win, int target_rank, int64_t *buf,
                             int count, int iters, int64_t expected_base,
                             int *verify_ok) {
    double t0 = MPI_Wtime();
    for (int i = 0; i < iters; i++) {
        MPI_Win_lock(MPI_LOCK_SHARED, target_rank, MPI_MODE_NOCHECK, win);
        MPI_Get(buf, count, MPI_INT64_T, target_rank, 0, count, MPI_INT64_T, win);
        MPI_Win_unlock(target_rank, win);
    }
    double t1 = MPI_Wtime();
    if (verify_ok) {
        for (int i = 0; i < count; i++) {
            if (buf[i] != expected_base + (int64_t)i) {
                *verify_ok = 0;
                break;
            }
        }
    }
    return ((t1 - t0) * 1e6) / (double)iters;
}

static double measure_put_fence_us(MPI_Win win, int target_rank, const int64_t *buf,
                                   int count, int iters, int rank) {
    MPI_Win_fence(0, win);
    double t0 = MPI_Wtime();
    for (int i = 0; i < iters; i++) {
        if (rank == 0) {
            MPI_Put(buf, count, MPI_INT64_T, target_rank, 0, count, MPI_INT64_T, win);
        }
        MPI_Win_fence(0, win);
    }
    double t1 = MPI_Wtime();
    return ((t1 - t0) * 1e6) / (double)iters;
}

static int verify_readback(MPI_Win win, int target_rank, int64_t *readback,
                           int count, int64_t expected_base) {
    memset(readback, 0, (size_t)count * sizeof(int64_t));
    MPI_Win_lock(MPI_LOCK_SHARED, target_rank, MPI_MODE_NOCHECK, win);
    MPI_Get(readback, count, MPI_INT64_T, target_rank, 0, count, MPI_INT64_T, win);
    MPI_Win_unlock(target_rank, win);
    for (int i = 0; i < count; i++) {
        if (readback[i] != expected_base + (int64_t)i) {
            return 0;
        }
    }
    return 1;
}

int main(int argc, char **argv) {
    MPI_Init(&argc, &argv);

    int rank = 0, size = 1;
    MPI_Comm_rank(MPI_COMM_WORLD, &rank);
    MPI_Comm_size(MPI_COMM_WORLD, &size);

    int json_mode = 0;
    int iters = 1000;
    int runs = 5;
    int page_ints = 512; /* 512 * 8 bytes = 4096 bytes (4 KB page equivalent) */

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--json") == 0) {
            json_mode = 1;
        } else if (strcmp(argv[i], "--iters") == 0 && i + 1 < argc) {
            iters = atoi(argv[++i]);
        } else if (strcmp(argv[i], "-r") == 0 && i + 1 < argc) {
            runs = atoi(argv[++i]);
        } else if (strcmp(argv[i], "--ints") == 0 && i + 1 < argc) {
            page_ints = atoi(argv[++i]);
        }
    }

    if (iters < 10) iters = 10;
    if (runs < 1) runs = 1;
    if (runs > 31) runs = 31;
    if (page_ints < 1) page_ints = 1;

    char proc_name[MPI_MAX_PROCESSOR_NAME];
    int proc_name_len = 0;
    MPI_Get_processor_name(proc_name, &proc_name_len);

    MPI_Aint win_bytes = (MPI_Aint)page_ints * (MPI_Aint)sizeof(int64_t);
    int64_t *win_base = NULL;
    MPI_Win win;
    MPI_Win_allocate(win_bytes, (int)sizeof(int64_t), MPI_INFO_NULL,
                     MPI_COMM_WORLD, &win_base, &win);

    int64_t local_expected = 1000LL;
    int64_t remote_rank = (size > 1) ? 1 : 0;
    int64_t remote_expected = (remote_rank + 1) * 1000LL;

    /* Initialize each rank's local window with deterministic initial values */
    for (int i = 0; i < page_ints; i++) {
        win_base[i] = (int64_t)(rank + 1) * 1000LL + (int64_t)i;
    }
    MPI_Barrier(MPI_COMM_WORLD);

    int64_t *scratch = (int64_t *)malloc((size_t)page_ints * sizeof(int64_t));
    int64_t *readback = (int64_t *)malloc((size_t)page_ints * sizeof(int64_t));
    if (!scratch || !readback) {
        fprintf(stderr, "Allocation failed\n");
        free(scratch);
        free(readback);
        MPI_Win_free(&win);
        MPI_Finalize();
        return 1;
    }

    int verify_ok = 1;
    int put_verify_ok = 1;

    double local_get_samples[31] = {0};
    double local_put_samples[31] = {0};
    double remote_get_samples[31] = {0};
    double remote_put_samples[31] = {0};
    double direct_local_samples[31] = {0};

    /* Warm-up passive-target Get before entering fence epochs */
    if (rank == 0) {
        (void)measure_get_us(win, 0, scratch, page_ints, 20, local_expected, &verify_ok);
    }
    MPI_Barrier(MPI_COMM_WORLD);

    if (rank != 0) {
        for (int r = 0; r < runs; r++) {
            (void)measure_put_fence_us(win, 0, scratch, page_ints, iters, rank);
            if (size > 1) {
                (void)measure_put_fence_us(win, (int)remote_rank, scratch, page_ints, iters, rank);
            }
            MPI_Barrier(MPI_COMM_WORLD);
            int flag = 0;
            MPI_Status st;
            while (!flag) {
                MPI_Iprobe(0, 99, MPI_COMM_WORLD, &flag, &st);
            }
            int done = 0;
            MPI_Recv(&done, 1, MPI_INT, 0, 99, MPI_COMM_WORLD, &st);
        }
    } else {
        for (int r = 0; r < runs; r++) {
            /* Direct local DRAM memcpy (no MPI lock/window call) */
            double d0 = MPI_Wtime();
            for (int i = 0; i < iters; i++) {
                memcpy(scratch, win_base, (size_t)win_bytes);
            }
            double d1 = MPI_Wtime();
            direct_local_samples[r] = ((d1 - d0) * 1e6) / (double)iters;

            /* Write NEW distinct values to rank 0's window and remember expected base */
            int64_t new_local_base = 100000LL * (int64_t)(r + 1) + 1000LL;
            for (int i = 0; i < page_ints; i++) {
                scratch[i] = new_local_base + (int64_t)i;
            }
            local_put_samples[r] = measure_put_fence_us(win, 0, scratch, page_ints, iters, rank);
            local_expected = new_local_base;

            /* Write NEW distinct values to rank 1's window and remember expected base */
            int64_t new_remote_base = remote_expected;
            if (size > 1) {
                new_remote_base = 100000LL * (int64_t)(r + 1) + (remote_rank + 1) * 1000LL;
                for (int i = 0; i < page_ints; i++) {
                    scratch[i] = new_remote_base + (int64_t)i;
                }
                remote_put_samples[r] = measure_put_fence_us(win, (int)remote_rank, scratch, page_ints, iters, rank);
                remote_expected = new_remote_base;
            }

            MPI_Barrier(MPI_COMM_WORLD);

            /* Read back the NEWLY WRITTEN values and verify every single element */
            if (!verify_readback(win, 0, readback, page_ints, local_expected)) {
                put_verify_ok = 0;
            }
            if (size > 1 && !verify_readback(win, (int)remote_rank, readback, page_ints, remote_expected)) {
                put_verify_ok = 0;
            }

            /* Measure passive-target MPI_Get verifying the new values */
            local_get_samples[r] = measure_get_us(win, 0, scratch, page_ints, iters, local_expected, &verify_ok);
            if (size > 1) {
                remote_get_samples[r] = measure_get_us(win, (int)remote_rank, scratch, page_ints, iters, remote_expected, &verify_ok);
            }

            int done = 1;
            for (int p = 1; p < size; p++) {
                MPI_Send(&done, 1, MPI_INT, p, 99, MPI_COMM_WORLD);
            }
        }

        double direct_us = median_of(direct_local_samples, runs);
        double lget_us = median_of(local_get_samples, runs);
        double lput_us = median_of(local_put_samples, runs);
        double rget_us = (size > 1) ? median_of(remote_get_samples, runs) : 0.0;
        double rput_us = (size > 1) ? median_of(remote_put_samples, runs) : 0.0;
        double get_ratio = (lget_us > 0.0 && size > 1) ? (rget_us / lget_us) : 1.0;
        double put_ratio = (lput_us > 0.0 && size > 1) ? (rput_us / lput_us) : 1.0;

        if (json_mode) {
            printf("{\"engine\":\"native-c-mpi-rma\",\"result_source\":\"Native\","
                   "\"processes\":%d,\"host\":\"%s\",\"page_bytes\":%lld,"
                   "\"iters\":%d,\"runs\":%d,\"verify_ok\":%s,\"put_verify_ok\":%s,"
                   "\"direct_local_memcpy_us\":%.4f,"
                   "\"local_get_us\":%.4f,\"local_put_us\":%.4f,"
                   "\"remote_get_us\":%.4f,\"remote_put_us\":%.4f,"
                   "\"remote_vs_local_get_ratio\":%.3f,\"remote_vs_local_put_ratio\":%.3f,"
                   "\"note\":\"MPI one-sided RMA is NOT a full DSM with automatic cache coherence. Single-PC results use local shared-memory/loopback transport, not a real network.\"}\n",
                   size, proc_name, (long long)win_bytes, iters, runs,
                   verify_ok ? "true" : "false",
                   put_verify_ok ? "true" : "false",
                   direct_us, lget_us, lput_us, rget_us, rput_us,
                   get_ratio, put_ratio);
        } else {
            printf("=== MPI One-Sided RMA Shared-Window Experiment (dsm_rma) ===\n");
            printf("Host            : %s\n", proc_name);
            printf("Processes (np)  : %d\n", size);
            printf("Window Payload  : %lld bytes (%d x int64_t)\n", (long long)win_bytes, page_ints);
            printf("Iterations/Run  : %d (median of %d runs)\n", iters, runs);
            printf("Verify Get      : %s\n", verify_ok ? "MATCH" : "MISMATCH");
            printf("Verify Put->Get : %s (new distinct payload written & read back)\n",
                   put_verify_ok ? "MATCH" : "MISMATCH");
            printf("Direct memcpy   : %.4f us / op (local RAM, no MPI lock)\n", direct_us);
            printf("Local  MPI_Get  : %.4f us / op (rank 0 -> rank 0)\n", lget_us);
            printf("Local  MPI_Put  : %.4f us / op (rank 0 -> rank 0)\n", lput_us);
            if (size > 1) {
                printf("Remote MPI_Get  : %.4f us / op (rank 0 -> rank 1, %.2fx vs local MPI_Get)\n",
                       rget_us, get_ratio);
                printf("Remote MPI_Put  : %.4f us / op (rank 0 -> rank 1, %.2fx vs local MPI_Put)\n",
                       rput_us, put_ratio);
            } else {
                printf("Remote MPI_Get/Put: skipped (run with -n 2 or -n 4)\n");
            }
            printf("\nNOTE: This is NOT a full DSM with automatic cache coherence.\n");
            printf("      Single-PC runs are NOT network latency measurements.\n");
        }
    }

    MPI_Barrier(MPI_COMM_WORLD);
    free(scratch);
    free(readback);
    MPI_Win_free(&win);
    MPI_Finalize();
    return (verify_ok && put_verify_ok) ? 0 : 1;
}
