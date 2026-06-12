@echo off
title D365 Regression Tester - Run tests
cd /d "%~dp0"

set "TD=%~1"
if "%TD%"=="" (
  echo Drag your .testdef.json file onto this window and press Enter.
  echo Or next time: drag the file onto 3-run-tests.bat itself.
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

set "D365URL="
if exist d365-url.txt set /p D365URL=<d365-url.txt
echo %D365URL%| findstr /b /i "http" >nul
if errorlevel 1 (
  echo No valid saved D365 URL found - double-click 1-login.bat first.
  pause
  exit /b 1
)

set "CMP="
if exist d365-company.txt set /p CMP=<d365-company.txt
:askcmp
if "%CMP%"=="" set /p "CMP=Legal entity / company (e.g. USMF): "
if "%CMP%"=="" goto askcmp
>d365-company.txt echo %CMP%

echo.
echo Running tests against %D365URL% - company %CMP%
echo A browser will open so you can watch. The report opens when done.
echo.
node run.js "%TD%" --env "%D365URL%" --cmp "%CMP%" --headed
pause
