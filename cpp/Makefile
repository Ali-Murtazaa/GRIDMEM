# Makefile for Native C/C++ Benchmarks (Linux / macOS / WSL / MinGW)
CC      ?= gcc
CXX     ?= g++
MPICC   ?= mpicc
CFLAGS  := -O3 -std=c11 -Wall -Wextra
CXXFLAGS := -O2 -std=c++17 -Wall -Wextra

BIN_DIR := bin

.PHONY: all clean run-all run-seq run-omp run-mpi run-dsm

all: $(BIN_DIR)/sequential_sum $(BIN_DIR)/openmp_sum $(BIN_DIR)/dsm_prototype $(BIN_DIR)/mpi_sum

$(BIN_DIR):
	mkdir -p $(BIN_DIR)

$(BIN_DIR)/sequential_sum: src/sequential_sum.c | $(BIN_DIR)
	$(CC) $(CFLAGS) $< -o $@

$(BIN_DIR)/openmp_sum: src/openmp_sum.c | $(BIN_DIR)
	$(CC) $(CFLAGS) -fopenmp $< -o $@

$(BIN_DIR)/dsm_prototype: src/dsm_prototype.cpp | $(BIN_DIR)
	$(CXX) $(CXXFLAGS) $< -o $@

$(BIN_DIR)/mpi_sum: src/mpi_sum.c | $(BIN_DIR)
	$(MPICC) $(CFLAGS) $< -o $@

run-seq: $(BIN_DIR)/sequential_sum
	./$(BIN_DIR)/sequential_sum --json

run-omp: $(BIN_DIR)/openmp_sum
	./$(BIN_DIR)/openmp_sum --json

run-dsm: $(BIN_DIR)/dsm_prototype
	./$(BIN_DIR)/dsm_prototype

run-mpi: $(BIN_DIR)/mpi_sum
	for p in 1 2 4 8; do \
		echo "--- MPI np=$$p ---"; \
		mpirun --oversubscribe -np $$p ./$(BIN_DIR)/mpi_sum --json; \
	done

run-all: run-seq run-omp run-mpi run-dsm

clean:
	rm -rf $(BIN_DIR)
