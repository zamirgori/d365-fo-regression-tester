@echo off
title D365 Regression Tester - One-time setup
cd /d "%~dp0"
echo ============================================
echo  D365 Regression Tester - one-time setup
echo ============================================
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed yet.
  echo.
  echo 1. Your browser will now open nodejs.org
  echo 2. Download the "LTS" version and run the installer
  echo    ^(keep clicking Next - defaults are fine^)
  echo 3. When it finishes, double-click setup.bat again.
  echo.
  start https://nodejs.org
  pause
  exit /b 1
)
echo Node.js found:
node --version
echo.
echo Installing Playwright (this downloads a browser, takes a few minutes)...
if not exist package.json call npm init -y >nul
call npm install playwright
if errorlevel 1 ( echo. & echo Something went wrong installing Playwright. & pause & exit /b 1 )
call npx playwright install chromium
if errorlevel 1 ( echo. & echo Something went wrong downloading the browser. & pause & exit /b 1 )
echo.
echo ============================================
echo  Setup complete!
echo  Next: double-click 1-login.bat
echo ============================================
pause
