@echo off
title D365 Regression Tester
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed - double-click setup.bat first.
  pause
  exit /b 1
)
echo Starting the D365 Regression Tester...
echo Your browser will open. Keep this window open while you work.
echo.
node app.js
pause
