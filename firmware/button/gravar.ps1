# Grava o firmware do botão (ESP32) pelo notebook e confere a versão que subiu.
#
#   powershell -ExecutionPolicy Bypass -File firmware\button\gravar.ps1            # acha a porta sozinho
#   powershell -ExecutionPolicy Bypass -File firmware\button\gravar.ps1 -Port COM5  # porta já conhecida
#
# Precisa: arduino-cli com o core esp32:esp32 e a biblioteca "rc-switch" (sui77).
# Sem -Port: o script lista as portas, pede pra ligar o ESP no USB e pega a porta que apareceu.
# Depois de gravar, escuta a serial até 75 s esperando a linha "INFO FW=..." (firmware >= 1.1.0).

param(
  [string]$Port = "",
  [string]$Fqbn = "esp32:esp32:esp32"
)
$ErrorActionPreference = "Stop"
$sketch = $PSScriptRoot

function Get-Ports {
  [System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object -Unique
}

if (-not (Get-Command arduino-cli -ErrorAction SilentlyContinue)) {
  Write-Host "arduino-cli não encontrado. Instale: winget install ArduinoSA.CLI" -ForegroundColor Red
  exit 1
}

Write-Host "1/4 Compilando $sketch ($Fqbn)..." -ForegroundColor Cyan
arduino-cli compile --fqbn $Fqbn $sketch
if ($LASTEXITCODE -ne 0) { Write-Host "Falhou ao compilar." -ForegroundColor Red; exit 1 }

if (-not $Port) {
  $before = @(Get-Ports)
  Write-Host ""
  Write-Host "2/4 Portas agora: $($before -join ', ')" -ForegroundColor Cyan
  Read-Host "Ligue o ESP no USB do notebook e aperte Enter"
  $found = $null
  for ($i = 0; $i -lt 20 -and -not $found; $i++) {
    $new = @(Get-Ports | Where-Object { $before -notcontains $_ })
    if ($new.Count -eq 1) { $found = $new[0] }
    elseif ($new.Count -gt 1) { Write-Host "Mais de uma porta nova: $($new -join ', '). Rode de novo com -Port." -ForegroundColor Red; exit 1 }
    else { Start-Sleep -Milliseconds 500 }
  }
  if (-not $found) {
    Write-Host "Nenhuma porta nova apareceu. Confira o cabo (tem cabo USB só de carga) ou rode com -Port COMx." -ForegroundColor Red
    exit 1
  }
  $Port = $found
}
Write-Host "Porta do ESP: $Port" -ForegroundColor Green

Write-Host "3/4 Gravando..." -ForegroundColor Cyan
arduino-cli upload -p $Port --fqbn $Fqbn $sketch
if ($LASTEXITCODE -ne 0) {
  Write-Host "Falhou ao gravar. Se ficar em 'Connecting...', segure o botão BOOT do ESP até começar." -ForegroundColor Red
  exit 1
}

Write-Host "4/4 Conferindo (até 75 s)..." -ForegroundColor Cyan
$sp = New-Object System.IO.Ports.SerialPort $Port, 115200
$sp.ReadTimeout = 1000
$sp.DtrEnable = $false
$sp.RtsEnable = $false
$sp.Open()
$deadline = (Get-Date).AddSeconds(75)
$info = $null
$hb = $false
try {
  while ((Get-Date) -lt $deadline -and -not $info) {
    try { $line = $sp.ReadLine().Trim() } catch [System.TimeoutException] { continue }
    if ($line -eq "HB") { $hb = $true }
    if ($line -like "INFO *") { $info = $line }
  }
} finally {
  $sp.Close()
}
if ($info) {
  Write-Host "OK: $info" -ForegroundColor Green
  Write-Host "Agora desligue do notebook e ligue o ESP de volta no USB da Pi." -ForegroundColor Green
} elseif ($hb) {
  Write-Host "O ESP responde (HB), mas sem linha INFO: o firmware gravado é anterior ao 1.1.0." -ForegroundColor Yellow
  exit 1
} else {
  Write-Host "Nada chegou pela serial em 75 s. Aperte o botão EN/RST do ESP e rode só a conferência de novo." -ForegroundColor Red
  exit 1
}
