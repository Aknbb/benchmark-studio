@echo off
setlocal
title Benchmark Studio - Dashboard Demo
pushd "%~dp0" || exit /b 1
echo Benchmark Studio 0.8.9 - Dashboard Demo
".\app\runtime\python.exe" -I -B -m launch_dashboard --demo
if errorlevel 1 (
    echo.
    echo See START-HERE.txt for help. Keep all extracted files together.
    pause
    popd
    exit /b 1
)
popd
exit /b 0
