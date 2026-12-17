"""Generación de vídeo con Gemini Omni: contrato HTTP con el proveedor simulado y el adaptador
real de la Gemini API contra un servidor local que imita la Interactions API y la descarga de
archivos. Sin red ni llamadas facturables."""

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
from extrude.mp4_concat import Mp4ConcatError, concat_mp4, parse
from extrude.server import create_server
from extrude.video_gen import (
    FIDELITY_NOTE,
    MAX_FLIGHT_BYTES,
    TRAJECTORIES,
    Frame,
    GeminiOmniProvider,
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
    assert info["durations"] == [4, 6, 8, 10] and info["defaultDuration"] == 6
    assert info["limits"]["maxFrames"] == 6 and info["aspectRatios"] == ["16:9", "9:16"]
    assert [t["id"] for t in info["trajectories"]][:2] == ["free", "orbit"]
    assert info["providers"][0]["pricing"]["usdPerSecond"] == 0.0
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
        "trajectory": "free",
        "segments": 1,
        "totalSeconds": 4,
        "resolution": "720p",
        "audio": "ambient",
        "references": 0,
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


def test_two_frames_make_a_transition_of_the_requested_length(server: str) -> None:
    tall = {"data": base64.b64encode(TALL).decode()}
    code, job = post(
        f"{server}/api/videos/generate",
        request(startFrame=tall, endFrame=tall, durationSeconds=6, requestId="vid-trans-0001"),
    )
    assert code == 202
    requested = job["requested"]
    assert requested["mode"] == "transition" and requested["frames"] == 2
    assert requested["durationSeconds"] == 6 and requested["note"] is None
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
        ({"trajectory": "loop"}, 400, "invalid"),
        ({"frames": [START]}, 400, "no_frames"),
        ({"frames": [START] * 7}, 400, "no_frames"),
        ({"frames": [START, {"data": "x!"}]}, 400, "invalid"),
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


# --- Gemini Omni (Interactions API) contra un servidor local -----------------------------------


@dataclass
class Stub:
    mode: str = "ok"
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


def interaction(video: dict[str, Any] | None, status: str = "completed") -> dict[str, Any]:
    content = [video] if video else []
    return {
        "id": "v1_abc",
        "object": "interaction",
        "status": status,
        "model": "gemini-omni-1.2-flash",
        "steps": [{"type": "model_output", "content": content}],
    }


@pytest.fixture
def omni_api() -> Iterator[tuple[str, Stub]]:
    stub = Stub()

    class Handler(BaseHandler):
        def do_POST(self) -> None:
            raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            self.record(raw)
            inline = {
                "type": "video",
                "mime_type": "video/mp4",
                "data": base64.b64encode(VIDEO).decode(),
            }
            if stub.mode == "500":
                self.reply(500, {"error": {"message": "boom", "code": "internal"}})
            elif stub.mode == "400":
                self.reply(400, {"error": {"message": "boom", "code": "invalid_request"}})
            elif stub.mode == "filtered":
                self.reply(200, interaction(None))
            elif stub.mode == "failed":
                self.reply(200, {**interaction(None, "failed"), "error": {"message": "boom"}})
            elif stub.mode == "uri":
                self.reply(
                    200,
                    interaction({"type": "video", "mime_type": "video/mp4", "uri": "files/abc"}),
                )
            elif stub.mode == "foreign":
                video = {
                    "type": "video",
                    "mime_type": "video/mp4",
                    "uri": "https://attacker.example/v.mp4",
                }
                self.reply(200, interaction(video))
            elif stub.mode == "corrupt":
                self.reply(200, interaction({**inline, "data": "no-es-base64!"}))
            else:
                self.reply(200, interaction(inline))

        def do_GET(self) -> None:
            self.record(b"")
            if self.path.startswith("/v1beta/files/"):
                self.send_response(200)
                self.send_header("Content-Type", "video/mp4")
                self.send_header("Content-Length", str(len(VIDEO)))
                self.end_headers()
                self.wfile.write(VIDEO)
                return
            self.reply(404, {"error": {"message": "no"}})

    Handler.stub = stub
    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}", stub
    srv.shutdown()
    srv.server_close()


def omni(base: str, monkeypatch: pytest.MonkeyPatch) -> GeminiOmniProvider:
    monkeypatch.setenv("GEMINI_API_KEY", KEY)
    return GeminiOmniProvider(base_url=f"{base}/v1beta")


MODEL = "gemini-omni-1.2-flash"


def never() -> bool:
    return False


def test_omni_animates_one_frame(
    omni_api: tuple[str, Stub], monkeypatch: pytest.MonkeyPatch
) -> None:
    base, stub = omni_api
    provider = omni(base, monkeypatch)
    assert provider.available() is None and provider.models()[0] == MODEL
    plan = VideoPlan("animate", 6, "16:9")
    out = provider.generate(MODEL, "Luz de mañana", [frame()], plan, never)
    assert out.data == VIDEO and out.model == MODEL

    assert len(stub.requests) == 1  # síncrono: una sola llamada, sin consultas
    sent = stub.requests[0]
    assert sent["method"] == "POST" and sent["path"] == "/v1beta/interactions"
    assert sent["headers"]["x-goog-api-key"] == KEY and KEY not in sent["path"]
    assert KEY.encode() not in sent["body"]
    body = json.loads(sent["body"])
    assert body["model"] == MODEL and body["store"] is False
    image, text = body["input"]
    assert image == {
        "type": "image",
        "data": base64.b64encode(WIDE).decode(),
        "mime_type": "image/png",
    }
    assert text["type"] == "text" and "STRICT ARCHITECTURAL FIDELITY" in text["text"]
    assert "Bring the first frame to life" in text["text"] and "Luz de mañana" in text["text"]
    assert "Avoid:" in text["text"] and "invented volumes" in text["text"]
    assert "No dialogue" in text["text"] and "single continuous shot" in text["text"]
    assert "Camera:" not in text["text"]  # trayectoria libre
    assert body["response_format"] == {
        "type": "video",
        "duration": "6s",
        "aspect_ratio": "16:9",
        "resolution": "720p",
    }


def test_omni_transition_sends_start_and_end_frames(
    omni_api: tuple[str, Stub], monkeypatch: pytest.MonkeyPatch
) -> None:
    base, stub = omni_api
    provider = omni(base, monkeypatch)
    monkeypatch.setenv("EXTRUDE_GEMINI_VIDEO_RESOLUTION", "1080p")
    end = WIDE + b"\x00"
    provider.generate(
        MODEL, "", [frame(), frame("end", end)], VideoPlan("transition", 10, "16:9"), never
    )
    body = json.loads(stub.requests[0]["body"])
    first, last, text = body["input"]
    assert first["data"] == base64.b64encode(WIDE).decode()
    assert last["data"] == base64.b64encode(end).decode()
    assert "to the last frame" in text["text"] and "User directions" not in text["text"]
    assert body["response_format"]["duration"] == "10s"
    assert body["response_format"]["resolution"] == "1080p"


def test_omni_downloads_files_from_the_same_server(
    omni_api: tuple[str, Stub], monkeypatch: pytest.MonkeyPatch
) -> None:
    base, stub = omni_api
    stub.mode = "uri"
    provider = omni(base, monkeypatch)
    out = provider.generate(MODEL, "x", [frame()], VideoPlan("animate", 4, "16:9"), never)
    assert out.data == VIDEO
    assert stub.requests[1]["path"] == "/v1beta/files/abc:download?alt=media"
    assert stub.requests[1]["headers"]["x-goog-api-key"] == KEY


@pytest.mark.parametrize(
    ("mode", "kind", "calls"),
    [
        ("500", "provider", 1),  # la llamada de pago no se reintenta
        ("400", "rejected", 1),
        ("filtered", "refused", 1),
        ("failed", "rejected", 1),
        ("corrupt", "invalid", 1),
        ("foreign", "invalid", 1),  # no se descarga (ni se envía la clave) a otro servidor
    ],
)
def test_omni_errors_are_explained_without_retries(
    omni_api: tuple[str, Stub],
    monkeypatch: pytest.MonkeyPatch,
    mode: str,
    kind: str,
    calls: int,
) -> None:
    base, stub = omni_api
    stub.mode = mode
    provider = omni(base, monkeypatch)
    with pytest.raises(ProviderError) as caught:
        provider.generate(MODEL, "x", [frame()], VideoPlan("animate", 4, "16:9"), never)
    assert caught.value.kind == kind
    assert len(stub.requests) == calls
    assert "boom" not in caught.value.problem  # no se reenvía el mensaje del proveedor


def test_omni_cancel_discards_the_answer(
    omni_api: tuple[str, Stub], monkeypatch: pytest.MonkeyPatch
) -> None:
    base, stub = omni_api
    provider = omni(base, monkeypatch)
    with pytest.raises(ProviderError) as caught:
        provider.generate(MODEL, "x", [frame()], VideoPlan("animate", 4, "16:9"), lambda: True)
    assert caught.value.kind == "cancelled" and len(stub.requests) == 1


def test_service_with_omni_reads_real_size_and_keeps_jobs_private(
    omni_api: tuple[str, Stub], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    base, _ = omni_api
    service = VideoService(tmp_path, {"gemini-omni": omni(base, monkeypatch)})
    job = service.start(request(provider="gemini-omni", model="", durationSeconds=None), "ana")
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
        service.start(request(provider="gemini-omni", requestId="vid-nokey-0001"), "ana")
    assert missing.value.kind == "unavailable"


# --- Vuelo de dron: unión de MP4 y tramos -----------------------------------------------------


def samples(data: bytes) -> list[bytes]:
    """Muestras de la primera pista, leídas con sus tablas (para comprobar la unión)."""
    track = parse(data).tracks[0]
    out: list[bytes] = []
    sample = 0
    for offset, per_chunk, _ in track.chunks:
        for size in track.sizes[sample : sample + per_chunk]:
            out.append(data[offset : offset + size])
            offset += size
        sample += per_chunk
    return out


def test_concat_copies_every_sample_and_adds_the_durations() -> None:
    first = encode_test_mp4(64, 36, 2, 4, bytes(32))
    second = encode_test_mp4(64, 36, 3, 4, bytes([7]) * 32)
    joined = concat_mp4([first, second])
    assert mp4_info(joined) == (64, 36, 5.0)
    assert samples(joined) == samples(first) + samples(second)
    movie = parse(joined)
    assert len(movie.tracks[0].entries) == 1  # mismo códec: una sola descripción
    assert movie.tracks[0].sync is None or len(movie.tracks[0].sync) == 20
    assert concat_mp4([first]) == first
    # Tres tramos y otra resolución: dos descripciones de muestra en la misma pista
    other = encode_test_mp4(48, 32, 1, 4, bytes(32))
    mixed = concat_mp4([first, other, second])
    assert mp4_info(mixed)[2] == 6.0
    assert len(parse(mixed).tracks[0].entries) == 2
    assert samples(mixed) == samples(first) + samples(other) + samples(second)


def test_concat_refuses_what_it_cannot_join() -> None:
    with pytest.raises(Mp4ConcatError):
        concat_mp4([VIDEO, b"no es un mp4"])
    with pytest.raises(Mp4ConcatError):
        concat_mp4([])


def flight(**changes: Any) -> dict[str, Any]:
    return request(
        **{"frames": [START, START, START], "durationSeconds": 4, "trajectory": "orbit", **changes}
    )


def test_drone_flight_generates_one_segment_per_pair_and_joins_them(
    server: str, tmp_path: Path
) -> None:
    code, job = post(f"{server}/api/videos/generate", flight(requestId="vid-flight-001"))
    assert code == 202, job
    requested = job["requested"]
    assert requested["mode"] == "flight" and requested["segments"] == 2
    assert requested["totalSeconds"] == 8 and requested["trajectory"] == "orbit"
    done = wait(server, job["status"])
    assert done["state"] == "done", done
    result = done["result"]
    assert result["joined"] is True and result["durationSeconds"] == 8.0
    assert len(result["segmentFiles"]) == 2 and done["progress"]["completed"] == 2
    with urllib.request.urlopen(server + result["file"]) as resp:  # noqa: S310
        assert mp4_info(resp.read()) == (64, 36, 8.0)
    with urllib.request.urlopen(server + result["segmentFiles"][1]) as resp:  # noqa: S310
        assert mp4_info(resp.read()) == (64, 36, 4.0)
    assert call(f"{server}/api/videos/jobs/{job['id']}/segments/3")[0] == 404
    log = (tmp_path / "videos" / "log.jsonl").read_text(encoding="utf-8")
    assert '"mode": "flight"' in log and '"segmentsDone": 2' in log


class FailsOnSecond(SimulatedVideoProvider):
    """Simulado que falla en el segundo tramo y anota los planes recibidos."""

    def __init__(self) -> None:
        self.plans: list[VideoPlan] = []
        self.prompts: list[str] = []

    def generate(
        self, model: str, prompt: str, frames: list[Frame], plan: VideoPlan, cancelled: Any
    ) -> Any:
        self.plans.append(plan)
        if len(self.plans) == 2:
            raise ProviderError("quota", "Cuota agotada.", "Espera un poco.")
        return super().generate(model, prompt, frames, plan, cancelled)


def test_failed_flight_keeps_the_paid_segments(tmp_path: Path) -> None:
    provider = FailsOnSecond()
    provider.delay_s = 0.0
    provider.fps = 2
    service = VideoService(tmp_path, {"simulated": provider})
    job = service.start(flight(requestId="vid-flight-002"), "ana")
    deadline = time.monotonic() + 10
    while service.get(job["id"], "ana").state in ("pending", "running"):
        assert time.monotonic() < deadline
        time.sleep(0.02)
    failed = service.get(job["id"], "ana").as_dict()
    assert failed["state"] == "failed" and failed["kind"] == "quota"
    assert failed["segmentFiles"] == [f"/api/videos/jobs/{job['id']}/segments/1"]
    assert "primer tramo" in failed["fix"]
    assert service.file(job["id"], "ana", 1)[1] == "video/mp4"
    with pytest.raises(VideoError):
        service.file(job["id"], "ana")  # no hay vídeo final
    assert [p.segment for p in provider.plans] == [1, 2]  # sin reintentos
    assert all(p.mode == "flight" and p.segments == 2 for p in provider.plans)


def test_flight_prompt_names_the_segment_and_the_trajectory() -> None:
    from extrude.video_gen import compose_prompt

    plan = VideoPlan("flight", 6, "16:9", trajectory="orbit", segments=3, segment=2)
    text = compose_prompt("sin coches", plan)
    assert "segment 2 of 3" in text and TRAJECTORIES["orbit"][1] in text
    assert "User directions" in text and "sin coches" in text
    assert MAX_FLIGHT_BYTES > 5 * 10 * 1024 * 1024


@pytest.mark.parametrize(
    "extra",
    [
        {"resolution": "240p"},
        {"resolution": None},
        {"audio": "music"},
        {"references": [START] * 5},
        {"references": "bad"},
        {"references": [{"data": "invalid"}]},
    ],
)
def test_fidelity_options_invalid_before_call(service: VideoService, extra: dict[str, Any]) -> None:
    with pytest.raises(VideoError) as error:
        service.start(request(**extra), None)
    assert error.value.problem and error.value.fix
    assert not service._jobs


def test_references_follow_frames_and_resolution_is_per_request(
    omni_api: tuple[str, Stub], monkeypatch: pytest.MonkeyPatch
) -> None:
    base, stub = omni_api
    provider = omni(base, monkeypatch)
    monkeypatch.setenv("EXTRUDE_GEMINI_VIDEO_RESOLUTION", "1080p")
    frames = [frame(), frame("end", TALL)]
    from extrude.video_gen import parse_frames

    body = request(endFrame=START, references=[START] * 4, resolution="360p")
    plan = VideoService.plan(body, parse_frames(body))
    provider.generate(MODEL, "Materiales originales", frames, plan, never)
    sent = json.loads(stub.requests[0]["body"])
    assert len(sent["input"]) == 7
    assert [base64.b64decode(p["data"]) for p in sent["input"][:2]] == [WIDE, TALL]
    assert all(base64.b64decode(p["data"]) == WIDE for p in sent["input"][2:6])
    text = sent["input"][-1]["text"]
    assert "Image 1 is the first frame" in text and "Image 2 is the last frame" in text
    assert "Images 3 through 6" in text and "NOT frames" in text
    assert sent["response_format"]["resolution"] == "360p"
    assert provider.pricing()["resolution"] == "1080p"
    assert provider.pricing()["usdPerSecondByResolution"]["360p"] == 0.023
    default = VideoService.plan(request(), [frame()])
    assert default.resolution == "1080p" and default.references == ()
    assert len(stub.requests) == 1


def test_flight_references_resolution_audio_and_idempotence(
    omni_api: tuple[str, Stub], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    base, stub = omni_api
    provider = omni(base, monkeypatch)
    service = VideoService(tmp_path, {provider.id: provider})
    body = request(
        provider=provider.id,
        frames=[START] * 3,
        references=[START] * 4,
        resolution="360p",
        audio="silent",
    )
    job = service.start(body, None)
    assert service.start(body, None)["id"] == job["id"]
    deadline = time.monotonic() + 10
    while service.get(job["id"], None).state in ("pending", "running"):
        assert time.monotonic() < deadline
        time.sleep(0.01)
    done = service.get(job["id"], None)
    assert done.state == "done", done.as_dict()
    assert done.plan.audio == "silent" and done.plan.resolution == "360p"
    assert len(stub.requests) == 2
    for sent in stub.requests:
        payload = json.loads(sent["body"])
        assert len(payload["input"]) == 7
        assert payload["response_format"]["resolution"] == "360p"
    assert len(parse(service.file(job["id"], None)[0]).tracks) == 1


def test_strip_audio_preserves_video_samples_and_offsets() -> None:
    from extrude.mp4_concat import boxes, child, make_box, need, raw, strip_audio

    movie = parse(VIDEO)
    # Copia una pista sintética como audio, después de mdat: no mueve ninguna muestra.
    track = bytearray(raw(VIDEO, movie.traks[0]))
    mdia = need(child(VIDEO, movie.traks[0], b"mdia"), "mdia")
    hdlr = need(child(VIDEO, mdia, b"hdlr"), "hdlr")
    offset = hdlr.body + 8 - movie.traks[0].start
    track[offset : offset + 4] = b"soun"
    original_moov = [raw(VIDEO, b) for b in boxes(VIDEO, movie.moov.body, movie.moov.end)]
    # Conserva la posición de mdat sustituyendo el moov original por free.
    free = make_box(b"free", bytes(movie.moov.end - movie.moov.start - 8))
    mixed = (
        VIDEO[: movie.moov.start]
        + free
        + VIDEO[movie.moov.end :]
        + make_box(b"moov", *original_moov, bytes(track))
    )
    assert [t.handler for t in parse(mixed).tracks] == [b"vide", b"soun"]
    silent = strip_audio(mixed)
    parsed = parse(silent)
    assert [t.handler for t in parsed.tracks] == [b"vide"]
    assert parsed.tracks[0].chunks == movie.tracks[0].chunks
    for offset, count, _ in movie.tracks[0].chunks:
        size = sum(movie.tracks[0].sizes[:count])
        assert silent[offset : offset + size] == VIDEO[offset : offset + size]
    assert strip_audio(silent) == silent
    assert strip_audio(VIDEO) == VIDEO
    with pytest.raises(Mp4ConcatError):
        strip_audio(VIDEO + make_box(b"moof"))
