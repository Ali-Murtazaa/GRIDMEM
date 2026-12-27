/**
 * openmp_sum.c
 * ------------
 * Course: Parallel and Distributed Computing (PDC) - CCP
 * Task 3: Comprehensive OpenMP shared-memory benchmark suite.
 *
 * Modes evaluated across 1, 2, 4, and 8 threads:
 *   1. sequential     : Single-threaded baseline
 *   2. unsynchronized : Intentional race condition (shared sum, NO sync!)
 *   3. critical       : #pragma omp critical (coarse mutex serialization)
 *   4. atomic         : #pragma omp atomic (hardware RMW instruction)
 *   5. reduction      : #pragma omp reduction(+:sum) (optimal private accumulators)
 *   6. false_sharing  : Per-thread slots adjacent in memory (same 64-byte cache line)
 *   7. padded_local   : Per-thread slots aligned to 64-byte cache lines
 *
 * Compile (Linux/macOS/MinGW):
 *   gcc -O3 -fopenmp -std=c11 openmp_sum.c -o openmp_sum
 * Compile (MSVC):
 *   cl /O2 /openmp openmp_sum.c /Fe:openmp_sum.exe
 */

#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <omp.h>

#define MAX_THREADS 64
#define CACHE_LINE_BYTES 64

typedef struct {
    int64_t value;
    uint8_t padding[CACHE_LINE_BYTES - sizeof(int64_t)];
} PaddedInt64;

static int64_t expected_sum_formula(size_t n) {
    size_t full_blocks = n / 100;
    size_t rem = n % 100;
    return (int64_t)full_blocks * 5050LL + (int64_t)(rem * (rem + 1) / 2);
}

static double bench_sequential(const int32_t *data, size_t n, int64_t *out_sum) {
    double t0 = omp_get_wtime();
    int64_t sum = 0;
    for (size_t i = 0; i < n; i++) {
        sum += data[i];
    }
    double t1 = omp_get_wtime();
    *out_sum = sum;
    return (t1 - t0) * 1000.0;
}

/* WARNING: Intentionally erroneous — demonstrates lost updates & data races */
static double bench_unsynchronized(const int32_t *data, size_t n, int threads, int64_t *out_sum) {
    int64_t sum = 0;
    omp_set_num_threads(threads);
    double t0 = omp_get_wtime();
    #pragma omp parallel for shared(data, sum, n)
    for (long long i = 0; i < (long long)n; i++) {
        sum += data[i]; /* DATA RACE: non-atomic Read-Modify-Write */
    }
    double t1 = omp_get_wtime();
    *out_sum = sum;
    return (t1 - t0) * 1000.0;
}

/* Mutex-like serialization inside the hot loop (high overhead!) */
static double bench_critical(const int32_t *data, size_t n, int threads, int64_t *out_sum) {
    int64_t sum = 0;
    omp_set_num_threads(threads);
    double t0 = omp_get_wtime();
    #pragma omp parallel for shared(data, sum, n)
    for (long long i = 0; i < (long long)n; i++) {
        int32_t val = data[i];
        #pragma omp critical
        {
            sum += val;
        }
    }
    double t1 = omp_get_wtime();
    *out_sum = sum;
    return (t1 - t0) * 1000.0;
}

/* Hardware atomic update (avoids full mutex, still causes cache-line bouncing) */
static double bench_atomic(const int32_t *data, size_t n, int threads, int64_t *out_sum) {
    int64_t sum = 0;
    omp_set_num_threads(threads);
    double t0 = omp_get_wtime();
    #pragma omp parallel for shared(data, sum, n)
    for (long long i = 0; i < (long long)n; i++) {
        int32_t val = data[i];
        #pragma omp atomic update
        sum += val;
    }
    double t1 = omp_get_wtime();
    *out_sum = sum;
    return (t1 - t0) * 1000.0;
}

/* Idiomatic OpenMP reduction: private accumulators + tree/final combine */
static double bench_reduction(const int32_t *data, size_t n, int threads, int64_t *out_sum) {
    int64_t sum = 0;
    omp_set_num_threads(threads);
    double t0 = omp_get_wtime();
    #pragma omp parallel for reduction(+:sum) schedule(static)
    for (long long i = 0; i < (long long)n; i++) {
        sum += data[i];
    }
    double t1 = omp_get_wtime();
    *out_sum = sum;
    return (t1 - t0) * 1000.0;
}

/* Intentional false sharing: adjacent 8-byte slots share a 64-byte cache line */
static double bench_false_sharing(const int32_t *data, size_t n, int threads, int64_t *out_sum) {
    int64_t partial[MAX_THREADS] = {0};
    omp_set_num_threads(threads);
    double t0 = omp_get_wtime();
    #pragma omp parallel
    {
        int tid = omp_get_thread_num();
        #pragma omp for schedule(static)
        for (long long i = 0; i < (long long)n; i++) {
            partial[tid] += data[i]; /* Ping-pongs cache line across cores */
        }
    }
    int64_t sum = 0;
    for (int t = 0; t < threads; t++) sum += partial[t];
    double t1 = omp_get_wtime();
    *out_sum = sum;
    return (t1 - t0) * 1000.0;
}

/* Eliminates false sharing using 64-byte cache-line padding */
static double bench_padded_local(const int32_t *data, size_t n, int threads, int64_t *out_sum) {
    PaddedInt64 partial[MAX_THREADS];
    memset(partial, 0, sizeof(partial));
    omp_set_num_threads(threads);
    double t0 = omp_get_wtime();
    #pragma omp parallel
    {
        int tid = omp_get_thread_num();
        #pragma omp for schedule(static)
        for (long long i = 0; i < (long long)n; i++) {
            partial[tid].value += data[i]; /* Private cache line per thread */
        }
    }
    int64_t sum = 0;
    for (int t = 0; t < threads; t++) sum += partial[t].value;
    double t1 = omp_get_wtime();
    *out_sum = sum;
    return (t1 - t0) * 1000.0;
}

int main(int argc, char **argv) {
    size_t n = 10000000ULL;
    int json_mode = 0;
    int include_slow = 0; /* critical/atomic on 10M can take seconds; opt-in via --all */

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "-n") == 0 && i + 1 < argc) {
            n = (size_t)strtoull(argv[++i], NULL, 10);
        } else if (strcmp(argv[i], "--json") == 0) {
            json_mode = 1;
        } else if (strcmp(argv[i], "--all") == 0) {
            include_slow = 1;
        }
    }

    int32_t *data = (int32_t *)malloc(n * sizeof(int32_t));
    if (!data) {
        fprintf(stderr, "Allocation failed\n");
        return 1;
    }

    for (size_t i = 0; i < n; i++) {
        data[i] = (int32_t)((i % 100) + 1);
    }

    int64_t expected = expected_sum_formula(n);
    int thread_counts[] = {1, 2, 4, 8};
    int num_configs = 4;

    int64_t seq_sum = 0;
    double seq_ms = bench_sequential(data, n, &seq_sum);

    if (json_mode) {
        printf("{\n  \"engine\": \"native-c-openmp\",\n  \"n\": %zu,\n  \"expected\": %lld,\n",
               n, (long long)expected);
        printf("  \"max_threads\": %d,\n", omp_get_max_threads());
        printf("  \"sequential\": {\"time_ms\": %.4f, \"sum\": %lld, \"correct\": %s},\n",
               seq_ms, (long long)seq_sum, (seq_sum == expected) ? "true" : "false");
        printf("  \"results\": [\n");
    } else {
        printf("=== OpenMP Shared-Memory Benchmark (N=%zu, Expected=%lld) ===\n", n, (long long)expected);
        printf("Sequential Baseline: %.4f ms (sum=%lld)\n\n", seq_ms, (long long)seq_sum);
        printf("%-16s %7s %11s %9s %10s %14s %8s\n",
               "Mode", "Threads", "Time(ms)", "Speedup", "Eff(%)", "Sum", "Valid");
        printf("-------------------------------------------------------------------------------\n");
    }

    int first_json = 1;
    for (int c = 0; c < num_configs; c++) {
        int t = thread_counts[c];
        const char *modes[] = {"reduction", "unsynchronized", "false_sharing", "padded_local", "atomic", "critical"};
        int m_count = include_slow ? 6 : 4;

        for (int m = 0; m < m_count; m++) {
            int64_t sum = 0;
            double ms = 0.0;
            if (strcmp(modes[m], "reduction") == 0) ms = bench_reduction(data, n, t, &sum);
            else if (strcmp(modes[m], "unsynchronized") == 0) ms = bench_unsynchronized(data, n, t, &sum);
            else if (strcmp(modes[m], "false_sharing") == 0) ms = bench_false_sharing(data, n, t, &sum);
            else if (strcmp(modes[m], "padded_local") == 0) ms = bench_padded_local(data, n, t, &sum);
            else if (strcmp(modes[m], "atomic") == 0) ms = bench_atomic(data, n, t, &sum);
            else if (strcmp(modes[m], "critical") == 0) ms = bench_critical(data, n, t, &sum);

            double speedup = (ms > 0.0) ? (seq_ms / ms) : 0.0;
            double eff = (speedup / (double)t) * 100.0;
            int valid = (sum == expected);

            if (json_mode) {
                if (!first_json) printf(",\n");
                first_json = 0;
                printf("    {\"mode\":\"%s\",\"threads\":%d,\"time_ms\":%.4f,"
                       "\"speedup\":%.4f,\"efficiency_pct\":%.2f,\"sum\":%lld,"
                       "\"error\":%lld,\"correct\":%s}",
                       modes[m], t, ms, speedup, eff,
                       (long long)sum, (long long)(sum - expected),
                       valid ? "true" : "false");
            } else {
                printf("%-16s %7d %11.4f %9.3f %9.1f%% %14lld %8s\n",
                       modes[m], t, ms, speedup, eff, (long long)sum, valid ? "OK" : "RACE!");
            }
        }
    }

    if (json_mode) {
        printf("\n  ]\n}\n");
    }

    free(data);
    return 0;
}
