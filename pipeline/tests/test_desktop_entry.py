"""Arranque de la app de escritorio cuando el puerto ya está ocupado."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from extrude import _desktop_entry as entry
from extrude.errors import ExtrudeError


def _port_busy(*_args: Any, **_kwargs: Any) -> Any:
    raise ExtrudeError("No se puede escuchar en 127.0.0.1:8765: ocupado.", "Ciérralo.")


@pytest.fixture
def desktop(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> list[str]:
    opened: list[str] = []
    monkeypatch.setattr(entry, "_default_jobs_dir", lambda: tmp_path / "proyectos")
    monkeypatch.setattr(entry, "create_server", _port_busy)
    monkeypatch.setattr(entry, "_open_window", lambda url: opened.append(url))
    return opened


def test_second_launch_opens_the_running_instance(
    monkeypatch: pytest.MonkeyPatch, desktop: list[str]
) -> None:
    # La comprobación rápida falla (instancia ocupada), pero la paciente sí la encuentra
    monkeypatch.setattr(entry, "_server_alive", lambda _url, timeout=1.5: False)
    monkeypatch.setattr(entry, "_existing_instance", lambda _url: True)
    entry._run()
    assert desktop == [f"http://127.0.0.1:{entry.DEFAULT_PORT}"]


def test_port_taken_by_another_program_still_reports_the_error(
    monkeypatch: pytest.MonkeyPatch, desktop: list[str]
) -> None:
    monkeypatch.setattr(entry, "_server_alive", lambda _url, timeout=1.5: False)
    monkeypatch.setattr(entry, "_existing_instance", lambda _url: False)
    with pytest.raises(ExtrudeError):
        entry._run()
    assert desktop == []


def test_existing_instance_waits_for_a_busy_server(monkeypatch: pytest.MonkeyPatch) -> None:
    answers = iter([False, False, True])
    monkeypatch.setattr(entry, "_server_alive", lambda _url, timeout=1.5: next(answers))
    monkeypatch.setattr(entry.time, "sleep", lambda _s: None)
    assert entry._existing_instance("http://127.0.0.1:1", wait_s=60)


def test_bundled_node_tools_are_used(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, desktop: list[str]
) -> None:
    # El instalador incluye tools/ (gltf-transform) junto a node.exe en bin/
    (tmp_path / "tools" / "node_modules").mkdir(parents=True)
    monkeypatch.setattr(entry, "_bundle_root", lambda: tmp_path)
    monkeypatch.delenv(entry.TOOLS_DIR_ENV, raising=False)
    monkeypatch.setattr(entry, "_server_alive", lambda _url, timeout=1.5: False)
    monkeypatch.setattr(entry, "_existing_instance", lambda _url: True)
    entry._run()
    assert entry.os.environ[entry.TOOLS_DIR_ENV] == str(tmp_path / "tools")
