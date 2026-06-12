@echo off
title D365 Regression Tester - Check plan (no browser)
cd /d "%~dp0"

set "TD=%~1"
if "%TD%"=="" (
  echo Drag your .testdef.json file onto this window and press Enter.
  echo Or next time: drag the file onto 2-check-plan.bat itself.
  echo.
  set /p "TD=File: "
)
set "TD=%TD:"=%"
if not exist "%TD%" (
  echo.
  echo Cannot find that file: "%TD%"
  pause
  exit /b 1
)
node run.js "%TD%" --dry-run
pause
