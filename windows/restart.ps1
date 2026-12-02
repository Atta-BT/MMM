# รีสตาร์ต money-bot และ Caddy (ใช้หลังแก้ .env หรืออัปเดตโค้ด)
# รันใน PowerShell (Admin):
#   powershell -ExecutionPolicy Bypass -File C:\money-bot\windows\restart.ps1
# ตัวเลือก:
#   -StopOnly  หยุดอย่างเดียว ไม่เปิดใหม่
#   -DryRun    แสดงว่าจะหยุดโปรเซสไหนบ้าง โดยไม่หยุดจริง
#
# หยุดเฉพาะโปรเซสของ money-bot เท่านั้น:
#   - ลูป run-app.bat / run-caddy.bat และทุกโปรเซสที่ลูปนั้นเปิด (node, caddy)
#   - โปรเซสที่ยังจองพอร์ตของแอปอยู่ (PORT ใน .env ค่าเริ่มต้น 3000)
#   - caddy.exe ในโฟลเดอร์ windows นี้
# ไม่ปิด node.exe ตัวอื่นในเครื่อง (เช่น VS Code, Claude Code)

param([switch]$StopOnly, [switch]$DryRun)

$root     = Split-Path -Parent $PSScriptRoot
$caddyExe = Join-Path $PSScriptRoot 'caddy.exe'

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin -and -not $DryRun) {
    Write-Host "ต้องรันด้วยสิทธิ์ Admin (คลิกขวา PowerShell > Run as administrator)" -ForegroundColor Red
    exit 1
}

# พอร์ตของแอป: อ่านจาก .env ถ้ามี
$port = 3000
$envFile = Join-Path $root '.env'
if (Test-Path $envFile) {
    $line = Get-Content $envFile -Encoding UTF8 | Where-Object { $_ -match '^\s*PORT\s*=\s*(\d+)' } | Select-Object -First 1
    if ($line -match '(\d+)') { $port = [int]$Matches[1] }
}

function Get-MoneyBotProcesses {
    $all = Get-CimInstance Win32_Process
    $ids = New-Object System.Collections.Generic.HashSet[int]

    # ลูปที่ Scheduled Task เปิดไว้
    $all | Where-Object {
        $_.Name -eq 'cmd.exe' -and ([string]$_.CommandLine) -match 'run-(app|caddy)\.bat'
    } | ForEach-Object { [void]$ids.Add([int]$_.ProcessId) }

    # โปรเซสที่จองพอร์ตของแอป (เช่น เปิดแอปเองด้วยมือ)
    Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
        ForEach-Object { if ($_.OwningProcess -gt 0) { [void]$ids.Add([int]$_.OwningProcess) } }

    # Caddy ของโฟลเดอร์นี้
    $all | Where-Object { $_.Name -eq 'caddy.exe' -and $_.ExecutablePath -eq $caddyExe } |
        ForEach-Object { [void]$ids.Add([int]$_.ProcessId) }

    $all | Where-Object { $ids.Contains([int]$_.ProcessId) }
}

$targets = @(Get-MoneyBotProcesses)

if ($DryRun) {
    if (-not $targets.Count) { Write-Host "ไม่พบโปรเซสของ money-bot ที่กำลังทำงาน"; exit 0 }
    Write-Host "จะหยุดโปรเซสเหล่านี้ (รวมโปรเซสลูกของแต่ละตัว):"
    $targets | ForEach-Object { Write-Host ("  [{0}] {1}  {2}" -f $_.ProcessId, $_.Name, $_.CommandLine) }
    exit 0
}

Stop-ScheduledTask -TaskName 'money-bot-app'   -ErrorAction SilentlyContinue
Stop-ScheduledTask -TaskName 'money-bot-caddy' -ErrorAction SilentlyContinue

# /T = ปิดโปรเซสลูกด้วย (ลูป .bat → node / caddy)
foreach ($p in @(Get-MoneyBotProcesses)) {
    taskkill /F /T /PID $p.ProcessId 2>$null | Out-Null
}

# รอให้พอร์ตว่างก่อนเปิดใหม่ (ไม่เกิน 10 วินาที)
for ($i = 0; $i -lt 20; $i++) {
    if (-not (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 500
}
Write-Host "หยุดระบบแล้ว"

if (-not $StopOnly) {
    Start-ScheduledTask -TaskName 'money-bot-app'
    Start-ScheduledTask -TaskName 'money-bot-caddy'
    Write-Host "เปิดระบบใหม่แล้ว"
}
