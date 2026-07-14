@echo off
cd /d "%~dp0"
title SmartScreen Unblock

echo ========================================
echo   Unblocking node.exe
echo ========================================
echo.

:: Method 1: Use PowerShell to unblock
powershell -Command "Unblock-File -Path '.\node.exe'" 2>nul
if %errorlevel% equ 0 (
    echo [OK] node.exe unblocked via PowerShell
) else (
    echo [WARN] PowerShell unblock failed
    echo [*] Trying alternate method...
)

:: Method 2: Delete Zone.Identifier alternate data stream
if exist "node.exe:Zone.Identifier" (
    del "node.exe:Zone.Identifier" >nul 2>&1
    echo [OK] Zone.Identifier removed
)

:: Verify
echo.
echo Testing node.exe...
.\node.exe -e "console.log('v'+process.versions.node)" 2>nul
if %errorlevel% equ 0 (
    echo.
    echo ========================================
    echo   SUCCESS! node.exe is now unblocked.
    echo   You can now run start.bat
    echo ========================================
) else (
    echo.
    echo ========================================
    echo   STILL BLOCKED. Manual steps:
    echo   1. Right-click node.exe
    echo   2. Select Properties
    echo   3. Check "Unblock" checkbox
    echo   4. Click OK
    echo ========================================
)

echo.
pause
