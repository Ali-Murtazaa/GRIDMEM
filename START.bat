@echo off
title DSM · OpenMP · MPI — PDC CCP Research Workbench
cd /d "%~dp0"

set "URL=http://localhost:3080"

where node >nul 2>&1
if errorlevel 1 (
    echo ERROR: Node.js was not found on PATH.
    echo Install Node.js or add its installation directory to PATH, then try again.
    pause
    exit /b 1
)

powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -Uri '%URL%/api/health' -TimeoutSec 2 | Out-Null; exit 0 } catch { exit 1 }" >nul 2>&1
if not errorlevel 1 (
    echo GRIDMEM is already running at %URL%
    start "" "%URL%"
    exit /b 0
)

echo Starting GRIDMEM at %URL% ...
start "GRIDMEM Server" node server/server.mjs

set "READY="
for /l %%i in (1,1,30) do (
    powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -Uri '%URL%/api/health' -TimeoutSec 2 | Out-Null; exit 0 } catch { exit 1 }" >nul 2>&1
    if not errorlevel 1 (
        set "READY=1"
        goto ready
    )
    timeout /t 1 /nobreak >nul
)

:ready
if not defined READY (
    echo ERROR: The server did not start within 30 seconds.
    echo Check the GRIDMEM Server window for Node.js or port 3080 errors.
    pause
    exit /b 1
)

start "" "%URL%"
exit /b 0
  