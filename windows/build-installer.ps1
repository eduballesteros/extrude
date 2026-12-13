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

Write-Host "==> 2/4 Generando icono extrude.ico…" -ForegroundColor Cyan
if (Test-Path $DistDesktop) { Remove-Item -Recurse -Force $DistDesktop }
New-Item -ItemType Directory -Force -Path $DistDesktop | Out-Null
$IconPath = Join-Path $DistDesktop 'extrude.ico'
$PngPath = Join-Path $Root 'viewer\public\icon-192.png'
Push-Location (Join-Path $Root 'pipeline')
try {
    uv sync --extra ai --frozen
    uv run python -c "import pathlib, struct; png = pathlib.Path(r'$PngPath').read_bytes(); hdr = struct.pack('<HHHBBBBHHII', 0, 1, 1, 192, 192, 0, 0, 1, 32, len(png), 22); pathlib.Path(r'$IconPath').write_bytes(hdr + png)"

    Write-Host "==> 3/4 Empaquetando servidor nativo con PyInstaller…" -ForegroundColor Cyan
    uv run --with pyinstaller pyinstaller `
        --noconfirm `
        --onedir `
        --windowed `
        --icon $IconPath `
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

# Empaquetar dwg2dxf.exe (LibreDWG) si está disponible en GitHub Releases para abrir DWG sin instalaciones extra
try {
    $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/LibreDWG/libredwg/releases/latest' -Headers @{ 'User-Agent' = 'extrude-build' } -TimeoutSec 20
    $asset = $rel.assets | Where-Object { $_.name -match 'win64.*\.zip$' } | Select-Object -First 1
    if ($asset) {
        Write-Host "==> Empaquetando LibreDWG ($($asset.name))…" -ForegroundColor Cyan
        $zip = Join-Path $DistDesktop 'libredwg.zip'
        $tmpDwg = Join-Path $DistDesktop 'libredwg-tmp'
        Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip -TimeoutSec 60
        Expand-Archive -Path $zip -DestinationPath $tmpDwg -Force
        $binDir = Join-Path $BundleDir 'bin'
        New-Item -ItemType Directory -Force -Path $binDir | Out-Null
        Get-ChildItem -Path $tmpDwg -Recurse -Include 'dwg2dxf.exe', '*.dll' | Copy-Item -Destination $binDir -Force
        Remove-Item -Recurse -Force $zip, $tmpDwg
    }
} catch {
    Write-Warning "No se pudo descargar LibreDWG automáticamente (DXF/GLB seguirán funcionando): $_"
}

Write-Host "==> 4/4 Generando Extrude-Setup-$Version.exe con Inno Setup…" -ForegroundColor Cyan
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
