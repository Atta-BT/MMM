@echo off
REM Back up the database to the backups folder (keeps 30 days)
cd /d "%~dp0.."
set "PATH=%PATH%;C:\Program Files\nodejs"
if not exist logs mkdir logs
node --disable-warning=ExperimentalWarning scripts\backup.js >> logs\backup.log 2>&1
