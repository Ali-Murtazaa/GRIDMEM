# build_windows.ps1
# Compiles and runs native C/C++ OpenMP + MPI + DSM benchmarks if installed.
$ErrorActionPreference = "Continue"
$binDir = Join-Path $PSScriptRoot "bin"
New-Item -ItemType Directory -Force -Path $binDir | Out-Null

Write-Host "=== DSM PDC Native Build Check (Windows) ===" -ForegroundColor Cyan

if (Get-Command gcc -ErrorAction SilentlyContinue) {
    Write-Host "[OK] Found gcc -> compiling sequential_sum & openmp_sum..." -ForegroundColor Green
    gcc -O3 -std=c11 "$PSScriptRoot\src\sequential_sum.c" -o "$binDir\sequential_sum.exe"
    gcc -O3 -fopenmp -std=c11 "$PSScriptRoot\src\openmp_sum.c" -o "$binDir\openmp_sum.exe"
} else {
    Write-Host "[SKIP] gcc not found. Install MSYS2 MinGW-w64 to compile OpenMP natively." -ForegroundColor Yellow
}

if (Get-Command g++ -ErrorAction SilentlyContinue) {
    Write-Host "[OK] Found g++ -> compiling dsm_prototype..." -ForegroundColor Green
    g++ -O2 -std=c++17 "$PSScriptRoot\src\dsm_prototype.cpp" -o "$binDir\dsm_prototype.exe"
}

if ((Get-Command mpicc -ErrorAction SilentlyContinue) -and (Get-Command mpiexec -ErrorAction SilentlyContinue)) {
    Write-Host "[OK] Found MPI -> compiling mpi_sum..." -ForegroundColor Green
    mpicc -O3 -std=c11 "$PSScriptRoot\src\mpi_sum.c" -o "$binDir\mpi_sum.exe"
} else {
    Write-Host "[SKIP] mpicc/mpiexec not found. Install Microsoft MPI or OpenMPI (via WSL)." -ForegroundColor Yellow
}

Write-Host "Done. Check $binDir for compiled binaries." -ForegroundColor Cyan
