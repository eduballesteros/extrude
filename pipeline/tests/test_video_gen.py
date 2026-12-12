"""Generación de vídeo con Veo: contrato HTTP con el proveedor simulado y el adaptador real de
la Gemini API contra un servidor local que imita `predictLongRunning`, la operación y la
descarga. Sin red ni llamadas facturables."""

from __future__ import annotations

import base64
import json
import threading
import time
import urllib.request
from collections.abc import Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
from test_server_async import call

from extrude.ai_providers import ProviderError
from extrude.image_gen import ImageService, SimulatedImageProvider, encode_png
from extrude.server import create_server
from extrude.video_gen import (
    FIDELITY_NOTE,
    Frame,
    GeminiVeoProvider,
    SimulatedVideoProvider,
    VideoError,
    VideoPlan,
    VideoService,
    encode_test_mp4,
    mp4_info,
)

KEY = "AIza-test-SECRET-KEY"
WIDE = encode_png(64, 36, bytes([180, 190, 200]) * (64 * 36))
TALL = encode_png(36, 64, bytes([90, 120, 60]) * (36 * 64))
START = {"data": base64.b64encode(WIDE).decode()}
VIDEO = encode_test_mp4(64, 36, 4, 4, bytes(32))


def frame(role: str = "start", data: bytes = WIDE) -> Frame:
    return Frame(role, "image/png", data, 64, 36)


def test_test_video_is_a_real_mp4_with_its_size_and_duration() -> None:
    assert mp4_info(VIDEO) == (64, 36, 4.0)
    assert VIDEO[4:8] == b"ftyp" and b"avcC" in VIDEO and b"mdat" in VIDEO
    assert mp4_info(encode_test_mp4(36, 64, 8, 2, bytes(32))) == (36, 64, 8.0)
    with pytest.raises(VideoError):
        mp4_info(b"no es un video")


# --- Flujo HTTP completo con el proveedor simulado ---------------------------------------------


@pytest.fixture
def service(tmp_path: Path) -> VideoService:
    simulated = SimulatedVideoProvider()
    simulated.delay_s = 0.3
    simulated.fps = 2
    return VideoService(tmp_path / "videos", {"simulated": simulated})


@pytest.fixture
def server(tmp_path: Path, service: VideoService) -> Iterator[str]:
    srv = create_server("127.0.0.1", 0, jobs_dir=tmp_path / "jobs", max_mb=5, videos=service)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()
    srv.server_close()


def post(url: str, body: Any) -> tuple[int, Any]:
    result: tuple[int, Any] = call(
        url, json.dumps(body).encode(), {"Content-Type": "application/json"}
    )
    return result


def wait(base: str, status: str) -> dict[str, Any]:
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        code, job = call(base + status)
        assert code == 200, job
        if job["state"] not in ("pending", "running"):
            return dict(job)
        time.sleep(0.05)
    raise AssertionError("la generación no terminó")


def request(**changes: Any) -> dict[str, Any]:
    return {
        "provider": "simulated",
        "model": "prueba-local",
        "prompt": "Atardecer con gente paseando junto al edificio",
        "startFrame": START,
        "durationSeconds": 4,
        "requestId": "vid-0001-abcdef",
        **changes,
    }


def test_providers_generate_and_download(server: str, tmp_path: Path) -> None:
    code, info = call(f"{server}/api/videos/providers")
    assert code == 200 and info["fidelityNote"] == FIDELITY_NOTE
    assert info["providers"][0]["simulated"] and info["providers"][0]["available"]
    assert info["durations"] == [4, 6, 8] and info["defaultDuration"] == 6
    assert info["limits"]["maxFrames"] == 2 and info["aspectRatios"] == ["16:9", "9:16"]
    assert KEY not in json.dumps(info)

    code, job = post(f"{server}/api/videos/generate", request())
    assert code == 202 and job["state"] in ("pending", "running")
    assert job["status"] == f"/api/videos/jobs/{job['id']}"
    assert job["requested"] == {
        "mode": "animate",
        "durationSeconds": 4,
        "aspectRatio": "16:9",
        "note": None,
        "frames": 1,
    }
    done = wait(server, job["status"])
    assert done["state"] == "done", done
    result = done["result"]
    assert (result["width"], result["height"], result["durationSeconds"]) == (64, 36, 4.0)
    assert result["simulated"] is True and result["mime"] == "video/mp4"

    with urllib.request.urlopen(server + result["file"]) as resp:  # noqa: S310
        assert resp.headers["Content-Type"] == "video/mp4"
        data = resp.read()
    assert len(data) == result["bytes"] and mp4_info(data) == (64, 36, 4.0)
    # El registro no guarda el prompt ni los fotogramas
    log = (tmp_path / "videos" / "log.jsonl").read_text(encoding="utf-8")
    assert "Atardecer" not in log and '"mode": "animate"' in log and "iVBOR" not in log


def test_two_frames_make_an_eight_second_transition(server: str) -> None:
    tall = {"data": base64.b64encode(TALL).decode()}
    code, job = post(
        f"{server}/api/videos/generate",
        request(startFrame=tall, endFrame=tall, durationSeconds=6, requestId="vid-trans-0001"),
    )
    assert code == 202
    requested = job["requested"]
    assert requested["mode"] == "transition" and requested["frames"] == 2
    assert requested["durationSeconds"] == 8 and "8 s" in requested["note"]
    assert requested["aspectRatio"] == "9:16"  # deducido del fotograma inicial (vertical)
    done = wait(server, job["status"])
    assert (done["result"]["width"], done["result"]["height"]) == (36, 64)


def test_double_click_does_not_duplicate_the_request(server: str, tmp_path: Path) -> None:
    first = post(f"{server}/api/videos/generate", request())[1]
    second = post(f"{server}/api/videos/generate", request())[1]
    assert first["id"] == second["id"]
    wait(server, first["status"])
    again = post(f"{server}/api/videos/generate", request())[1]
    assert again["id"] == first["id"] and again["state"] == "done"
    assert len((tmp_path / "videos" / "log.jsonl").read_text().splitlines()) == 1
    retry = post(f"{server}/api/videos/generate", request(requestId="vid-0002-abcdef"))[1]
    assert retry["id"] != first["id"]


def test_cancel_discards_the_result(server: str) -> None:
    job = post(f"{server}/api/videos/generate", request(requestId="vid-cancel-0001"))[1]
    code, cancelled = post(f"{server}/api/videos/jobs/{job['id']}/cancel", {})
    assert code == 200 and cancelled["state"] == "cancelled"
    time.sleep(0.6)
    assert call(f"{server}/api/videos/jobs/{job['id']}")[1]["state"] == "cancelled"
    assert call(f"{server}/api/videos/jobs/{job['id']}/file")[0] == 404


@pytest.mark.parametrize(
    ("changes", "status", "kind"),
    [
        ({"startFrame": None}, 400, "no_frames"),
        ({"prompt": "x" * 2001}, 400, "too_long"),
        ({"prompt": 3}, 400, "invalid"),
        ({"durationSeconds": 5}, 400, "invalid"),
        ({"durationSeconds": "6"}, 400, "invalid"),
        ({"aspectRatio": "4:3"}, 400, "invalid"),
        ({"startFrame": {"data": base64.b64encode(b"texto").decode()}}, 400, "invalid"),
        ({"endFrame": {"data": "no-es-base64!"}}, 400, "invalid"),
        ({"provider": "otro"}, 400, "unknown_provider"),
        ({"model": "../veo:x"}, 400, "model"),
        ({"requestId": "x"}, 400, "invalid"),
    ],
)
def test_invalid_requests_never_reach_a_provider(
    server: str, changes: dict[str, Any], status: int, kind: str
) -> None:
    code, error = post(f"{server}/api/videos/generate", request(**changes))
    assert (code, error["kind"]) == (status, kind)


def test_unknown_jobs_and_capacity(server: str) -> None:
    assert call(f"{server}/api/videos/jobs/{'0' * 32}")[0] == 404
    codes = [
        post(f"{server}/api/videos/generate", request(requestId=f"vid-many-{i:04d}"))[0]
        for i in range(2)
    ]
    assert codes == [202, 429]  # un vídeo a la vez; el segundo se rechaza sin llamar


def test_simulated_images_enable_simulated_videos(tmp_path: Path) -> None:
    """`--ai-simulated` (que llega al servicio de imágenes) también activa el vídeo simulado."""
    images = ImageService(tmp_path / "images", {"simulated": SimulatedImageProvider()})
    srv = create_server("127.0.0.1", 0, jobs_dir=tmp_path / "jobs", images=images)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        _, info = call(f"http://127.0.0.1:{srv.server_address[1]}/api/videos/providers")
        assert info["providers"][0]["id"] == "simulated"
    finally:
        srv.shutdown()
        srv.server_close()


# --- Veo (Gemini API) contra un servidor local ---------------------------------------------------


@dataclass
class Stub:
    mode: str = "ok"
    pending_polls: int = 1
    requests: list[dict[str, Any]] = field(default_factory=list)


class BaseHandler(BaseHTTPRequestHandler):
    stub: Stub

    def log_message(self, format: str, *args: Any) -> None:
        pass

    def record(self, raw: bytes) -> None:
        self.stub.requests.append(
            {
                "method": self.command,
                "path": self.path,
                "headers": {k.lower(): v for k, v in self.headers.items()},
                "body": raw,
            }
        )

    def reply(self, status: int, payload: dict[str, Any]) -> None:
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


@pytest.fixture
def veo_api() -> Iterator[tuple[str, Stub]]:
    stub = Stub()
    holder: dict[str, str] = {}

    class Handler(BaseHandler):
        def do_POST(self) -> None:
            raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            self.record(raw)
            if stub.mode == "500":
                self.reply(500, {"error": {"message": "boom", "status": "INTERNAL"}})
            elif stub.mode == "400":
                self.reply(400, {"error": {"message": "boom", "status": "INVALID_ARGUMENT"}})
            else:
                self.reply(200, {"name": "models/veo-3.1-fast-generate-preview/operations/op1"})

        def do_GET(self) -> None:
            self.record(b"")
            if self.path.startswith("/v1beta/files/"):
                self.send_response(200)
                self.send_header("Content-Type", "video/mp4")
                self.send_header("Content-Length", str(len(VIDEO)))
                self.end_headers()
                self.wfile.write(VIDEO)
                return
            polls = sum("/operations/" in r["path"] for r in stub.requests)
            if polls <= stub.pending_polls:
                self.reply(200, {"name": "op1", "done": False})
                return
            uri = f"{holder['base']}/v1beta/files/abc:download?alt=media"
            if stub.mode == "foreign":
                uri = "https://attacker.example/v.mp4"
            if stub.mode == "filtered":
                response: dict[str, Any] = {
                    "generateVideoResponse": {"raiMediaFilteredCount": 1, "generatedSamples": []}
                }
                self.reply(200, {"name": "op1", "done": True, "response": response})
            elif stub.mode == "op_error":
                self.reply(200, {"name": "op1", "done": True, "error": {"message": "boom"}})
            else:
                samples = [{"video": {"uri": uri}}]
                response = {"generateVideoResponse": {"generatedSamples": samples}}
                self.reply(200, {"name": "op1", "done": True, "response": response})

    Handler.stub = stub
    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    holder["base"] = f"http://127.0.0.1:{srv.server_address[1]}"
    yield holder["base"], stub
    srv.shutdown()
    srv.server_close()


def veo(base: str, monkeypatch: pytest.MonkeyPatch) -> GeminiVeoProvider:
    monkeypatch.setenv("GEMINI_API_KEY", KEY)
    return GeminiVeoProvider(base_url=f"{base}/v1beta", poll_s=0.01)


MODEL = "veo-3.1-fast-generate-preview"


def never() -> bool:
    return False


def test_veo_animates_one_frame(veo_api: tuple[str, Stub], monkeypatch: pytest.MonkeyPatch) -> None:
    base, stub = veo_api
    provider = veo(base, monkeypatch)
    assert provider.available() is None and provider.models()[0] == MODEL
    plan = VideoPlan("animate", 6, "16:9")
    out = provider.generate(MODEL, "Luz de mañana", [frame()], plan, never)
    assert out.data == VIDEO and out.model == MODEL

    sent = stub.requests[0]
    assert sent["method"] == "POST" and sent["path"] == f"/v1beta/models/{MODEL}:predictLongRunning"
    assert sent["headers"]["x-goog-api-key"] == KEY and KEY not in sent["path"]
    body = json.loads(sent["body"])
    instance = body["instances"][0]
    assert instance["image"] == {
        "bytesBase64Encoded": base64.b64encode(WIDE).decode(),
        "mimeType": "image/png",
    }
    assert "lastFrame" not in instance
    assert "FIDELIDAD ARQUITECTÓNICA" in instance["prompt"]
    assert "Anima el render" in instance["prompt"] and "Luz de mañana" in instance["prompt"]
    params = body["parameters"]
    assert params["durationSeconds"] == 6 and params["aspectRatio"] == "16:9"
    assert "volúmenes inventados" in params["negativePrompt"]
    assert KEY.encode() not in sent["body"]
    # POST, una consulta pendiente, la terminada y la descarga (todas con la clave)
    paths = [r["path"] for r in stub.requests]
    assert paths[1:3] == ["/v1beta/models/veo-3.1-fast-generate-preview/operations/op1"] * 2
    assert paths[3] == "/v1beta/files/abc:download?alt=media"
    assert all(r["headers"]["x-goog-api-key"] == KEY for r in stub.requests)


def test_veo_transition_sends_start_and_end_frames(
    veo_api: tuple[str, Stub], monkeypatch: pytest.MonkeyPatch
) -> None:
    base, stub = veo_api
    provider = veo(base, monkeypatch)
    end = WIDE + b"\x00"
    plan = VideoPlan("transition", 8, "16:9")
    provider.generate(MODEL, "", [frame(), frame("end", end)], plan, never)
    instance = json.loads(stub.requests[0]["body"])["instances"][0]
    assert instance["lastFrame"]["bytesBase64Encoded"] == base64.b64encode(end).decode()
    assert "fotograma final" in instance["prompt"] and "usuario" not in instance["prompt"]
    assert json.loads(stub.requests[0]["body"])["parameters"]["durationSeconds"] == 8


@pytest.mark.parametrize(
    ("mode", "kind", "calls"),
    [
        ("500", "provider", 1),  # la llamada de pago no se reintenta
        ("400", "rejected", 1),
        ("filtered", "refused", 3),
        ("op_error", "rejected", 3),
        ("foreign", "invalid", 3),  # no se descarga (ni se envía la clave) a otro servidor
    ],
)
def test_veo_errors_are_explained_without_retries(
    veo_api: tuple[str, Stub],
    monkeypatch: pytest.MonkeyPatch,
    mode: str,
    kind: str,
    calls: int,
) -> None:
    base, stub = veo_api
    stub.mode = mode
    provider = veo(base, monkeypatch)
    with pytest.raises(ProviderError) as caught:
        provider.generate(MODEL, "x", [frame()], VideoPlan("animate", 4, "16:9"), never)
    assert caught.value.kind == kind
    assert len(stub.requests) == calls
    assert "boom" not in caught.value.problem  # no se reenvía el mensaje del proveedor


def test_veo_cancel_stops_polling(
    veo_api: tuple[str, Stub], monkeypatch: pytest.MonkeyPatch
) -> None:
    base, stub = veo_api
    stub.pending_polls = 10_000
    provider = veo(base, monkeypatch)
    polls = 0

    def after_two_polls() -> bool:
        nonlocal polls
        polls = sum("/operations/" in r["path"] for r in stub.requests)
        return polls >= 2

    with pytest.raises(ProviderError) as caught:
        provider.generate(MODEL, "x", [frame()], VideoPlan("animate", 4, "16:9"), after_two_polls)
    assert caught.value.kind == "cancelled" and polls == 2
    assert not any("/files/" in r["path"] for r in stub.requests)


def test_service_with_veo_reads_real_size_and_keeps_jobs_private(
    veo_api: tuple[str, Stub], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    base, _ = veo_api
    service = VideoService(tmp_path, {"gemini-veo": veo(base, monkeypatch)})
    job = service.start(request(provider="gemini-veo", model="", durationSeconds=None), "ana")
    assert job["model"] == MODEL and job["requested"]["durationSeconds"] == 6
    deadline = time.monotonic() + 10
    while service.get(job["id"], "ana").state in ("pending", "running"):
        assert time.monotonic() < deadline
        time.sleep(0.02)
    done = service.get(job["id"], "ana").as_dict()
    assert done["state"] == "done", done
    assert done["result"]["durationSeconds"] == 4.0  # lo recibido, no lo pedido
    assert done["result"]["simulated"] is False
    with pytest.raises(VideoError):
        service.get(job["id"], "otra-persona")  # los trabajos son de quien los pidió
    monkeypatch.delenv("GEMINI_API_KEY")
    with pytest.raises(VideoError) as missing:
        service.start(request(provider="gemini-veo", requestId="vid-nokey-0001"), "ana")
    assert missing.value.kind == "unavailable"
