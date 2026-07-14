@echo off
cd /d "%~dp0"
title Finance Agent v2.0

echo.
echo ========================================
echo   Finance Agent v2.0
echo   Preparing to start...
echo ========================================
echo.

:: Kill ALL existing node.exe processes to free port 3000
taskkill /F /IM node.exe >nul 2>&1
timeout /t 2 /nobreak >nul

:: Create .env if missing
if not exist ".env" copy .env.example .env >nul 2>&1

echo   Starting server...
echo   Browser will open automatically.
echo   http://localhost:3000
echo   Close this window to stop.
echo.
echo ========================================
echo.

:: Open browser after delay
start "" /b cmd /c "ping -n 4 127.0.0.1 >nul & start http://localhost:3000"

:: Start the server
.\node.exe server.js

echo.
echo Server stopped. Press any key.
pause >nul
