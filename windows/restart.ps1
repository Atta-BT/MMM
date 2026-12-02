# รีสตาร์ต money-bot และ Caddy (ใช้หลังแก้ .env หรืออัปเดตโค้ด)
# รันใน PowerShell (Admin):
#   powershell -ExecutionPolicy Bypass -File C:\money-bot\windows\restart.ps1
# ถ้าต้องการหยุดอย่างเดียว ให้ใส่ -StopOnly ต่อท้าย

param([switch]$StopOnly)

Stop-ScheduledTask -TaskName 'money-bot-app'   -ErrorAction SilentlyContinue
Stop-ScheduledTask -TaskName 'money-bot-caddy' -ErrorAction SilentlyContinue
taskkill /F /T /IM node.exe  2>$null | Out-Null
taskkill /F /T /IM caddy.exe 2>$null | Out-Null
Write-Host "หยุดระบบแล้ว"

if (-not $StopOnly) {
    Start-Sleep -Seconds 2
    Start-ScheduledTask -TaskName 'money-bot-app'
    Start-ScheduledTask -TaskName 'money-bot-caddy'
    Write-Host "เปิดระบบใหม่แล้ว"
}
