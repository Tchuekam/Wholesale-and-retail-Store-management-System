@echo off
title MAGIDA Store Hub
cd /d "%~dp0backend"

echo ===================================================
echo   MAGIDA — Starting Store Hub...
echo ===================================================

:: Start backend Node server
start "Magida Server" node server.js

:: Wait 2 seconds and open default browser to Store
timeout /t 2 /nobreak >nul
start http://localhost:4000

echo Magida Store Hub is running.
echo You can close this window at any time.
