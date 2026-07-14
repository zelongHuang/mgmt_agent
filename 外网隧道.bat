@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ========================================
echo   财务智能体外网隧道 (serveo 自动重连)
echo ========================================
echo 说明: serveo 免费隧道会不定时断开，本脚本自动重连。
echo 每次重连公网地址会变，新地址会写入 tunnel_url.txt
echo 局域网/本机访问无需此隧道，直接用 http://127.0.0.1:3001
echo ========================================
echo.

:loop
echo [%date% %time%] 正在建立隧道 -> localhost:3001 ...
ssh -T -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ServerAliveInterval=20 -o ServerAliveCountMax=3 -R 80:localhost:3001 serveo.net > tunnel_url.txt 2>&1
echo [%date% %time%] 隧道断开，3 秒后重连...
timeout /t 3 >nul
goto loop
