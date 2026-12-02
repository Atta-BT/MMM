# ติดตั้ง Tesseract OCR + ภาษาไทย สำหรับฟีเจอร์อ่านสลิป (PLAN 3.4)
# รันใน PowerShell (Admin):
#   powershell -ExecutionPolicy Bypass -File C:\money-bot\windows\install-tesseract.ps1
#
# - ตัวติดตั้งจาก UB Mannheim (ตัวที่ Tesseract แนะนำสำหรับ Windows) ติดตั้งที่ C:\Program Files\Tesseract-OCR
# - ไฟล์ภาษาไทย tha.traineddata จาก github.com/tesseract-ocr/tessdata
# - รันซ้ำได้: ข้ามขั้นที่ทำไปแล้ว

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$version   = '5.4.0.20240606'
$installer = "https://github.com/UB-Mannheim/tesseract/releases/download/v$version/tesseract-ocr-w64-setup-$version.exe"
$thaUrl    = 'https://github.com/tesseract-ocr/tessdata/raw/main/tha.traineddata'
$dir       = 'C:\Program Files\Tesseract-OCR'
$exe       = Join-Path $dir 'tesseract.exe'

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Write-Host 'ต้องรันด้วยสิทธิ์ Administrator' -ForegroundColor Red; exit 1 }

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$ProgressPreference = 'SilentlyContinue'  # ให้ Invoke-WebRequest ดาวน์โหลดเร็วขึ้น

# 1) ติดตั้ง Tesseract
if (Test-Path $exe) {
    Write-Host "มี Tesseract อยู่แล้ว: $exe"
} else {
    $setup = Join-Path $env:TEMP "tesseract-setup-$version.exe"
    Write-Host "กำลังดาวน์โหลดตัวติดตั้ง Tesseract $version ..."
    Invoke-WebRequest -Uri $installer -OutFile $setup -UseBasicParsing

    $sig = Get-AuthenticodeSignature $setup
    if ($sig.SignerCertificate.Subject -notmatch 'Mannheim') {
        Remove-Item $setup -Force
        Write-Host "ลายเซ็นไฟล์ไม่ใช่ของ Universitat Mannheim: $($sig.SignerCertificate.Subject)" -ForegroundColor Red
        exit 1
    }

    Write-Host 'กำลังติดตั้ง (แบบเงียบ) ...'
    $p = Start-Process -FilePath $setup -ArgumentList '/S' -Wait -PassThru
    Remove-Item $setup -Force
    if ($p.ExitCode -ne 0 -or -not (Test-Path $exe)) {
        Write-Host "ติดตั้งไม่สำเร็จ (exit $($p.ExitCode))" -ForegroundColor Red
        exit 1
    }
}

# 2) ไฟล์ภาษาไทย
$tha = Join-Path $dir 'tessdata\tha.traineddata'
if (Test-Path $tha) {
    Write-Host 'มีไฟล์ภาษาไทยอยู่แล้ว'
} else {
    Write-Host 'กำลังดาวน์โหลดไฟล์ภาษาไทย ...'
    Invoke-WebRequest -Uri $thaUrl -OutFile $tha -UseBasicParsing
}

# 3) ตรวจผล
& $exe --version | Select-Object -First 1
$langs = & $exe --list-langs 2>&1 | Out-String
if ($langs -match '(?m)^tha\s*$' -and $langs -match '(?m)^eng\s*$') {
    Write-Host 'พร้อมแล้ว: tesseract มีภาษา tha + eng' -ForegroundColor Green
    Write-Host 'ไม่ต้องรีสตาร์ต money-bot (เรียกใช้ตอนมีรูปเข้ามา)'
} else {
    Write-Host "ภาษาไม่ครบ:`n$langs" -ForegroundColor Red
    exit 1
}
