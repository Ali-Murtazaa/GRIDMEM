/**
 * sequential_sum.c
 * ----------------
 * Course: Parallel and Distributed Computing (PDC) - CCP
 * Task 3: Sequential baseline implementation for summing 10,000,000 integers.
 *
 * Dataset: A[i] = (i % 100) + 1  (deterministic, range 1..100)
 * Exact expected sum for N = 10,000,000:
 *   Each block of 100 elements sums to 100 * 101 / 2 = 5,050
 *   100,000 full blocks => 100,000 * 5,050 = 505,000,000
 *
 * Compile (Linux/macOS/MinGW):
 *   gcc -O3 -std=c11 sequential_sum.c -o sequential_sum
 * Compile (MSVC):
 *   cl /O2 sequential_sum.c /Fe:sequential_sum.exe
 */

#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>

#ifdef _WIN32
  #define WIN32_LEAN_AND_MEAN
  #include <windows.h>
  static double get_time_ms(void) {
      static LARGE_INTEGER freq;
      static int initialized = 0;
      if (!initialized) { QueryPerformanceFrequency(&freq); initialized = 1; }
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

static int64_t expected_sum_formula(size_t n) {
    size_t full_blocks = n / 100;
    size_t rem = n % 100;
    int64_t block_sum = 5050LL;
    int64_t rem_sum = (int64_t)(rem * (rem + 1) / 2);
    return (int64_t)full_blocks * block_sum + rem_sum;
}

int main(int argc, char **argv) {
    size_t n = 10000000ULL;
    int runs = 5;
    int json_mode = 0;

    for (int i = 1; i < argc; i++) {
        if (i + 1 < argc && argv[i][0] == '-' && argv[i][1] == 'n') {
            n = (size_t)strtoull(argv[++i], NULL, 10);
        } else if (i + 1 < argc && argv[i][0] == '-' && argv[i][1] == 'r') {
            runs = atoi(argv[++i]);
        } else if (argv[i][0] == '-' && argv[i][1] == '-' && argv[i][2] == 'j') {
            json_mode = 1;
        }
    }

    int32_t *data = (int32_t *)malloc(n * sizeof(int32_t));
    if (!data) {
        fprintf(stderr, "Error: failed to allocate %zu bytes\n", n * sizeof(int32_t));
        return 1;
    }

    /* Deterministic initialization (excluded from timed kernel) */
    for (size_t i = 0; i < n; i++) {
        data[i] = (int32_t)((i % 100) + 1);
    }

    /* Warm-up pass to avoid cold page-fault distortion */
    volatile int64_t warmup = 0;
    for (size_t i = 0; i < n; i++) {
        warmup += data[i];
    }

    int64_t expected = expected_sum_formula(n);
    double total_ms = 0.0;
    double min_ms = 1e30;
    int64_t final_sum = 0;

    for (int r = 0; r < runs; r++) {
        double t0 = get_time_ms();
        int64_t sum = 0;
        for (size_t i = 0; i < n; i++) {
            sum += data[i];
        }
        double t1 = get_time_ms();
        double elapsed = t1 - t0;
        total_ms += elapsed;
        if (elapsed < min_ms) min_ms = elapsed;
        final_sum = sum;
    }

    double avg_ms = total_ms / (double)runs;
    int correct = (final_sum == expected) ? 1 : 0;

    if (json_mode) {
        printf("{\"engine\":\"native-c-sequential\",\"n\":%zu,\"runs\":%d,"
               "\"avg_ms\":%.4f,\"min_ms\":%.4f,\"sum\":%lld,\"expected\":%lld,"
               "\"correct\":%s}\n",
               n, runs, avg_ms, min_ms,
               (long long)final_sum, (long long)expected,
               correct ? "true" : "false");
    } else {
        printf("=== Sequential Sum Benchmark ===\n");
        printf("Dataset Size (N) : %zu integers (%.2f MB)\n", n, (double)(n * sizeof(int32_t)) / (1024.0 * 1024.0));
        printf("Runs             : %d\n", runs);
        printf("Computed Sum     : %lld\n", (long long)final_sum);
        printf("Expected Sum     : %lld (%s)\n", (long long)expected, correct ? "MATCH" : "MISMATCH");
        printf("Average Time     : %.4f ms\n", avg_ms);
        printf("Best Time        : %.4f ms\n", min_ms);
        printf("Throughput       : %.2f M ints/s\n", ((double)n / 1e6) / (avg_ms / 1000.0));
    }

    free(data);
    return 0;
}
