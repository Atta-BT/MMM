@echo off
REM Run money-bot and restart it automatically if it stops
REM The app writes logs\app.log itself (rotates at 5 MB, keeps 5 files: app.log, app.1.log ...)
REM logs\app-console.log only catches output that bypasses the logger (e.g. node fatal errors)
cd /d "%~dp0.."
set "PATH=%PATH%;C:\Program Files\nodejs"
set "LOG_FILE=logs\app.log"
if not exist logs mkdir logs

:loop
node --env-file=.env --disable-warning=ExperimentalWarning src\server.js >> logs\app-console.log 2>&1
echo [%date% %time%] app stopped, restarting in 5 seconds >> logs\app.log
timeout /t 5 /nobreak > nul
goto loop
