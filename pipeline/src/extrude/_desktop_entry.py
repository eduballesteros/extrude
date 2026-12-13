"""Punto de entrada de la aplicación de escritorio nativa (empaquetada con PyInstaller).

Sirve el visor compilado (`viewer/dist`) y la API local en `http://127.0.0.1:8765`, abre una
ventana limpia de Edge/Chrome en modo aplicación (`--app=...`) y guarda proyectos y claves IA en
`%LOCALAPPDATA%/Extrude/proyectos` (Windows) o `~/.local/share/extrude/proyectos`.
"""

from __future__ import annotations

import contextlib
import os
import shutil
import subprocess
import sys
import threading
import time
import traceback
import urllib.request
import webbrowser
from pathlib import Path

from extrude.ai_planner import AiService, default_providers
from extrude.errors import ExtrudeError
from extrude.image_gen import ImageService, default_image_providers
from extrude.local_env import load_env_file
from extrude.node_tools import TOOLS_DIR_ENV
from extrude.server import DEFAULT_PORT, create_server

BROWSER_CANDIDATES = (
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
)


def _bundle_root() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parents[3]


def _default_jobs_dir() -> Path:
    local_app = os.environ.get("LOCALAPPDATA")
    if local_app:
        return Path(local_app) / "Extrude" / "proyectos"
    return Path.home() / ".local" / "share" / "extrude" / "proyectos"


def _static_dir(root: Path) -> Path:
    for candidate in (
        root / "viewer_dist",
        root / "_internal" / "viewer_dist",
        root / "viewer" / "dist",
    ):
        if (candidate / "index.html").is_file():
            return candidate
    return root / "viewer_dist"


def _server_alive(url: str, timeout: float = 1.5) -> bool:
    try:
        with urllib.request.urlopen(f"{url}/api/health", timeout=timeout) as resp:  # noqa: S310
            return int(resp.status) == 200
    except Exception:
        return False


def _existing_instance(url: str, wait_s: float = 10.0) -> bool:
    """¿Responde ya un Extrude en `url`? Paciente: una instancia ocupada (convirtiendo un plano)
    o aún arrancando puede tardar varios segundos en contestar a /api/health."""
    deadline = time.monotonic() + wait_s
    while True:
        if _server_alive(url, timeout=3.0):
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.5)


def _open_window(url: str) -> subprocess.Popen[bytes] | None:
    local_chrome = (
        Path(os.environ["LOCALAPPDATA"]) / "Google" / "Chrome" / "Application" / "chrome.exe"
        if "LOCALAPPDATA" in os.environ
        else None
    )
    candidates = [*BROWSER_CANDIDATES, *([str(local_chrome)] if local_chrome else [])]
    for path in candidates:
        if Path(path).is_file():
            return subprocess.Popen([path, f"--app={url}", "--start-maximized"])
    edge = shutil.which("msedge") or shutil.which("chrome")
    if edge:
        return subprocess.Popen([edge, f"--app={url}", "--start-maximized"])
    webbrowser.open(url)
    return None


def _show_error(message: str) -> None:
    if sys.platform == "win32":
        with contextlib.suppress(Exception):
            import ctypes

            ctypes.windll.user32.MessageBoxW(0, message, "Extrude — Error al iniciar", 0x10)
            return
    sys.stderr.write(f"Extrude: {message}\n")


def _run() -> None:
    root = _bundle_root()
    port = DEFAULT_PORT
    url = f"http://127.0.0.1:{port}"

    # Si ya hay una instancia de Extrude en marcha, solo abre la ventana
    if _server_alive(url):
        _open_window(url)
        return

    # Añadir bin/ empaquetado (dwg2dxf.exe, node.exe) al PATH del proceso
    bundled_bin = root / "bin"
    if bundled_bin.is_dir():
        os.environ["PATH"] = str(bundled_bin) + os.pathsep + os.environ.get("PATH", "")
    # tools/ empaquetado (gltf-transform): comprime y lee GLB comprimidos con el node.exe de bin/
    bundled_tools = root / "tools"
    if (bundled_tools / "node_modules").is_dir():
        os.environ.setdefault(TOOLS_DIR_ENV, str(bundled_tools))

    jobs_dir = _default_jobs_dir()
    jobs_dir.mkdir(parents=True, exist_ok=True)
    env_file = jobs_dir / ".env"
    if env_file.is_file():
        load_env_file(env_file)

    static = _static_dir(root)
    try:
        server = create_server(
            "127.0.0.1",
            port,
            jobs_dir=jobs_dir,
            ai=AiService(default_providers()),
            images=ImageService(jobs_dir / "_images", default_image_providers()),
            static_dir=static if static.is_dir() else None,
            env_file=env_file,
        )
    except ExtrudeError:
        # Puerto ocupado: si es otra instancia de Extrude (abierta dos veces, ocupada o aún
        # arrancando), basta con abrir su ventana. Si no lo es, se muestra el error original.
        if _existing_instance(url):
            _open_window(url)
            return
        raise
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    for _ in range(30):
        if _server_alive(url):
            break
        time.sleep(0.1)

    started = time.monotonic()
    proc = _open_window(url)
    try:
        if proc is not None:
            proc.wait()
            # Si el navegador delegó la ventana a un proceso ya abierto (<3 s), mantenemos el
            # servidor activo hasta que el usuario cierre el proceso o la sesión.
            if time.monotonic() - started < 3.0:
                thread.join()
        else:
            thread.join()
    except KeyboardInterrupt:
        pass
    finally:
        server.shutdown()
        server.server_close()


def main() -> None:
    try:
        _run()
    except Exception as exc:
        log_path = _default_jobs_dir().parent / "desktop.log"
        try:
            log_path.parent.mkdir(parents=True, exist_ok=True)
            log_path.write_text(traceback.format_exc(), encoding="utf-8")
        except OSError:
            pass
        _show_error(f"No se pudo iniciar Extrude:\n\n{exc}\n\nRegistro guardado en:\n{log_path}")
        raise SystemExit(1) from exc


if __name__ == "__main__":
    main()
