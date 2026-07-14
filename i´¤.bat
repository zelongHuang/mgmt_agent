@echo off
cd /d "%~dp0"
title Diagnosis

echo ========================================
echo   Finance Agent v2.0 - Diagnosis
echo ========================================
echo.

set ALL_OK=1

if exist "node.exe" (
    echo [OK] node.exe
) else (
    echo [FAIL] node.exe missing!
    set ALL_OK=0
)

if exist "server.js" (echo [OK] server.js) else (echo [FAIL] server.js& set ALL_OK=0)
if exist "demo.html" (echo [OK] demo.html) else (echo [FAIL] demo.html& set ALL_OK=0)
if exist "lib\" (echo [OK] lib\) else (echo [FAIL] lib\& set ALL_OK=0)
if exist "db\" (echo [OK] db\) else (echo [FAIL] db\& set ALL_OK=0)

if exist "node_modules\express\index.js" (
    echo [OK] node_modules
) else (
    echo [WARN] node_modules incomplete
    echo        Run SmartScreen_Fix.bat first, then npm install
    set ALL_OK=0
)

echo.
echo Port 3000 check:
netstat -ano 2>nul | findstr ":3000.*LISTENING" >nul
if %errorlevel% equ 0 (
    echo [WARN] Port 3000 in use - cleaning...
    for /f "tokens=5" %%a in ('netstat -ano 2^>nul ^| findstr ":3000.*LISTENING"') do taskkill /F /PID %%a >nul 2>&1
    echo [OK] Port released
) else (
    echo [OK] Port 3000 free
)

echo.
echo Testing node.exe...
.\node.exe -e "console.log('OK')" >nul 2>&1
if %errorlevel% equ 0 (
    echo [OK] node.exe works
) else (
    echo [FAIL] node.exe blocked!
    echo.
    echo SOLUTIONS:
    echo 1. Double-click SmartScreen_Fix.bat
    echo 2. OR right-click node.exe -^> Properties -^> Unblock
    set ALL_OK=0
)

echo.
echo ========================================
if "%ALL_OK%"=="1" (
    echo   All checks passed!
    echo   Press any key to start server...
    pause >nul
    .\node.exe server.js
) else (
    echo   Issues found. Fix [FAIL] items above.
    echo   Then try again.
    pause
)
