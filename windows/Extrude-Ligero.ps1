<#
.SYNOPSIS
    Arranca Extrude de forma nativa en Windows SIN Docker Desktop (~50 MB RAM, 0 % CPU en reposo).
.DESCRIPTION
    Usa un único proceso local de Python (`extrude serve --static viewer/dist`) que sirve tanto
    la API como el visor web en http://127.0.0.1:8765. Guarda proyectos y claves IA en
    %LOCALAPPDATA%\Extrude\proyectos.
#>
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$Port = 8765
$Url = "http://127.0.0.1:$Port"
$Python = Join-Path $Root 'pipeline\.venv\Scripts\python.exe'
$Dist = Join-Path $Root 'viewer\dist'
$JobsDir = Join-Path $env:LOCALAPPDATA 'Extrude\proyectos'

function Test-Server {
    try {
        $r = Invoke-WebRequest -Uri "$Url/api/health" -UseBasicParsing -TimeoutSec 2
        return $r.StatusCode -eq 200
    } catch {
        return $false
    }
}

function Open-AppWindow {
    $candidates = @(
        "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
        "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
        "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
        "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
        "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
    )
    $browser = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
    if ($browser) {
        return Start-Process -FilePath $browser -ArgumentList "--app=$Url", '--start-maximized' -PassThru
    }
    Start-Process $Url
    return $null
}

if (-not (Test-Path $Python)) {
    Write-Host "No se encontró el entorno Python en $Python." -ForegroundColor Red
    Write-Host "Ejecuta una vez: cd pipeline && uv sync --extra ai" -ForegroundColor Yellow
    Read-Host 'Pulsa Enter para salir'
    exit 1
}

if (-not (Test-Path (Join-Path $Dist 'index.html'))) {
    Write-Host 'Compilando el visor por primera vez (solo se hace una vez)…' -ForegroundColor Cyan
    Push-Location (Join-Path $Root 'viewer')
    try {
        npm run build
        if ($LASTEXITCODE -ne 0) { throw 'Falló la compilación del visor.' }
    } finally {
        Pop-Location
    }
}

New-Item -ItemType Directory -Force -Path $JobsDir | Out-Null

$serverProc = $null
if (-not (Test-Server)) {
    Write-Host 'Arrancando Extrude (modo ligero sin Docker)…' -ForegroundColor Cyan
    $serverProc = Start-Process -FilePath $Python `
        -ArgumentList '-m', 'extrude', 'serve', '--host', '127.0.0.1', '--port', "$Port", '--static', $Dist, '--jobs-dir', $JobsDir `
        -WorkingDirectory $Root -WindowStyle Hidden -PassThru

    $ready = $false
    for ($i = 0; $i -lt 30; $i++) {
        if (Test-Server) { $ready = $true; break }
        Start-Sleep -Milliseconds 500
    }
    if (-not $ready) {
        if ($serverProc -and -not $serverProc.HasExited) { Stop-Process -Id $serverProc.Id -Force }
        Write-Host 'Extrude no respondió a tiempo en http://127.0.0.1:8765.' -ForegroundColor Red
        Read-Host 'Pulsa Enter para salir'
        exit 1
    }
}

$started = Get-Date
$win = Open-AppWindow

if ($serverProc) {
    if ($win) {
        $win.WaitForExit()
        # Si Edge/Chrome delegó la ventana a un proceso ya abierto (<2 s), mantener el servidor vivo
        # hasta que el usuario pulse Enter en esta consola para no cortar la sesión.
        if (((Get-Date) - $started).TotalSeconds -lt 3) {
            Write-Host "Extrude abierto en $Url (~50 MB RAM, sin Docker)." -ForegroundColor Green
            Write-Host 'Cierra esta ventana o pulsa Enter cuando termines para detener el servidor.' -ForegroundColor Gray
            Read-Host | Out-Null
        }
    } else {
        Write-Host "Extrude abierto en $Url. Pulsa Enter al terminar para detener el servidor." -ForegroundColor Green
        Read-Host | Out-Null
    }
    if (-not $serverProc.HasExited) {
        Stop-Process -Id $serverProc.Id -Force -ErrorAction SilentlyContinue
    }
}
