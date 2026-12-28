/**
 * openmp_sum.c
 * ------------
 * Course: Parallel and Distributed Computing (PDC) - CCP
 * Task 3: Comprehensive OpenMP shared-memory benchmark suite.
 *
 * Uses high-resolution QueryPerformanceCounter on Windows (sub-microsecond)
 * because MSYS2/libgomp's omp_get_wtime() can quantize to ~1 ms ticks.
 *
 * Modes evaluated across 1, 2, 4, and 8 threads (median of R runs):
 *   1. sequential     : Single-threaded baseline
 *   2. reduction      : #pragma omp reduction(+:sum) (optimal private accumulators)
 *   3. unsynchronized : Intentional race condition (shared sum, NO sync!)
 *   4. false_sharing  : Per-thread slots adjacent in memory (same 64-byte cache line)
 *   5. padded_local   : Per-thread slots aligned to 64-byte cache lines
 *   6. atomic         : #pragma omp atomic (hardware RMW instruction, on contendedN)
 *   7. critical       : #pragma omp critical (coarse mutex serialization, on contendedN)
 */

#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <omp.h>

#ifdef _WIN32
  #define WIN32_LEAN_AND_MEAN
  #include <windows.h>
  static double get_time_ms(void) {
      static LARGE_INTEGER freq;
      static int initialized = 0;
      if (!initialized) {
          QueryPerformanceFrequency(&freq);
          initialized = 1;
      }
      LARGE_INTEGER now;
      QueryPerformanceCounter(&now);
      return (double)now.QuadPart * 1000.0 / (double)freq.QuadPart;
  }
#else
  #include <time.h>
  static double get_time_ms(void) {
      struct timespec ts;
      clock_gettime(CLOCK_MONOTONIC, &ts);
      return (double)ts.tv_sec * 1000.0 + (double)ts.tv_nsec / 1e6;
  }
#endif

#define MAX_THREADS 64
#define MAX_RUNS 31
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

static volatile int64_t g_seq_sink = 0;

static __attribute__((noinline)) double bench_sequential(const int32_t *data, size_t n, int64_t *out_sum) {
    double t0 = get_time_ms();
    int64_t sum = 0;
    for (size_t i = 0; i < n; i++) {
        sum += data[i];
    }
    g_seq_sink = sum;
    double t1 = get_time_ms();
    *out_sum = sum;
    return t1 - t0;
}

/* WARNING: Intentionally erroneous — demonstrates lost updates & data races */
static double bench_unsynchronized(const int32_t *data, size_t n, int threads, int64_t *out_sum) {
    int64_t sum = 0;
    omp_set_num_threads(threads);
    double t0 = get_time_ms();
    #pragma omp parallel for shared(data, sum, n)
    for (long long i = 0; i < (long long)n; i++) {
        sum += data[i];
    }
    double t1 = get_time_ms();
    *out_sum = sum;
    return t1 - t0;
}

/* Mutex-like serialization inside the hot loop (high overhead!) */
static double bench_critical(const int32_t *data, size_t n, int threads, int64_t *out_sum) {
    int64_t sum = 0;
    omp_set_num_threads(threads);
    double t0 = get_time_ms();
    #pragma omp parallel for shared(data, sum, n)
    for (long long i = 0; i < (long long)n; i++) {
        int32_t val = data[i];
        #pragma omp critical
        {
            sum += val;
        }
    }
    double t1 = get_time_ms();
    *out_sum = sum;
    return t1 - t0;
}

/* Hardware atomic update (avoids full mutex, still causes cache-line bouncing) */
static double bench_atomic(const int32_t *data, size_t n, int threads, int64_t *out_sum) {
    int64_t sum = 0;
    omp_set_num_threads(threads);
    double t0 = get_time_ms();
    #pragma omp parallel for shared(data, sum, n)
    for (long long i = 0; i < (long long)n; i++) {
        int32_t val = data[i];
        #pragma omp atomic update
        sum += val;
    }
    double t1 = get_time_ms();
    *out_sum = sum;
    return t1 - t0;
}

/* Idiomatic OpenMP reduction: private accumulators + final combine */
static double bench_reduction(const int32_t *data, size_t n, int threads, int64_t *out_sum) {
    int64_t sum = 0;
    omp_set_num_threads(threads);
    double t0 = get_time_ms();
    #pragma omp parallel for reduction(+:sum) schedule(static)
    for (long long i = 0; i < (long long)n; i++) {
        sum += data[i];
    }
    double t1 = get_time_ms();
    *out_sum = sum;
    return t1 - t0;
}

/* Intentional false sharing: adjacent 8-byte slots share a 64-byte cache line */
static double bench_false_sharing(const int32_t *data, size_t n, int threads, int64_t *out_sum) {
    int64_t partial[MAX_THREADS] = {0};
    omp_set_num_threads(threads);
    double t0 = get_time_ms();
    #pragma omp parallel
    {
        int tid = omp_get_thread_num();
        #pragma omp for schedule(static)
        for (long long i = 0; i < (long long)n; i++) {
            partial[tid] += data[i];
        }
    }
    int64_t sum = 0;
    for (int t = 0; t < threads; t++) sum += partial[t];
    double t1 = get_time_ms();
    *out_sum = sum;
    return t1 - t0;
}

/* Eliminates false sharing using 64-byte cache-line padding */
static double bench_padded_local(const int32_t *data, size_t n, int threads, int64_t *out_sum) {
    PaddedInt64 partial[MAX_THREADS];
    memset(partial, 0, sizeof(partial));
    omp_set_num_threads(threads);
    double t0 = get_time_ms();
    #pragma omp parallel
    {
        int tid = omp_get_thread_num();
        #pragma omp for schedule(static)
        for (long long i = 0; i < (long long)n; i++) {
            partial[tid].value += data[i];
        }
    }
    int64_t sum = 0;
    for (int t = 0; t < threads; t++) sum += partial[t].value;
    double t1 = get_time_ms();
    *out_sum = sum;
    return t1 - t0;
}

static void print_runs_array(const double *samples, int runs) {
    printf("[");
    for (int r = 0; r < runs; r++) {
        if (r > 0) printf(",");
        printf("%.4f", samples[r]);
    }
    printf("]");
}

int main(int argc, char **argv) {
    size_t n = 10000000ULL;
    size_t contended_n = 250000ULL;
    int runs = 5;
    int json_mode = 0;
    int include_slow = 0;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "-n") == 0 && i + 1 < argc) {
            n = (size_t)strtoull(argv[++i], NULL, 10);
        } else if (strcmp(argv[i], "--contended-n") == 0 && i + 1 < argc) {
            contended_n = (size_t)strtoull(argv[++i], NULL, 10);
        } else if (strcmp(argv[i], "-r") == 0 && i + 1 < argc) {
            runs = atoi(argv[++i]);
        } else if (strcmp(argv[i], "--json") == 0) {
            json_mode = 1;
        } else if (strcmp(argv[i], "--all") == 0) {
            include_slow = 1;
        }
    }

    if (n < 1000) n = 1000;
    if (contended_n < 1000) contended_n = 1000;
    if (contended_n > n) contended_n = n;
    if (runs < 1) runs = 1;
    if (runs > MAX_RUNS) runs = MAX_RUNS;

    int32_t *data = (int32_t *)malloc(n * sizeof(int32_t));
    if (!data) {
        fprintf(stderr, "Allocation failed\n");
        return 1;
    }

    for (size_t i = 0; i < n; i++) {
        data[i] = (int32_t)((i % 100) + 1);
    }

    int64_t expected = expected_sum_formula(n);
    int64_t expected_contended = expected_sum_formula(contended_n);

    /* Warm-up pass */
    int64_t warm_sum = 0;
    (void)bench_sequential(data, n, &warm_sum);

    double seq_samples[MAX_RUNS];
    int64_t seq_sum = 0;
    for (int r = 0; r < runs; r++) {
        seq_samples[r] = bench_sequential(data, n, &seq_sum);
    }
    double seq_ms = median_of(seq_samples, runs);

    double cseq_samples[MAX_RUNS];
    int64_t cseq_sum = 0;
    for (int r = 0; r < runs; r++) {
        cseq_samples[r] = bench_sequential(data, contended_n, &cseq_sum);
    }
    double cseq_ms = median_of(cseq_samples, runs);

    int thread_counts[] = {1, 2, 4, 8};
    int num_configs = 4;

    if (json_mode) {
        printf("{\n  \"engine\": \"native-c-openmp\",\n  \"n\": %zu,\n  \"contended_n\": %zu,\n  \"runs\": %d,\n",
               n, contended_n, runs);
        printf("  \"expected\": %lld,\n  \"expected_contended\": %lld,\n",
               (long long)expected, (long long)expected_contended);
        printf("  \"max_threads\": %d,\n", omp_get_max_threads());
        printf("  \"sequential\": {\"time_ms\": %.4f, \"sum\": %lld, \"correct\": %s, \"runs_ms\": ",
               seq_ms, (long long)seq_sum, (seq_sum == expected) ? "true" : "false");
        print_runs_array(seq_samples, runs);
        printf("},\n");
        printf("  \"contended_sequential_ms\": %.4f,\n", cseq_ms);
        printf("  \"results\": [\n");
    } else {
        printf("=== OpenMP Shared-Memory Benchmark (N=%zu, contended=%zu, runs=%d, Expected=%lld) ===\n",
               n, contended_n, runs, (long long)expected);
        printf("Sequential Baseline (median): %.4f ms (sum=%lld)\n\n", seq_ms, (long long)seq_sum);
        printf("%-16s %7s %10s %11s %9s %10s %14s %8s\n",
               "Mode", "Threads", "Dataset", "Median(ms)", "Speedup", "Eff(%)", "Sum", "Valid");
        printf("--------------------------------------------------------------------------------------------\n");
    }

    int first_json = 1;
    const char *modes[] = {"reduction", "unsynchronized", "false_sharing", "padded_local", "atomic", "critical"};
    int m_count = include_slow ? 6 : 4;

    for (int c = 0; c < num_configs; c++) {
        int t = thread_counts[c];
        for (int m = 0; m < m_count; m++) {
            const char *mode = modes[m];
            int is_contended = (strcmp(mode, "atomic") == 0 || strcmp(mode, "critical") == 0);
            size_t run_n = is_contended ? contended_n : n;
            int64_t exp_sum = is_contended ? expected_contended : expected;
            double base_ms = is_contended ? cseq_ms : seq_ms;

            double samples[MAX_RUNS];
            int64_t sum = 0;
            for (int r = 0; r < runs; r++) {
                if (strcmp(mode, "reduction") == 0) samples[r] = bench_reduction(data, run_n, t, &sum);
                else if (strcmp(mode, "unsynchronized") == 0) samples[r] = bench_unsynchronized(data, run_n, t, &sum);
                else if (strcmp(mode, "false_sharing") == 0) samples[r] = bench_false_sharing(data, run_n, t, &sum);
                else if (strcmp(mode, "padded_local") == 0) samples[r] = bench_padded_local(data, run_n, t, &sum);
                else if (strcmp(mode, "atomic") == 0) samples[r] = bench_atomic(data, run_n, t, &sum);
                else if (strcmp(mode, "critical") == 0) samples[r] = bench_critical(data, run_n, t, &sum);
            }

            double ms = median_of(samples, runs);
            double speedup = (ms > 0.0) ? (base_ms / ms) : 0.0;
            double eff = (speedup / (double)t) * 100.0;
            int valid = (sum == exp_sum);

            if (json_mode) {
                if (!first_json) printf(",\n");
                first_json = 0;
                printf("    {\"mode\":\"%s\",\"dataset_n\":%zu,\"threads\":%d,\"time_ms\":%.4f,"
                       "\"speedup\":%.4f,\"efficiency_pct\":%.2f,\"sum\":%lld,\"expected\":%lld,"
                       "\"error\":%lld,\"correct\":%s,\"runs_ms\":",
                       mode, run_n, t, ms, speedup, eff,
                       (long long)sum, (long long)exp_sum,
                       (long long)(sum - exp_sum),
                       valid ? "true" : "false");
                print_runs_array(samples, runs);
                printf("}");
            } else {
                printf("%-16s %7d %10zu %11.4f %9.3f %9.1f%% %14lld %8s\n",
                       mode, t, run_n, ms, speedup, eff, (long long)sum, valid ? "OK" : "RACE!");
            }
        }
    }

    if (json_mode) {
        printf("\n  ]\n}\n");
    }

    free(data);
    return 0;
}
