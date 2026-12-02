@echo off
REM Run Caddy (HTTPS) and restart it automatically if it stops
cd /d "%~dp0"
if not exist ..\logs mkdir ..\logs

:loop
caddy.exe run --config Caddyfile --adapter caddyfile >> ..\logs\caddy.log 2>&1
echo [%date% %time%] caddy stopped, restarting in 5 seconds >> ..\logs\caddy.log
timeout /t 5 /nobreak > nul
goto loop
