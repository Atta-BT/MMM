@echo off
REM Run money-bot and restart it automatically if it stops
cd /d "%~dp0.."
set "PATH=%PATH%;C:\Program Files\nodejs"
if not exist logs mkdir logs

:loop
node --env-file=.env --disable-warning=ExperimentalWarning src\server.js >> logs\app.log 2>&1
echo [%date% %time%] app stopped, restarting in 5 seconds >> logs\app.log
timeout /t 5 /nobreak > nul
goto loop
