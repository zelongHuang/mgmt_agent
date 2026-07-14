@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ========================================
echo   财务智能体 v2.0 - 启动器
echo ========================================
echo.

REM 检查 3001 端口是否已被占用
set PORT_FREE=1
for /f "tokens=5" %%a in ('netstat -ano 2^>nul ^| findstr /i ":3001 "') do set PORT_FREE=0

if "%PORT_FREE%"=="1" (
    echo [1/2] 正在启动服务 (端口 3001)...
    start "" /min node.exe server.js
    echo       等待服务就绪...
    timeout /t 5 >nul
) else (
    echo [1/2] 服务已在运行 (端口 3001 被占用)，跳过启动
)

echo [2/2] 正在打开浏览器...
start "" http://127.0.0.1:3001

echo.
echo 已打开 http://127.0.0.1:3001
echo 若浏览器显示"服务器连接失败"，请确认本窗口未关闭（服务在后台运行）。
echo 外网访问地址见《访问地址与维护说明.txt》
echo.
pause
