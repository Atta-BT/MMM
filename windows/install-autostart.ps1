# ตั้งค่าให้ money-bot และ Caddy เปิดเองทุกครั้งที่ VPS เปิดเครื่อง
# + เปิด Firewall พอร์ต 80/443 + ตั้งสำรองข้อมูลทุกคืนตี 3
# รันใน PowerShell (Admin):
#   powershell -ExecutionPolicy Bypass -File C:\money-bot\windows\install-autostart.ps1

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Write-Host "โฟลเดอร์ระบบ: $root"

# ---- ตรวจไฟล์ที่จำเป็น ----
if (-not (Test-Path "$root\.env"))            { throw "ไม่พบไฟล์ $root\.env (ทำขั้นตั้งค่า .env ก่อน)" }
if (-not (Test-Path "$root\windows\caddy.exe")) { throw "ไม่พบ $root\windows\caddy.exe (ทำขั้นดาวน์โหลด Caddy ก่อน)" }

# ---- Firewall ----
$ruleName = 'money-bot HTTP/HTTPS'
if (-not (Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Protocol TCP -LocalPort 80,443 -Action Allow | Out-Null
    Write-Host "เปิด Firewall พอร์ต 80, 443 แล้ว"
} else {
    Write-Host "Firewall เปิดไว้อยู่แล้ว"
}

# ---- Scheduled Tasks ----
function Add-MoneyTask($name, $bat, $trigger) {
    $action    = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$bat`""
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings  = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Seconds 0) `
                 -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
    Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger `
        -Principal $principal -Settings $settings -Force | Out-Null
    Write-Host "ตั้ง task: $name"
}

Add-MoneyTask 'money-bot-app'    "$root\windows\run-app.bat"   (New-ScheduledTaskTrigger -AtStartup)
Add-MoneyTask 'money-bot-caddy'  "$root\windows\run-caddy.bat" (New-ScheduledTaskTrigger -AtStartup)
Add-MoneyTask 'money-bot-backup' "$root\windows\backup.bat"    (New-ScheduledTaskTrigger -Daily -At 3am)

# ---- เริ่มทำงานเลย ----
Start-ScheduledTask -TaskName 'money-bot-app'
Start-ScheduledTask -TaskName 'money-bot-caddy'

Write-Host ""
Write-Host "เสร็จแล้ว! รอสัก 30 วินาที แล้วดู log ได้ที่ $root\logs"
