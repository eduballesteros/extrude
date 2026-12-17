"""Generación de imágenes a partir de vistas: contrato HTTP con el proveedor simulado y
adaptadores reales (OpenAI, Gemini, Claude para sugerir el prompt) contra servidores locales
que imitan cada API. Sin red ni llamadas facturables."""

from __future__ import annotations

import base64
import json
import threading
import time
from collections.abc import Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
from test_server_async import call

from extrude.ai_providers import ProviderError
from extrude.image_gen import (
    FIDELITY_NOTE,
    GeminiImageProvider,
    ImageError,
    ImageService,
    OpenAIImageProvider,
    Reference,
    SimulatedImageProvider,
    decode_png_luma,
    encode_png,
    fit_box,
    image_info,
    openai_mask_png,
    parse_references,
    prompt_assistants,
    suggest_prompt,
)
from extrude.server import create_server

KEY = "sk-test-SECRET-KEY"
PNG = encode_png(64, 36, bytes([180, 190, 200]) * (64 * 36))
REFERENCE = {"data": base64.b64encode(PNG).decode()}


def reference() -> Reference:
    return Reference("vista-1.png", "image/png", PNG, 64, 36)


def mask_png(width: int = 64, height: int = 36) -> bytes:
    """Máscara de Extrude: mitad izquierda en blanco (editar), mitad derecha en negro."""
    row = b"".join(b"\xff\xff\xff" if x < width // 2 else b"\x00\x00\x00" for x in range(width))
    return encode_png(width, height, row * height)


BASE = encode_png(64, 36, bytes([90, 120, 160]) * (64 * 36))


def masked_references() -> list[Reference]:
    return [
        Reference("base-1.png", "image/png", BASE, 64, 36, role="base_render"),
        Reference("mascara-2.png", "image/png", mask_png(32, 18), 32, 18, role="mask"),
        reference(),
    ]


def test_mask_is_converted_to_openai_alpha_at_the_base_size() -> None:
    out = openai_mask_png(mask_png(32, 18), 64, 36)
    assert image_info(out) == ("image/png", 64, 36)
    assert out[25] == 6  # tipo de color RGBA
    width, height, luma = decode_png_luma(out)
    # transparente (alfa 0) cuenta como «no editar» al releerlo: la mitad editable queda a 0
    assert (width, height) == (64, 36)
    assert luma[0] == 0 and luma[63] == 0


def test_parse_references_accepts_base_render_and_mask() -> None:
    def item(data: bytes, role: str) -> dict[str, str]:
        return {"data": base64.b64encode(data).decode(), "role": role}

    refs = parse_references([item(BASE, "base_render"), item(mask_png(), "mask"), REFERENCE])
    assert [(r.role, r.name) for r in refs] == [
        ("base_render", "base-1.png"),
        ("mask", "mascara-2.png"),
        ("view", "vista-3.png"),
    ]
    with pytest.raises(ImageError, match="render aprobado"):
        parse_references([item(mask_png(), "mask"), REFERENCE])
    with pytest.raises(ImageError, match="una máscara"):
        parse_references([item(BASE, "base_render"), item(mask_png(), "mask")] * 2)
    jpeg = b"\xff\xd8\xff\xc0\x00\x11\x08\x00\x24\x00\x40" + bytes(32)
    with pytest.raises(ImageError, match="debe ser PNG"):
        parse_references([item(BASE, "base_render"), item(jpeg, "mask")])


def test_png_roundtrip_and_real_dimensions() -> None:
    assert image_info(PNG) == ("image/png", 64, 36)
    jpeg = b"\xff\xd8\xff\xe0\x00\x10JFIF" + b"\x00" * 11 + b"\xff\xc0\x00\x11\x08\x04\x38\x07\x80"
    assert image_info(jpeg + b"\x00" * 16) == ("image/jpeg", 1920, 1080)
    with pytest.raises(ImageError):
        image_info(b"no es una imagen")


def test_fit_box_keeps_the_view_aspect() -> None:
    assert fit_box(16 / 9, (1920, 1080)) == (1920, 1080)
    assert fit_box(4 / 3, (1920, 1080)) == (1440, 1080)
    assert fit_box(1, (3840, 2160)) == (2160, 2160)
    assert fit_box(21 / 9, (3840, 2160), 16) == (3840, 1648)


def test_plans_say_what_is_native_and_what_is_not() -> None:
    openai = OpenAIImageProvider()
    fixed = openai.plan("gpt-image-1", "4k", 16 / 9)
    assert (fixed.width, fixed.height) == (1536, 1024) and fixed.native is False
    assert "ampliar" in fixed.note
    assert openai.plan("gpt-image-1", "standard", 9 / 16).label == "1024x1536"
    flexible = openai.plan("gpt-image-2", "4k", 16 / 9)
    assert (flexible.width, flexible.height) == (3840, 2160) and flexible.native
    assert flexible.width % 16 == 0 and flexible.height % 16 == 0  # type: ignore[operator]
    hd = openai.plan("gpt-image-2", "hd", 16 / 9)
    assert (hd.width, hd.height) == (1920, 1088)  # múltiplos de 16

    gemini = GeminiImageProvider().plan("gemini-nano-banana-3", "4k", 16 / 9)
    assert gemini.params == {"aspectRatio": "16:9", "imageSize": "4K"} and gemini.width == 4096
    odd = GeminiImageProvider().plan("gemini-nano-banana-3", "hd", 1.9)
    assert odd.params["aspectRatio"] == "16:9" and "más próxima" in odd.note


def test_gemini_defaults_avoid_retired_models(monkeypatch: pytest.MonkeyPatch) -> None:
    """Por defecto, modelos vigentes; uno configurado a mano (aunque sea antiguo) va primero."""
    monkeypatch.delenv("EXTRUDE_GEMINI_IMAGE_MODEL", raising=False)
    assert GeminiImageProvider().models() == ["gemini-nano-banana-3", "gemini-3-pro-image"]
    monkeypatch.setenv("EXTRUDE_GEMINI_IMAGE_MODEL", "gemini-3.1-flash-image-preview")
    assert GeminiImageProvider().models()[0] == "gemini-3.1-flash-image-preview"
    monkeypatch.delenv("EXTRUDE_GEMINI_PROMPT_MODEL", raising=False)
    gemini = next(a for a in prompt_assistants() if a["id"] == "gemini")
    assert gemini["model"] == "gemini-3.8-flash"


# --- Flujo HTTP completo con el proveedor simulado ---------------------------------------------


@pytest.fixture
def server(tmp_path: Path) -> Iterator[str]:
    simulated = SimulatedImageProvider()
    simulated.delay_s = 0.2
    images = ImageService(tmp_path / "images", {"simulated": simulated})
    srv = create_server("127.0.0.1", 0, jobs_dir=tmp_path / "jobs", max_mb=5, images=images)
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
        "prompt": "Visualización fotorrealista con vegetación abundante",
        "target": "hd",
        "images": [REFERENCE],
        "requestId": "req-0001-abcdef",
        **changes,
    }


def test_providers_plan_generate_and_download(server: str, tmp_path: Path) -> None:
    code, info = call(f"{server}/api/images/providers")
    assert code == 200 and info["fidelityNote"] == FIDELITY_NOTE
    assert info["providers"][0]["simulated"] and info["providers"][0]["available"]
    assert KEY not in json.dumps(info)

    code, plan = post(
        f"{server}/api/images/plan", {"provider": "simulated", "width": 64, "height": 36}
    )
    assert code == 200 and [p["target"] for p in plan["plans"]] == ["standard", "hd", "4k"]
    assert (plan["plans"][2]["width"], plan["plans"][2]["height"]) == (3840, 2160)

    code, job = post(f"{server}/api/images/generate", request())
    assert code == 202 and job["state"] in ("pending", "running")
    done = wait(server, job["status"])
    assert done["state"] == "done", done
    result = done["result"]
    assert (result["width"], result["height"]) == (1920, 1080) and result["matchesRequest"]
    assert result["simulated"] is True and result["mime"] == "image/png"

    import urllib.request

    with urllib.request.urlopen(server + result["file"]) as resp:  # noqa: S310
        data = resp.read()
    assert image_info(data) == ("image/png", 1920, 1080)  # un archivo de imagen real
    # El registro no guarda el prompt ni las imágenes
    log = (tmp_path / "images" / "log.jsonl").read_text(encoding="utf-8")
    assert "fotorrealista" not in log and '"received": [1920, 1080]' in log


def test_double_click_does_not_duplicate_the_request(server: str, tmp_path: Path) -> None:
    first = post(f"{server}/api/images/generate", request())[1]
    second = post(f"{server}/api/images/generate", request())[1]
    assert first["id"] == second["id"]
    wait(server, first["status"])
    again = post(f"{server}/api/images/generate", request())[1]
    assert again["id"] == first["id"] and again["state"] == "done"  # reenvío: mismo resultado
    assert len((tmp_path / "images" / "log.jsonl").read_text().splitlines()) == 1
    # Un reintento del usuario es una solicitud nueva
    retry = post(f"{server}/api/images/generate", request(requestId="req-0002-abcdef"))[1]
    assert retry["id"] != first["id"]


def test_cancel_discards_the_result(server: str) -> None:
    job = post(f"{server}/api/images/generate", request(requestId="req-cancel-0001"))[1]
    code, cancelled = post(f"{server}/api/images/jobs/{job['id']}/cancel", {})
    assert code == 200 and cancelled["state"] == "cancelled"
    time.sleep(0.5)
    assert call(f"{server}/api/images/jobs/{job['id']}")[1]["state"] == "cancelled"
    assert call(f"{server}/api/images/jobs/{job['id']}/file")[0] == 404


@pytest.mark.parametrize(
    ("changes", "status", "kind"),
    [
        ({"prompt": "  "}, 400, "no_prompt"),
        ({"prompt": "x" * 4001}, 400, "too_long"),
        ({"images": []}, 400, "no_images"),
        ({"images": [REFERENCE] * 5}, 400, "too_many"),
        ({"images": [{"data": base64.b64encode(b"texto").decode()}]}, 400, "invalid"),
        ({"provider": "otro"}, 400, "unknown_provider"),
        ({"target": "8k"}, 400, "invalid"),
        ({"requestId": "x"}, 400, "invalid"),
    ],
)
def test_invalid_requests_never_reach_a_provider(
    server: str, changes: dict[str, Any], status: int, kind: str
) -> None:
    code, error = post(f"{server}/api/images/generate", request(**changes))
    assert (code, error["kind"]) == (status, kind)


def test_unknown_jobs_and_capacity(server: str) -> None:
    assert call(f"{server}/api/images/jobs/{'0' * 32}")[0] == 404
    codes = [
        post(f"{server}/api/images/generate", request(requestId=f"req-many-{i:04d}"))[0]
        for i in range(3)
    ]
    assert codes == [202, 202, 429]  # dos a la vez; la tercera se rechaza sin llamar


# --- Adaptadores reales contra servidores locales ------------------------------------------------


@dataclass
class Stub:
    mode: str = "ok"
    requests: list[dict[str, Any]] = field(default_factory=list)


@pytest.fixture
def provider_api() -> Iterator[tuple[str, Stub]]:
    stub = Stub()
    image = base64.b64encode(encode_png(48, 32, bytes(48 * 32 * 3))).decode()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            pass

        def do_POST(self) -> None:
            raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            stub.requests.append(
                {
                    "path": self.path,
                    "headers": {k.lower(): v for k, v in self.headers.items()},
                    "body": raw,
                }
            )
            if stub.mode == "500":
                status, payload = 500, {"error": {"message": "boom", "type": "server_error"}}
            elif stub.mode == "400":
                status, payload = 400, {"error": {"message": "size", "code": "invalid_size"}}
            elif "images/edits" in self.path:
                status, payload = 200, {"created": 1, "data": [{"b64_json": image}]}
            elif "generateContent" in self.path and stub.mode == "safety":
                status = 200
                payload = dict[str, Any](candidates=[{"finishReason": "SAFETY"}])
            elif "generateContent" in self.path and stub.mode == "text":
                parts_: list[dict[str, Any]] = [
                    {"text": "pensando…", "thought": True},
                    {"text": "  Prompt de Gemini.  "},
                ]
                status = 200
                payload = dict[str, Any](candidates=[{"content": {"parts": parts_}}])
            elif "generateContent" in self.path:
                parts: list[dict[str, Any]] = [{"text": "aquí tienes"}]
                if stub.mode != "no_image":
                    parts.append({"inlineData": {"mimeType": "image/png", "data": image}})
                status, payload = 200, {"candidates": [{"content": {"parts": parts}}]}
            else:  # Anthropic Messages
                body = json.loads(raw)
                status, payload = (
                    200,
                    {
                        "id": "msg_1",
                        "type": "message",
                        "role": "assistant",
                        "model": body["model"],
                        "content": [{"type": "text", "text": "  Prompt mejorado.  "}],
                        "stop_reason": "refusal" if stub.mode == "refusal" else "end_turn",
                        "stop_sequence": None,
                        "usage": {"input_tokens": 10, "output_tokens": 5},
                    },
                )
            data = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}", stub
    srv.shutdown()
    srv.server_close()


def test_openai_sends_reference_prompt_and_size_once(
    provider_api: tuple[str, Stub], monkeypatch: pytest.MonkeyPatch
) -> None:
    pytest.importorskip("openai")
    base, stub = provider_api
    monkeypatch.setenv("OPENAI_API_KEY", KEY)
    provider = OpenAIImageProvider(base_url=f"{base}/v1")
    assert provider.available() is None
    plan = provider.plan("gpt-image-2", "hd", 16 / 9)
    out = provider.generate("gpt-image-2", "Fachadas de ladrillo claro", [reference()], plan)
    assert image_info(out.data) == ("image/png", 48, 32)  # lo recibido, no lo pedido
    sent = stub.requests[0]
    assert sent["headers"]["authorization"] == f"Bearer {KEY}"
    assert b"Fachadas de ladrillo claro" in sent["body"] and b"1920x1088" in sent["body"]
    assert b"input_fidelity" in sent["body"] and b"high" in sent["body"]
    assert PNG in sent["body"] and KEY.encode() not in sent["body"]

    for mode, kind in (("500", "provider"), ("400", "rejected")):
        stub.mode = mode
        before = len(stub.requests)
        with pytest.raises(ProviderError) as caught:
            provider.generate("gpt-image-2", "x", [reference()], plan)
        assert caught.value.kind == kind
        assert len(stub.requests) == before + 1  # sin reintentos automáticos
        assert "boom" not in caught.value.problem  # no se reenvía el cuerpo del proveedor


def test_gemini_sends_reference_and_image_config(
    provider_api: tuple[str, Stub], monkeypatch: pytest.MonkeyPatch
) -> None:
    base, stub = provider_api
    monkeypatch.setenv("GEMINI_API_KEY", KEY)
    provider = GeminiImageProvider(url=base + "/v1beta/models/{model}:generateContent")
    model = "gemini-nano-banana-3"
    plan = provider.plan(model, "4k", 16 / 9)
    out = provider.generate(model, "Luz de atardecer", [reference()], plan)
    assert image_info(out.data)[1:] == (48, 32)
    sent = stub.requests[0]
    body = json.loads(sent["body"])
    assert sent["headers"]["x-goog-api-key"] == KEY and KEY not in sent["path"]
    assert "FIDELIDAD AL PROYECTO" in body["systemInstruction"]["parts"][0]["text"]
    parts = body["contents"][0]["parts"]
    assert "Imagen de referencia" in parts[0]["text"]
    assert parts[1]["inlineData"]["mimeType"] == "image/png"
    assert parts[2] == {"text": "Luz de atardecer"}
    assert body["generationConfig"]["temperature"] == 0.25
    assert body["generationConfig"]["imageConfig"] == {"aspectRatio": "16:9", "imageSize": "4K"}

    stub.mode = "no_image"
    with pytest.raises(ProviderError) as caught:
        provider.generate(model, "x", [reference()], plan)
    assert caught.value.kind == "refused"
    stub.mode = "500"
    with pytest.raises(ProviderError) as caught:
        provider.generate(model, "x", [reference()], plan)
    assert caught.value.kind == "provider" and len(stub.requests) == 3

    stub.mode = "ok"
    refs = [
        reference(),
        Reference("mapa-2.png", "image/png", PNG, 64, 36, role="semantic"),
        Reference("estilo-3.png", "image/png", PNG, 64, 36, role="style"),
    ]
    provider.generate(model, "Render fiel", refs, plan)
    multi = json.loads(stub.requests[-1]["body"])["contents"][0]["parts"]
    assert "Imagen de referencia" in multi[0]["text"]
    assert "Mapa semántico" in multi[2]["text"]
    assert "Referencia de estilo" in multi[4]["text"]
    assert multi[6] == {"text": "Render fiel"}


def test_openai_sends_mask_apart_and_base_render_first(
    provider_api: tuple[str, Stub], monkeypatch: pytest.MonkeyPatch
) -> None:
    pytest.importorskip("openai")
    base, stub = provider_api
    monkeypatch.setenv("OPENAI_API_KEY", KEY)
    provider = OpenAIImageProvider(base_url=f"{base}/v1")
    plan = provider.plan("gpt-image-2", "standard", 16 / 9)
    refs = masked_references()
    refs.reverse()  # el render base debe ir el primero aunque llegue el último
    provider.generate("gpt-image-2", "Cambia solo el cielo", refs, plan)
    body = stub.requests[-1]["body"]
    assert b'name="mask"; filename="mascara-2.png"' in body
    assert body.count(b'name="image[]"') == 2  # la máscara no se envía como imagen
    assert body.index(b'filename="base-1.png"') < body.index(b'filename="vista-1.png"')
    assert mask_png(32, 18) not in body  # va convertida a RGBA, no la original
    assert openai_mask_png(mask_png(32, 18), 64, 36) in body

    stub.requests.clear()
    provider.generate("gpt-image-2", "x", [reference()], plan)
    assert b'name="mask"' not in stub.requests[-1]["body"]  # sin máscara, como antes

    broken = Reference("mascara-2.png", "image/png", b"\x89PNG\r\n\x1a\nroto", 1, 1, role="mask")
    with pytest.raises(ProviderError) as caught:
        provider.generate("gpt-image-2", "x", [masked_references()[0], broken], plan)
    assert caught.value.kind == "invalid" and not stub.requests[1:]


def test_gemini_labels_base_render_and_mask(
    provider_api: tuple[str, Stub], monkeypatch: pytest.MonkeyPatch
) -> None:
    base, stub = provider_api
    monkeypatch.setenv("GEMINI_API_KEY", KEY)
    provider = GeminiImageProvider(url=base + "/v1beta/models/{model}:generateContent")
    model = "gemini-nano-banana-3"
    plan = provider.plan(model, "standard", 16 / 9)
    provider.generate(model, "Cambia solo el cielo", masked_references(), plan)
    parts = json.loads(stub.requests[-1]["body"])["contents"][0]["parts"]
    assert parts[0]["text"].startswith("Render arquitectónico ya aprobado (CONSERVA INTACTO")
    assert base64.b64decode(parts[1]["inlineData"]["data"]) == BASE
    assert parts[2]["text"].startswith("Máscara de edición localizada")
    assert "ÚNICAMENTE la región en BLANCO" in parts[2]["text"]
    # Gemini recibe la máscara tal cual (blanco = editar), sin convertirla
    assert base64.b64decode(parts[3]["inlineData"]["data"]) == mask_png(32, 18)
    assert "Imagen de referencia" in parts[4]["text"]
    assert parts[-1] == {"text": "Cambia solo el cielo"}


def test_service_reports_real_size_when_provider_returns_less(
    provider_api: tuple[str, Stub], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    base, _ = provider_api
    monkeypatch.setenv("GEMINI_API_KEY", KEY)
    provider = GeminiImageProvider(url=base + "/v1beta/models/{model}:generateContent")
    service = ImageService(tmp_path, {"gemini": provider})
    job = service.start(request(provider="gemini", model="", target="4k"), None)
    deadline = time.monotonic() + 10
    while service.get(job["id"], None).state in ("pending", "running"):
        assert time.monotonic() < deadline
        time.sleep(0.02)
    done = service.get(job["id"], None).as_dict()
    assert done["requested"]["width"] == 4096
    assert (done["result"]["width"], done["result"]["height"]) == (48, 32)
    assert done["result"]["matchesRequest"] is False  # no es 4K nativo: se dice
    with pytest.raises(ImageError):
        service.get(job["id"], "otra-persona")  # los trabajos son de quien los pidió


def test_claude_suggests_a_prompt_from_the_views(
    provider_api: tuple[str, Stub], monkeypatch: pytest.MonkeyPatch
) -> None:
    pytest.importorskip("anthropic")
    base, stub = provider_api
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    with pytest.raises(ImageError) as missing:
        suggest_prompt("x", [reference()])
    assert missing.value.kind == "unavailable" and not stub.requests

    monkeypatch.setenv("ANTHROPIC_API_KEY", KEY)
    monkeypatch.delenv("EXTRUDE_PROMPT_MODEL", raising=False)
    text = suggest_prompt("Ladrillo y árboles", [reference()], base_url=base)
    assert text == "Prompt mejorado."
    sent = stub.requests[0]
    body = json.loads(sent["body"])
    assert body["model"] == "claude-fable-5-2" and "thinking" not in body
    assert body["fallbacks"] == "default"
    assert "server-side-fallback-2026-07-01" in sent["headers"]["anthropic-beta"]
    content = body["messages"][0]["content"]
    assert content[0]["type"] == "image" and content[0]["source"]["media_type"] == "image/png"
    assert "Ladrillo y árboles" in content[-1]["text"]
    headers = sent["headers"]
    assert KEY in (headers.get("x-api-key", ""), headers.get("authorization", "")[7:])
    assert KEY not in sent["body"].decode()

    stub.mode = "refusal"
    with pytest.raises(ImageError) as refused:
        suggest_prompt("x", [reference()], base_url=base)
    assert refused.value.kind == "refused"
    stub.mode = "500"
    before = len(stub.requests)
    with pytest.raises(ImageError):
        suggest_prompt("x", [reference()], base_url=base)
    assert len(stub.requests) == before + 1


def test_gemini_suggests_a_prompt_from_the_views(
    provider_api: tuple[str, Stub], monkeypatch: pytest.MonkeyPatch
) -> None:
    base, stub = provider_api
    url = base + "/v1beta/models/{model}:generateContent"
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    with pytest.raises(ImageError) as missing:
        suggest_prompt("x", [reference()], assistant="gemini", base_url=url)
    assert missing.value.kind == "unavailable" and not stub.requests
    assert [a["available"] for a in prompt_assistants() if a["id"] == "gemini"] == [False]

    monkeypatch.setenv("GEMINI_API_KEY", KEY)
    monkeypatch.delenv("EXTRUDE_GEMINI_PROMPT_MODEL", raising=False)
    stub.mode = "text"
    text = suggest_prompt("Ladrillo y árboles", [reference()], assistant="gemini", base_url=url)
    assert text == "Prompt de Gemini."  # sin el razonamiento interno
    sent = stub.requests[0]
    assert sent["path"] == "/v1beta/models/gemini-3.8-flash:generateContent"
    assert sent["headers"]["x-goog-api-key"] == KEY and KEY not in sent["body"].decode()
    body = json.loads(sent["body"])
    assert "visualización arquitectónica" in body["systemInstruction"]["parts"][0]["text"]
    parts = body["contents"][0]["parts"]
    assert parts[0]["inlineData"]["mimeType"] == "image/png"
    assert "Ladrillo y árboles" in parts[-1]["text"]

    stub.mode = "safety"
    with pytest.raises(ImageError) as refused:
        suggest_prompt("x", [reference()], assistant="gemini", base_url=url)
    assert refused.value.kind == "refused"
    stub.mode = "500"
    before = len(stub.requests)
    with pytest.raises(ImageError) as failed:
        suggest_prompt("x", [reference()], assistant="gemini", base_url=url)
    assert failed.value.kind == "provider" and len(stub.requests) == before + 1
    with pytest.raises(ImageError) as unknown:
        suggest_prompt("x", [reference()], assistant="otro")
    assert unknown.value.kind == "invalid"
