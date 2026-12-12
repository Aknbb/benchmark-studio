@echo off
setlocal
title Benchmark Studio - Local Dashboard
pushd "%~dp0" || exit /b 1
echo Benchmark Studio 0.8.9 - Local Dashboard
".\app\runtime\python.exe" -I -B -m launch_dashboard
if errorlevel 1 (
    echo.
    echo See START-HERE.txt for help. Keep all extracted files together.
    pause
    popd
    exit /b 1
)
popd
exit /b 0
