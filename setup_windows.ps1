# setup_windows.ps1
# One-shot Windows setup script for GRIDMEM.
# Checks for Node.js, MSYS2 UCRT64 (gcc, g++, libgomp), and Microsoft MPI
# (Runtime + SDK), installs anything missing, and compiles all 5 native C/C++
# executables via cpp/build_windows.ps1.
#
# Run:
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\setup_windows.ps1
#
# Dry-run (check only, do not install or build):
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\setup_windows.ps1 -CheckOnly

param(
    [switch]$CheckOnly
)

$ErrorActionPreference = "Stop"

Write-Host "=== GRIDMEM Windows Setup ===" -ForegroundColor Cyan

function Has-Winget {
    return [bool](Get-Command winget -ErrorAction SilentlyContinue)
}

function Install-WingetPkg([string]$id, [string]$label) {
    if (-not (Has-Winget)) {
        throw "winget not found. Please install '$label' manually."
    }
    Write-Host "[INSTALL] $label ($id)..." -ForegroundColor Yellow
    winget install --id $id -e --accept-source-agreements --accept-package-agreements
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to install $label ($id) (exit code $LASTEXITCODE)."
    }
    Write-Host "[OK]      Installed $label" -ForegroundColor Green
}

# 1. Node.js LTS
$hasNode = [bool](Get-Command node -ErrorAction SilentlyContinue) -or (Test-Path "C:\Program Files\nodejs\node.exe")
if ($hasNode) {
    Write-Host "[OK]      Node.js found" -ForegroundColor Green
} elseif ($CheckOnly) {
    Write-Host "[MISSING] Node.js LTS (OpenJS.NodeJS.LTS)" -ForegroundColor Yellow
} else {
    Install-WingetPkg "OpenJS.NodeJS.LTS" "Node.js LTS"
}

# 2. Microsoft MPI Runtime
$hasMsmpiRuntime = [bool](Get-Command mpiexec -ErrorAction SilentlyContinue) -or (Test-Path "C:\Program Files\Microsoft MPI\Bin\mpiexec.exe")
if ($hasMsmpiRuntime) {
    Write-Host "[OK]      Microsoft MPI Runtime (mpiexec.exe) found" -ForegroundColor Green
} elseif ($CheckOnly) {
    Write-Host "[MISSING] Microsoft MPI Runtime (Microsoft.msmpi)" -ForegroundColor Yellow
} else {
    Install-WingetPkg "Microsoft.msmpi" "Microsoft MPI Runtime"
}

# 3. Microsoft MPI SDK
$hasMsmpiSdk = (Test-Path "C:\Program Files (x86)\Microsoft SDKs\MPI\Include\mpi.h") -and
               (Test-Path "C:\Program Files (x86)\Microsoft SDKs\MPI\Lib\x64\msmpi.lib")
if ($hasMsmpiSdk) {
    Write-Host "[OK]      Microsoft MPI SDK (mpi.h & msmpi.lib) found" -ForegroundColor Green
} elseif ($CheckOnly) {
    Write-Host "[MISSING] Microsoft MPI SDK (Microsoft.msmpisdk)" -ForegroundColor Yellow
} else {
    Install-WingetPkg "Microsoft.msmpisdk" "Microsoft MPI SDK"
}

# 4. MSYS2 + UCRT64 GCC/G++ + libgomp (OpenMP)
$msysBash = "C:\msys64\usr\bin\bash.exe"
$hasMsys = Test-Path $msysBash
if ($hasMsys) {
    Write-Host "[OK]      MSYS2 found ($msysBash)" -ForegroundColor Green
} elseif ($CheckOnly) {
    Write-Host "[MISSING] MSYS2 (MSYS2.MSYS2)" -ForegroundColor Yellow
} else {
    Install-WingetPkg "MSYS2.MSYS2" "MSYS2"
    $hasMsys = Test-Path $msysBash
}

$hasGcc = Test-Path "C:\msys64\ucrt64\bin\gcc.exe"
$hasGpp = Test-Path "C:\msys64\ucrt64\bin\g++.exe"
$hasGomp = Test-Path "C:\msys64\ucrt64\bin\libgomp-1.dll"
if ($hasGcc -and $hasGpp -and $hasGomp) {
    Write-Host "[OK]      MSYS2 UCRT64 GCC/G++ + libgomp (OpenMP) found" -ForegroundColor Green
} elseif ($CheckOnly) {
    Write-Host "[MISSING] MSYS2 UCRT64 packages (mingw-w64-ucrt-x86_64-gcc, mingw-w64-ucrt-x86_64-libgomp)" -ForegroundColor Yellow
} elseif ($hasMsys) {
    Write-Host "[INSTALL] MSYS2 UCRT64 GCC/G++ + libgomp (OpenMP)..." -ForegroundColor Yellow
    & $msysBash -lc "pacman-key --init && pacman-key --populate msys2 && pacman -S --noconfirm --needed mingw-w64-ucrt-x86_64-gcc mingw-w64-ucrt-x86_64-libgomp"
    if ($LASTEXITCODE -ne 0) {
        throw "MSYS2 pacman install failed (exit code $LASTEXITCODE)."
    }
    Write-Host "[OK]      Installed UCRT64 GCC/G++ + libgomp" -ForegroundColor Green
}

if ($CheckOnly) {
    Write-Host ""
    Write-Host "Check-only mode complete. Re-run without -CheckOnly to install missing items and build." -ForegroundColor Cyan
    exit 0
}

# 5. Build all native C/C++ executables
Write-Host ""
& (Join-Path $PSScriptRoot "cpp\build_windows.ps1")
if ($LASTEXITCODE -ne 0) {
    throw "Native build failed (exit code $LASTEXITCODE)."
}

Write-Host ""
Write-Host "Setup complete! Start GRIDMEM with:" -ForegroundColor Green
Write-Host "  node server/server.mjs" -ForegroundColor White
Write-Host "  (or double-click START.bat)" -ForegroundColor White
Write-Host "Then open http://localhost:3080" -ForegroundColor White
