@echo off
title D365 Regression Tester - Sign in
cd /d "%~dp0"

set "D365URL="
if exist d365-url.txt set /p D365URL=<d365-url.txt
rem self-heal: ignore saved value unless it looks like a URL
echo %D365URL%| findstr /b /i "http" >nul || set "D365URL="

:askurl
if "%D365URL%"=="" (
  echo Paste your D365 environment URL and press Enter.
  echo Example: https://acme-sandbox.sandbox.operations.dynamics.com
  echo.
  set /p "D365URL=URL: "
)
echo %D365URL%| findstr /b /i "http" >nul
if errorlevel 1 (
  echo.
  echo That doesn't look like a URL - it should start with https://
  echo Please try again.
  echo.
  set "D365URL="
  goto askurl
)
>d365-url.txt echo %D365URL%

echo.
echo A browser window will open - sign in to D365 as usual, including MFA.
echo This window will confirm when your session is saved.
echo.
node run.js --login --env "%D365URL%"
pause
