<#
.SYNOPSIS
    Construye el paquete de escritorio nativo (PyInstaller) y el instalador Extrude-Setup.exe.
#>
param(
    [string]$Version = '1.0.1'
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$DistDesktop = Join-Path $Root 'dist-desktop'

Write-Host "==> 1/3 Compilando visor (viewer/dist)…" -ForegroundColor Cyan
Push-Location (Join-Path $Root 'viewer')
try {
    npm ci --no-audit --no-fund
    npm run build
    if ($LASTEXITCODE -ne 0) { throw 'Falló npm run build' }
} finally {
    Pop-Location
}

Write-Host "==> 2/3 Empaquetando servidor nativo con PyInstaller…" -ForegroundColor Cyan
if (Test-Path $DistDesktop) { Remove-Item -Recurse -Force $DistDesktop }
Push-Location (Join-Path $Root 'pipeline')
try {
    uv sync --extra ai --frozen
    uv run --with pyinstaller pyinstaller `
        --noconfirm `
        --onedir `
        --windowed `
        --name extrude-desktop `
        --distpath $DistDesktop `
        --collect-data pyproj `
        --collect-data shapely `
        --collect-submodules extrude `
        src/extrude/_desktop_entry.py
    if ($LASTEXITCODE -ne 0) { throw 'Falló PyInstaller' }
} finally {
    Pop-Location
}

$BundleDir = Join-Path $DistDesktop 'extrude-desktop'
Copy-Item -Recurse -Force (Join-Path $Root 'viewer\dist') (Join-Path $BundleDir 'viewer_dist')

Write-Host "==> 3/3 Generando Extrude-Setup-$Version.exe con Inno Setup…" -ForegroundColor Cyan
$iscc = @(
    "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
    "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
    (Get-Command iscc -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source)
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

if (-not $iscc) {
    throw 'No se encontró Inno Setup 6 (ISCC.exe). Instálalo desde https://jrsoftware.org/isinfo.php'
}

& $iscc "/DAppVersion=$Version" (Join-Path $Root 'windows\extrude.iss')
if ($LASTEXITCODE -ne 0) { throw 'Falló Inno Setup (ISCC.exe)' }

Write-Host "==> Instalador generado en dist-installer\Extrude-Setup-$Version.exe" -ForegroundColor Green
