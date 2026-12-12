@echo off
setlocal
pushd "%~dp0" || exit /b 1
echo Benchmark Studio - Parcel Lab
echo First run downloads about 270 MB into this folder.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File ".\scripts\prepare-runtime.ps1"
if errorlevel 1 (
    echo.
    echo Setup failed. See START-HERE.txt for help.
    pause
    popd
    exit /b 1
)
start "" ".\BenchmarkStudio.App.exe"
popd
