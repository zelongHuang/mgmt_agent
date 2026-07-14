@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set PORT=3002
echo 正在启动财务智能体修复版...
echo 地址: http://127.0.0.1:%PORT%
echo.
echo 请保持本窗口不要关闭；关闭窗口会停止服务。
echo.
".\node.exe" server.js
pause
