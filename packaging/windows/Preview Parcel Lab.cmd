@echo off
setlocal
pushd "%~dp0" || exit /b 1
echo Parcel Lab - preview only, no performance measurements
echo First run downloads about 270 MB into this folder.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File ".\scripts\prepare-runtime.ps1"
if errorlevel 1 goto failed
echo.
echo   1   Conveyor Monitor - light sorting
echo   2   Parcel Sorter - light sorting
echo   3   Conveyor Monitor - handling billboards
echo   4   Parcel Sorter - handling billboards
echo   Q   Quit
echo.
choice /c 1234Q /n /m "Choose a demo [1, 2, 3, 4, Q]: "
if errorlevel 5 goto done
if not errorlevel 1 goto done
set "selected=%errorlevel%"
set "scene=parcel-lab-light"
if %selected% GEQ 3 set "scene=parcel-lab-billboards"
set "demo=conveyor-monitor"
if "%selected%"=="2" set "demo=parcel-sorter"
if "%selected%"=="4" set "demo=parcel-sorter"
echo Close the demo window when you are finished.
".\benchmark-studio.exe" open --target %demo% --scenario %scene% --gpu default
if errorlevel 1 goto failed
:done
popd
exit /b 0
:failed
echo.
echo Preview could not start. See START-HERE.txt for help.
pause
popd
exit /b 1
