# build_windows.ps1
# Builds all native C/C++ GRIDMEM benchmarks on Windows using MinGW-w64 (MSYS2 UCRT64)
# and Microsoft MPI SDK (linked directly with -lmsmpi; does NOT require mpicc).
$ErrorActionPreference = "Continue"

$binDir = Join-Path $PSScriptRoot "bin"
New-Item -ItemType Directory -Force -Path $binDir | Out-Null

Write-Host "=== GRIDMEM Native Build (Windows / MinGW-w64 + MS-MPI) ===" -ForegroundColor Cyan

function Find-Tool([string]$name, [string[]]$candidates) {
    $cmd = Get-Command $name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    foreach ($p in $candidates) {
        if ($p -and (Test-Path $p)) { return $p }
    }
    return $null
}

$gcc = Find-Tool "gcc" @(
    "C:\msys64\ucrt64\bin\gcc.exe",
    "C:\msys64\mingw64\bin\gcc.exe"
)
$gpp = Find-Tool "g++" @(
    "C:\msys64\ucrt64\bin\g++.exe",
    "C:\msys64\mingw64\bin\g++.exe"
)

if ($gcc) {
    $gccDir = Split-Path -Parent $gcc
    if ($env:PATH -notlike "*$gccDir*") {
        $env:PATH = "$gccDir;$env:PATH"
    }
}

$msmpiInc = $env:MSMPI_INC
if (-not $msmpiInc -or -not (Test-Path (Join-Path $msmpiInc "mpi.h"))) {
    $defaultInc = "C:\Program Files (x86)\Microsoft SDKs\MPI\Include"
    if (Test-Path (Join-Path $defaultInc "mpi.h")) { $msmpiInc = $defaultInc } else { $msmpiInc = $null }
} else {
    $msmpiInc = $msmpiInc.TrimEnd('\', '/')
}

$msmpiLib64 = $env:MSMPI_LIB64
if (-not $msmpiLib64 -or -not (Test-Path (Join-Path $msmpiLib64 "msmpi.lib"))) {
    $defaultLib = "C:\Program Files (x86)\Microsoft SDKs\MPI\Lib\x64"
    if (Test-Path (Join-Path $defaultLib "msmpi.lib")) { $msmpiLib64 = $defaultLib } else { $msmpiLib64 = $null }
} else {
    $msmpiLib64 = $msmpiLib64.TrimEnd('\', '/')
}

$mpiexecCandidates = @("C:\Program Files\Microsoft MPI\Bin\mpiexec.exe")
if ($env:MSMPI_BIN) {
    $mpiexecCandidates = @((Join-Path $env:MSMPI_BIN "mpiexec.exe")) + $mpiexecCandidates
}
$mpiexec = Find-Tool "mpiexec" $mpiexecCandidates

Write-Host "gcc     : $(if ($gcc) { $gcc } else { 'NOT FOUND' })"
Write-Host "g++     : $(if ($gpp) { $gpp } else { 'NOT FOUND' })"
Write-Host "mpiexec : $(if ($mpiexec) { $mpiexec } else { 'NOT FOUND' })"
Write-Host "MPI inc : $(if ($msmpiInc) { $msmpiInc } else { 'NOT FOUND' })"
Write-Host "MPI lib : $(if ($msmpiLib64) { $msmpiLib64 } else { 'NOT FOUND' })"
Write-Host ""

$built = 0
$failed = 0

function Invoke-Build([string]$label, [scriptblock]$cmd) {
    Write-Host "[BUILD] $label..." -ForegroundColor Cyan
    & $cmd
    if ($LASTEXITCODE -eq 0) {
        Write-Host "[OK]    $label" -ForegroundColor Green
        $script:built++
    } else {
        Write-Host "[FAIL]  $label (exit code $LASTEXITCODE)" -ForegroundColor Red
        $script:failed++
    }
}

if ($gcc) {
    $seqSrc = Join-Path $PSScriptRoot "src\sequential_sum.c"
    $seqOut = Join-Path $binDir "sequential_sum.exe"
    Invoke-Build "sequential_sum.exe" { & $gcc -O3 -std=c11 -Wall -Wextra $seqSrc -o $seqOut }

    $ompSrc = Join-Path $PSScriptRoot "src\openmp_sum.c"
    $ompOut = Join-Path $binDir "openmp_sum.exe"
    Invoke-Build "openmp_sum.exe (OpenMP)" { & $gcc -O3 -fopenmp -std=c11 -Wall -Wextra $ompSrc -o $ompOut }
} else {
    Write-Host "[SKIP] gcc not found. Install MSYS2 UCRT64 (mingw-w64-ucrt-x86_64-gcc) to build C/OpenMP/MPI benchmarks." -ForegroundColor Yellow
}

if ($gpp) {
    $dsmSrc = Join-Path $PSScriptRoot "src\dsm_prototype.cpp"
    $dsmOut = Join-Path $binDir "dsm_prototype.exe"
    Invoke-Build "dsm_prototype.exe (C++17)" { & $gpp -O2 -std=c++17 -Wall -Wextra $dsmSrc -o $dsmOut }
} else {
    Write-Host "[SKIP] g++ not found. Install MSYS2 UCRT64 (mingw-w64-ucrt-x86_64-gcc) to build dsm_prototype." -ForegroundColor Yellow
}

if ($gcc -and $msmpiInc -and $msmpiLib64) {
    $mpiSrc = Join-Path $PSScriptRoot "src\mpi_sum.c"
    $mpiOut = Join-Path $binDir "mpi_sum.exe"
    $incArg = "-I" + ($msmpiInc -replace '\\', '/')
    $libArg = "-L" + ($msmpiLib64 -replace '\\', '/')
    Invoke-Build "mpi_sum.exe (MS-MPI via -lmsmpi)" {
        & $gcc -O3 -std=c11 -Wall -Wextra $incArg $mpiSrc $libArg -lmsmpi -o $mpiOut
    }

    $rmaSrc = Join-Path $PSScriptRoot "src\dsm_rma.c"
    if (Test-Path $rmaSrc) {
        $rmaOut = Join-Path $binDir "dsm_rma.exe"
        Invoke-Build "dsm_rma.exe (MS-MPI One-Sided RMA via -lmsmpi)" {
            & $gcc -O3 -std=c11 -Wall -Wextra $incArg $rmaSrc $libArg -lmsmpi -o $rmaOut
        }
    }
} else {
    Write-Host "[SKIP] MPI build requires gcc + Microsoft MPI SDK (mpi.h & msmpi.lib)." -ForegroundColor Yellow
}

Write-Host ""
Write-Host "Summary: built=$built, failed=$failed, output=$binDir" -ForegroundColor Cyan
if ($failed -gt 0) { exit 1 }
exit 0
