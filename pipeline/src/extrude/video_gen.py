"""Generación de vídeo arquitectónico con Google Gemini Omni a partir de renders del visor.

- Modo «animar» (1 fotograma): el render es el fotograma inicial y el modelo añade un
  movimiento suave de cámara, gente, vegetación y luz. Modo «transición» (2 fotogramas): vuelo
  fluido del fotograma inicial al final, ambos renders del mismo proyecto.
- Misma política que `image_gen`: la clave (`GEMINI_API_KEY`) solo existe en el servidor y solo
  viaja en la cabecera `x-goog-api-key`; una generación = una llamada de pago, sin reintentos
  automáticos; `requestId` hace idempotente el envío (doble clic = mismo trabajo).
- Gemini Omni usa la Interactions API (`POST /v1beta/interactions`): la llamada es síncrona y
  devuelve el MP4 en base64 dentro de la respuesta (o, si el servicio lo prefiere, un enlace
  `files/…` del mismo servidor que se descarga sin coste). Veo (`predictLongRunning`) se retiró
  de la Gemini API el 22-10-2026.
- El MP4 se guarda tal cual lo entrega el proveedor; sus dimensiones y duración reales se leen
  del propio archivo.
- `SimulatedVideoProvider` no usa IA ni los fotogramas: crea un MP4 H.264 de prueba (macrobloques
  I_PCM, sin dependencias) para recorrer el flujo completo sin red ni coste.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import os
import re
import struct
import threading
import time
import urllib.error
import urllib.request
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Protocol
from urllib.parse import urlsplit

from extrude.ai_providers import ProviderError
from extrude.image_gen import RETRY, ImageError, image_info
from extrude.mp4_concat import Mp4ConcatError, concat_mp4, strip_audio

MAX_PROMPT_CHARS = 2000
MAX_FRAMES = 6  # fotogramas clave de un vuelo de dron (5 tramos)
MAX_FRAME_BYTES = 12 * 1024 * 1024
MAX_VIDEO_BYTES = 120 * 1024 * 1024
MAX_FLIGHT_BYTES = 400 * 1024 * 1024  # vídeo unido de un vuelo
KEEP_JOBS = 10
# Gemini Omni admite de 3 a 15 s; con fotograma inicial + final (interpolación), de 3 a 10 s
DURATIONS = (4, 6, 8, 10)
DEFAULT_DURATION = 6
ASPECTS = ("16:9", "9:16")
RESOLUTIONS = ("360p", "720p", "1080p", "4k")
DEFAULT_RESOLUTION = "720p"
# Precio orientativo de Gemini Omni por segundo de vídeo (USD, nivel de pago estándar)
USD_PER_SECOND = {"360p": 0.023, "720p": 0.07, "1080p": 0.104, "4k": 0.209}
REQUEST_TIMEOUT_S = 120
# La generación es síncrona: la respuesta llega cuando el vídeo está hecho
GENERATE_TIMEOUT_S = 10 * 60
FIDELITY_NOTE = (
    "Gemini Omni crea un vídeo nuevo a partir de los fotogramas: se le pide conservar "
    "edificios, alturas y materiales, pero no lo garantiza. Revísalo antes de usarlo en una "
    "presentación."
)
# Instrucciones internas en inglés: es el idioma en el que Google evalúa Gemini Omni. El texto
# del usuario se envía tal cual (puede estar en español).
FIDELITY_INSTRUCTION = (
    "Photorealistic architectural visualization video of a real project. STRICT ARCHITECTURAL "
    "FIDELITY: keep exactly the buildings shown in the reference frames: their number, "
    "position, silhouette, heights, number of floors, materials, openings and proportions. Do "
    "not invent new volumes, do not remove or deform buildings, and do not change the terrain "
    "or the road layout. No text, signs, captions or watermarks."
)
ANIMATE_INSTRUCTION = (
    "Bring the first frame to life with a slow, smooth and stable camera move, people walking "
    "at a realistic scale, vegetation moving gently in the wind and natural light consistent "
    "with the shadows of the scene."
)
TRANSITION_INSTRUCTION = (
    "Create one continuous, fluid camera flight from the first frame to the last frame, both "
    "showing the same project: a single shot with no cuts that lands exactly on the framing of "
    "the last frame, with people, vegetation and light consistent along the whole move."
)
FLIGHT_INSTRUCTION = (
    "This clip is segment {segment} of {segments} of one continuous cinematic drone flight "
    "over the project. Start exactly on the first frame and end exactly on the last frame so "
    "the segments join seamlessly. Stabilized gimbal, constant speed, no zoom jumps."
)
SINGLE_SHOT = "In a single continuous shot, no scene cuts."
AUDIO_INSTRUCTION = "No dialogue, no voice-over, no music: natural ambient sound only."
NEGATIVE_PROMPT = (
    "deformed buildings, invented volumes, added or removed floors, melting geometry, abrupt "
    "cuts, text, signs, watermarks, low quality"
)
# Trayectorias de dron: etiqueta para el visor e instrucción de cámara para el modelo
TRAJECTORIES: dict[str, tuple[str, str]] = {
    "free": ("Libre (según tus indicaciones)", ""),
    "orbit": (
        "Órbita alrededor del edificio",
        "Drone camera orbiting slowly around the main building at constant altitude and "
        "distance, keeping the building centered in frame.",
    ),
    "approach": (
        "Aproximación",
        "Drone camera approaching the project from a distance in a slow, steady forward "
        "push, gently descending toward the main entrance.",
    ),
    "lateral": (
        "Travelling lateral",
        "Drone camera tracking sideways along the main facade at constant height and "
        "distance, parallel to the building.",
    ),
    "rise": (
        "Ascenso cenital",
        "Drone camera rising vertically while tilting down, ending in a top-down aerial "
        "view of the whole site.",
    ),
    "flyover": (
        "Sobrevuelo bajo",
        "Low-altitude drone flyover across the site, smooth forward motion over the roofs "
        "and public spaces.",
    ),
}
MP4 = "video/mp4"


def _env(name: str) -> str:
    return os.environ.get(name, "").strip()


class VideoError(ImageError):
    """Error con estado HTTP y un `kind` estable para el visor (mismo formato que imágenes)."""


# --- MP4: lectura de dimensiones y duración ----------------------------------------------------


def _boxes(data: bytes, start: int, end: int) -> list[tuple[bytes, int, int]]:
    """(tipo, inicio del contenido, fin) de las cajas ISO-BMFF entre `start` y `end`."""
    found: list[tuple[bytes, int, int]] = []
    i = start
    while i + 8 <= end:
        size, kind = struct.unpack(">I4s", data[i : i + 8])
        head = 8
        if size == 1:
            if i + 16 > end:
                break
            size = struct.unpack(">Q", data[i + 8 : i + 16])[0]
            head = 16
        elif size == 0:
            size = end - i
        if size < head or i + size > end:
            break
        found.append((kind, i + head, i + size))
        i += size
    return found


def mp4_info(data: bytes) -> tuple[int, int, float]:
    """(ancho, alto, segundos) leídos del MP4 (0 si el archivo no los declara)."""
    if len(data) < 12 or data[4:8] != b"ftyp":
        raise VideoError(502, "invalid", "El archivo recibido no es un vídeo MP4.", RETRY)
    width = height = 0
    seconds = 0.0
    for kind, body, end in _boxes(data, 0, len(data)):
        if kind != b"moov":
            continue
        for sub, sbody, send in _boxes(data, body, end):
            if sub == b"mvhd" and send - sbody >= 20:
                if data[sbody] == 1 and send - sbody >= 32:
                    scale, duration = struct.unpack(">IQ", data[sbody + 20 : sbody + 32])
                else:
                    scale, duration = struct.unpack(">II", data[sbody + 12 : sbody + 20])
                seconds = duration / scale if scale else 0.0
            elif sub == b"trak" and not width:
                for leaf, lbody, lend in _boxes(data, sbody, send):
                    if leaf == b"tkhd" and lend - lbody >= 84:
                        off = lbody + (88 if data[lbody] == 1 else 76)
                        if off + 8 <= lend:
                            w, h = struct.unpack(">II", data[off : off + 8])
                            width, height = w >> 16, h >> 16
    return width, height, round(seconds, 3)


# --- MP4 de prueba: H.264 Baseline con macrobloques I_PCM -------------------------------------


class _BitWriter:
    def __init__(self) -> None:
        self.out = bytearray()
        self._acc = 0
        self._bits = 0

    def u(self, value: int, bits: int) -> None:
        self._acc = (self._acc << bits) | value
        self._bits += bits
        while self._bits >= 8:
            self._bits -= 8
            self.out.append((self._acc >> self._bits) & 0xFF)
        self._acc &= (1 << self._bits) - 1

    def ue(self, value: int) -> None:
        code = value + 1
        length = code.bit_length()
        self.u(0, length - 1)
        self.u(code, length)

    def se(self, value: int) -> None:
        self.ue(2 * value - 1 if value > 0 else -2 * value)

    def align(self) -> None:
        if self._bits:
            self.u(0, 8 - self._bits)

    def raw(self, data: bytes) -> None:
        self.out.extend(data)  # solo con el flujo alineado a byte

    def trailing(self) -> bytes:
        self.u(1, 1)
        self.align()
        return bytes(self.out)


def _nal(header: int, rbsp: bytes) -> bytes:
    """Unidad NAL con bytes de prevención de emulación (00 00 0x → 00 00 03 0x)."""
    out = bytearray([header])
    zeros = 0
    for byte in rbsp:
        if zeros >= 2 and byte <= 3:
            out.append(3)
            zeros = 0
        out.append(byte)
        zeros = zeros + 1 if byte == 0 else 0
    return bytes(out)


def _box(kind: bytes, *parts: bytes) -> bytes:
    payload = b"".join(parts)
    return struct.pack(">I4s", 8 + len(payload), kind) + payload


def _full(kind: bytes, version: int, flags: int, *parts: bytes) -> bytes:
    return _box(kind, struct.pack(">I", (version << 24) | flags), *parts)


MATRIX = struct.pack(">9I", 0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000)


def encode_test_mp4(width: int, height: int, seconds: int, fps: int, seed: bytes) -> bytes:
    """MP4 H.264 reproducible por navegadores, sin codificador externo: cada fotograma es IDR
    con macrobloques I_PCM (muestras sin comprimir). Pensado para tamaños pequeños."""
    import numpy as np

    mbs_w, mbs_h = -(-width // 16), -(-height // 16)
    coded_w, coded_h = mbs_w * 16, mbs_h * 16

    sps = _BitWriter()
    sps.u(66, 8)  # Baseline
    sps.u(0xC0, 8)  # constraint_set0/1
    sps.u(30, 8)  # nivel 3.0
    sps.ue(0)  # seq_parameter_set_id
    sps.ue(0)  # log2_max_frame_num_minus4
    sps.ue(2)  # pic_order_cnt_type
    sps.ue(1)  # max_num_ref_frames
    sps.u(0, 1)  # gaps_in_frame_num_value_allowed_flag
    sps.ue(mbs_w - 1)
    sps.ue(mbs_h - 1)
    sps.u(1, 1)  # frame_mbs_only_flag
    sps.u(1, 1)  # direct_8x8_inference_flag
    crop_right, crop_bottom = (coded_w - width) // 2, (coded_h - height) // 2
    sps.u(1 if crop_right or crop_bottom else 0, 1)
    if crop_right or crop_bottom:
        for value in (0, crop_right, 0, crop_bottom):
            sps.ue(value)
    sps.u(0, 1)  # vui_parameters_present_flag
    sps_nal = _nal(0x67, sps.trailing())

    pps = _BitWriter()
    for value in (0, 0):  # pic_parameter_set_id, seq_parameter_set_id
        pps.ue(value)
    pps.u(0, 1)  # CAVLC
    pps.u(0, 1)  # bottom_field_pic_order_in_frame_present_flag
    pps.ue(0)  # num_slice_groups_minus1
    pps.ue(0)
    pps.ue(0)
    pps.u(0, 1)  # weighted_pred_flag
    pps.u(0, 2)  # weighted_bipred_idc
    for value in (0, 0, 0):  # pic_init_qp, pic_init_qs, chroma_qp_index_offset
        pps.se(value)
    pps.u(1, 1)  # deblocking_filter_control_present_flag
    pps.u(0, 1)  # constrained_intra_pred_flag
    pps.u(0, 1)  # redundant_pic_cnt_present_flag
    pps_nal = _nal(0x68, pps.trailing())

    # Fondo degradado según el prompt y una banda clara que avanza: se ve que es una prueba
    ys = np.linspace(0.0, 1.0, coded_h)[:, None]
    base_y = (60 + seed[0] % 40) + (90 + seed[1] % 40) * ys
    cb = np.full((coded_h // 2, coded_w // 2), 110 + seed[2] % 40, dtype=np.uint8)
    cr = np.full((coded_h // 2, coded_w // 2), 110 + seed[3] % 40, dtype=np.uint8)
    xs = np.arange(coded_w)[None, :]
    frames = seconds * fps
    samples: list[bytes] = []
    for index in range(frames):
        centre = (index / max(frames - 1, 1)) * (coded_w + 16) - 8
        band = np.abs(xs - centre) < max(coded_w // 10, 3)
        luma = np.clip(np.where(band, base_y + 60, base_y), 16, 235).astype(np.uint8)
        luma = np.broadcast_to(luma, (coded_h, coded_w))
        slice_ = _BitWriter()
        slice_.ue(0)  # first_mb_in_slice
        slice_.ue(7)  # slice_type I (todos)
        slice_.ue(0)  # pic_parameter_set_id
        slice_.u(0, 4)  # frame_num (IDR)
        slice_.ue(index % 2)  # idr_pic_id: distinto entre IDR consecutivos
        slice_.u(0, 1)  # no_output_of_prior_pics_flag
        slice_.u(0, 1)  # long_term_reference_flag
        slice_.se(0)  # slice_qp_delta
        slice_.ue(1)  # disable_deblocking_filter_idc
        for my in range(mbs_h):
            for mx in range(mbs_w):
                slice_.ue(25)  # mb_type I_PCM
                slice_.align()  # pcm_alignment_zero_bit
                slice_.raw(luma[my * 16 : my * 16 + 16, mx * 16 : mx * 16 + 16].tobytes())
                slice_.raw(cb[my * 8 : my * 8 + 8, mx * 8 : mx * 8 + 8].tobytes())
                slice_.raw(cr[my * 8 : my * 8 + 8, mx * 8 : mx * 8 + 8].tobytes())
        nal = _nal(0x65, slice_.trailing())
        samples.append(struct.pack(">I", len(nal)) + nal)

    scale = fps * 100
    duration_ms = seconds * 1000
    avcc = _box(
        b"avcC",
        bytes([1, 66, 0xC0, 30, 0xFF, 0xE1]),
        struct.pack(">H", len(sps_nal)),
        sps_nal,
        b"\x01",
        struct.pack(">H", len(pps_nal)),
        pps_nal,
    )
    avc1 = _box(
        b"avc1",
        b"\x00" * 6,
        struct.pack(">HHH3I", 1, 0, 0, 0, 0, 0),
        struct.pack(">HHIIIH", width, height, 0x480000, 0x480000, 0, 1),
        b"\x00" * 32,
        struct.pack(">Hh", 0x18, -1),
        avcc,
    )

    def moov(chunk_offset: int) -> bytes:
        stbl = _box(
            b"stbl",
            _full(b"stsd", 0, 0, struct.pack(">I", 1), avc1),
            _full(b"stts", 0, 0, struct.pack(">III", 1, frames, 100)),
            _full(b"stsc", 0, 0, struct.pack(">IIII", 1, 1, frames, 1)),
            _full(
                b"stsz",
                0,
                0,
                struct.pack(">II", 0, frames),
                b"".join(struct.pack(">I", len(s)) for s in samples),
            ),
            _full(b"stco", 0, 0, struct.pack(">II", 1, chunk_offset)),
        )
        minf = _box(
            b"minf",
            _full(b"vmhd", 0, 1, struct.pack(">HHHH", 0, 0, 0, 0)),
            _box(b"dinf", _full(b"dref", 0, 0, struct.pack(">I", 1), _full(b"url ", 0, 1))),
            stbl,
        )
        mdia = _box(
            b"mdia",
            _full(b"mdhd", 0, 0, struct.pack(">IIIIHH", 0, 0, scale, frames * 100, 0x55C4, 0)),
            _full(b"hdlr", 0, 0, struct.pack(">I4s3I", 0, b"vide", 0, 0, 0), b"Extrude\x00"),
            minf,
        )
        tkhd = _full(
            b"tkhd",
            0,
            3,
            struct.pack(">IIIII", 0, 0, 1, 0, duration_ms),
            struct.pack(">IIhhhH", 0, 0, 0, 0, 0, 0),
            MATRIX,
            struct.pack(">II", width << 16, height << 16),
        )
        mvhd = _full(
            b"mvhd",
            0,
            0,
            struct.pack(">IIIIIH", 0, 0, 1000, duration_ms, 0x10000, 0x100),
            b"\x00" * 10,
            MATRIX,
            b"\x00" * 24,
            struct.pack(">I", 2),
        )
        return _box(b"moov", mvhd, _box(b"trak", tkhd, mdia))

    ftyp = _box(b"ftyp", b"isom", struct.pack(">I", 512), b"isomiso2avc1mp41")
    offset = len(ftyp) + len(moov(0)) + 8
    return ftyp + moov(offset) + _box(b"mdat", *samples)


# --- Petición, plan y proveedores ---------------------------------------------------------------


@dataclass(frozen=True)
class Frame:
    """Fotograma de referencia: `start` (inicial) o `end` (final)."""

    role: str
    mime: str
    data: bytes
    width: int
    height: int


@dataclass(frozen=True)
class VideoPlan:
    mode: str  # animate | transition | flight
    duration: int  # por tramo en un vuelo
    aspect: str
    note: str | None = None
    trajectory: str = "free"
    segments: int = 1
    resolution: str | None = None
    audio: str = "ambient"
    references: tuple[Frame, ...] = ()
    segment: int = 0  # tramo en curso de un vuelo (1-based); 0 fuera de un vuelo

    @property
    def total_seconds(self) -> int:
        return self.duration * self.segments

    def as_dict(self) -> dict[str, Any]:
        return {
            "mode": self.mode,
            "durationSeconds": self.duration,
            "aspectRatio": self.aspect,
            "note": self.note,
            "trajectory": self.trajectory,
            "segments": self.segments,
            "totalSeconds": self.total_seconds,
            "resolution": self.resolution,
            "audio": self.audio,
            "references": len(self.references),
        }


@dataclass(frozen=True)
class GeneratedVideo:
    data: bytes
    model: str


Cancelled = Callable[[], bool]


class VideoProvider(Protocol):
    id: str
    name: str
    simulated: bool

    def models(self) -> list[str]: ...

    def available(self) -> str | None:
        """None si está listo; si no, el motivo (sin revelar secretos)."""

    def pricing(self) -> dict[str, Any]:
        """Resolución pedida y precio orientativo por segundo (0 si no factura)."""

    def generate(
        self, model: str, prompt: str, frames: list[Frame], plan: VideoPlan, cancelled: Cancelled
    ) -> GeneratedVideo: ...


def compose_prompt(prompt: str, plan: VideoPlan) -> str:
    """Fidelidad + modo (+ tramo y trayectoria) + audio + indicaciones del usuario."""
    parts = [FIDELITY_INSTRUCTION]
    count = 1 if plan.mode == "animate" else 2
    parts.append(
        "Image 1 is the first frame. "
        + ("Image 2 is the last frame. " if count == 2 else "There is no last frame. ")
        + (
            f"Images {count + 1} through {count + len(plan.references)} are only architectural "
            "and material references, NOT frames or camera destinations."
            if plan.references
            else "There are no additional architecture references."
        )
    )
    if plan.mode == "animate":
        parts.append(ANIMATE_INSTRUCTION)
    else:
        parts.append(TRANSITION_INSTRUCTION)
    if plan.mode == "flight" and plan.segment:
        parts.append(FLIGHT_INSTRUCTION.format(segment=plan.segment, segments=plan.segments))
    camera = TRAJECTORIES.get(plan.trajectory, ("", ""))[1]
    if camera:
        parts.append(f"Camera: {camera}")
    parts.extend([SINGLE_SHOT, AUDIO_INSTRUCTION])
    user = prompt.strip()
    if user:
        parts.append(f"User directions (may be written in Spanish): {user}")
    return "\n\n".join(parts)


# --- Google Gemini Omni (Gemini API REST, Interactions API) -------------------------------------

GEMINI_VIDEO_MODELS = ("gemini-omni-1.2-flash",)
GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta"
KEY_HEADER = "x-goog-api-key"
FILE_NAME = re.compile(r"^files/[A-Za-z0-9][A-Za-z0-9._\-]{0,127}$")


class _KeySafeRedirect(urllib.request.HTTPRedirectHandler):
    """Sigue redirecciones de la descarga sin reenviar la clave a otro servidor ni a http."""

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> urllib.request.Request | None:
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new is None:
            return None
        old, target = urlsplit(req.full_url), urlsplit(newurl)
        if old.scheme == "https" and target.scheme != "https":
            raise urllib.error.HTTPError(newurl, code, "redirección insegura", headers, fp)
        if (target.scheme, target.netloc) != (old.scheme, old.netloc):
            for name in list(new.headers):
                if name.lower() == KEY_HEADER:
                    del new.headers[name]
        return new


def _find_video(node: object, depth: int = 0) -> dict[str, Any] | None:
    """Primer bloque de vídeo de la respuesta (`steps[].content[]` o `output_video`)."""
    if depth > 8:
        return None
    if isinstance(node, dict):
        mime = node.get("mime_type") or node.get("mimeType") or ""
        is_video = node.get("type") == "video" or (
            isinstance(mime, str) and mime.startswith("video/")
        )
        if is_video and (isinstance(node.get("data"), str) or isinstance(node.get("uri"), str)):
            return node
        for key in ("output_video", "steps", "outputs", "content", "parts"):
            found = _find_video(node.get(key), depth + 1)
            if found is not None:
                return found
    elif isinstance(node, list):
        for item in node:
            found = _find_video(item, depth + 1)
            if found is not None:
                return found
    return None


class GeminiOmniProvider:
    """Gemini Omni por la Gemini API: una llamada a `interactions` que devuelve el MP4."""

    id = "gemini-omni"
    name = "Google Gemini Omni (vídeo)"
    simulated = False

    def __init__(self, base_url: str | None = None) -> None:
        self.base_url = (
            base_url or _env("EXTRUDE_GEMINI_VIDEO_BASE_URL") or GEMINI_API_BASE
        ).rstrip("/")
        self._opener = urllib.request.build_opener(_KeySafeRedirect())

    def models(self) -> list[str]:
        configured = _env("EXTRUDE_GEMINI_VIDEO_MODEL")
        return list(
            dict.fromkeys([configured, *GEMINI_VIDEO_MODELS] if configured else GEMINI_VIDEO_MODELS)
        )

    def available(self) -> str | None:
        return None if _env("GEMINI_API_KEY") else "Falta GEMINI_API_KEY en el servidor."

    @staticmethod
    def resolution() -> str:
        configured = _env("EXTRUDE_GEMINI_VIDEO_RESOLUTION")
        return configured if configured in RESOLUTIONS else DEFAULT_RESOLUTION

    def pricing(self) -> dict[str, Any]:
        resolution = self.resolution()
        return {
            "resolution": resolution,
            "usdPerSecond": USD_PER_SECOND[resolution],
            "usdPerSecondByResolution": dict(USD_PER_SECOND),
        }

    # --- HTTP --------------------------------------------------------------------------------
    def _open(self, url: str, body: bytes | None, limit: int, model: str, timeout: float) -> bytes:
        request = urllib.request.Request(  # noqa: S310 (URL https fija o de configuración)
            url,
            data=body,
            headers={"Content-Type": "application/json", KEY_HEADER: _env("GEMINI_API_KEY")},
            method="POST" if body is not None else "GET",
        )
        try:
            with self._opener.open(request, timeout=timeout) as response:
                data: bytes = response.read(limit + 1)
        except urllib.error.HTTPError as exc:
            status = exc.code
            if status in (401, 403):
                raise ProviderError(
                    "auth",
                    f"{self.name} rechazó la clave.",
                    "Revisa GEMINI_API_KEY (Gemini Omni requiere un proyecto con facturación).",
                ) from exc
            if status == 404:
                raise ProviderError(
                    "model", f"{self.name} no reconoce el modelo «{model}».", "Elige otro modelo."
                ) from exc
            if status == 429:
                raise ProviderError(
                    "quota", f"{self.name} indica límite o cuota agotada.", RETRY
                ) from exc
            if status == 400:
                raise ProviderError(
                    "rejected",
                    f"{self.name} rechazó la petición.",
                    "Prueba otra duración, otros fotogramas o reformula el prompt.",
                ) from exc
            raise ProviderError(
                "provider", f"{self.name} devolvió un error HTTP {status}.", RETRY
            ) from exc
        except TimeoutError as exc:
            raise ProviderError("timeout", f"{self.name} no respondió a tiempo.", RETRY) from exc
        except (urllib.error.URLError, OSError) as exc:
            raise ProviderError("network", f"No se pudo conectar con {self.name}.", RETRY) from exc
        if len(data) > limit:
            raise ProviderError("invalid", f"{self.name} devolvió demasiados datos.", RETRY)
        return data

    # --- generación --------------------------------------------------------------------------
    def request_body(
        self, model: str, prompt: str, frames: list[Frame], plan: VideoPlan
    ) -> dict[str, Any]:
        parts: list[dict[str, str]] = [
            {
                "type": "image",
                "data": base64.b64encode(frame.data).decode("ascii"),
                "mime_type": frame.mime,
            }
            for frame in [*frames, *plan.references]
        ]
        # Omni no tiene `negative_prompt`: lo que hay que evitar va en el propio texto
        text = f"{compose_prompt(prompt, plan)}\n\nAvoid: {NEGATIVE_PROMPT}."
        parts.append({"type": "text", "text": text})
        return {
            "model": model,
            "store": False,  # que Google no conserve la interacción (fotogramas incluidos)
            "input": parts,
            "response_format": {
                "type": "video",
                "duration": f"{plan.duration}s",
                "aspect_ratio": plan.aspect,
                "resolution": plan.resolution or self.resolution(),
            },
        }

    def generate(
        self, model: str, prompt: str, frames: list[Frame], plan: VideoPlan, cancelled: Cancelled
    ) -> GeneratedVideo:
        body = json.dumps(self.request_body(model, prompt, frames, plan)).encode("utf-8")
        # La única llamada facturable: nunca se repite automáticamente
        raw = self._open(
            f"{self.base_url}/interactions",
            body,
            MAX_VIDEO_BYTES * 4 // 3 + 1024 * 1024,
            model,
            GENERATE_TIMEOUT_S,
        )
        if cancelled():
            raise ProviderError("cancelled", "Generación cancelada.", "Vuelve a generarla.")
        try:
            payload = json.loads(raw)
        except ValueError as exc:
            raise ProviderError(
                "invalid", f"{self.name} devolvió una respuesta ilegible.", RETRY
            ) from exc
        if not isinstance(payload, dict):
            raise ProviderError("invalid", f"{self.name} devolvió una respuesta ilegible.", RETRY)
        if payload.get("error") or payload.get("status") in ("failed", "cancelled"):
            raise ProviderError(
                "rejected",
                f"{self.name} no pudo generar el vídeo.",
                "Prueba otros fotogramas, otra duración o reformula el prompt.",
            )
        video = _find_video(payload)
        if video is None:
            raise ProviderError(
                "refused",
                f"{self.name} no devolvió ningún vídeo (pudo filtrar el contenido).",
                "Reformula el prompt o usa otros fotogramas.",
            )
        if isinstance(video.get("data"), str):
            try:
                data = base64.b64decode(video["data"], validate=True)
            except (binascii.Error, ValueError) as exc:
                raise ProviderError(
                    "invalid", f"{self.name} devolvió datos corruptos.", RETRY
                ) from exc
        else:
            data = self._open(
                self._download_url(video.get("uri")),
                None,
                MAX_VIDEO_BYTES,
                model,
                REQUEST_TIMEOUT_S,
            )
        return GeneratedVideo(data, model)

    def _download_url(self, uri: object) -> str:
        """Solo se descarga del mismo servidor de la API: la clave no sale hacia otro sitio."""
        if isinstance(uri, str) and FILE_NAME.match(uri):
            return f"{self.base_url}/{uri}:download?alt=media"
        base = urlsplit(self.base_url)
        target = urlsplit(uri) if isinstance(uri, str) else None
        if target is None or (target.scheme, target.netloc) != (base.scheme, base.netloc):
            raise ProviderError("invalid", f"{self.name} devolvió un enlace no válido.", RETRY)
        return str(uri)


def _wait(seconds: float, cancelled: Cancelled) -> None:
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if cancelled():
            raise ProviderError("cancelled", "Generación cancelada.", "Vuelve a generarla.")
        time.sleep(min(0.2, max(end - time.monotonic(), 0)))


# --- Simulado ------------------------------------------------------------------------------------


class SimulatedVideoProvider:
    """MP4 de prueba local (banda que se desplaza). No es IA ni usa los fotogramas."""

    id = "simulated"
    name = "Simulado (vídeo de prueba, sin IA)"
    simulated = True
    delay_s = 1.0
    fps = 8

    def models(self) -> list[str]:
        return ["prueba-local"]

    def available(self) -> str | None:
        return None

    def pricing(self) -> dict[str, Any]:
        return {"resolution": "prueba", "usdPerSecond": 0.0}

    def generate(
        self, model: str, prompt: str, frames: list[Frame], plan: VideoPlan, cancelled: Cancelled
    ) -> GeneratedVideo:
        _wait(self.delay_s, cancelled)
        width, height = (64, 36) if plan.aspect == "16:9" else (36, 64)
        seed = hashlib.sha256(prompt.encode("utf-8")).digest()
        return GeneratedVideo(encode_test_mp4(width, height, plan.duration, self.fps, seed), model)


def default_video_providers(simulated: bool = False) -> dict[str, VideoProvider]:
    providers: dict[str, VideoProvider] = {"gemini-omni": GeminiOmniProvider()}
    if simulated or _env("EXTRUDE_AI_SIMULATED") in ("1", "true", "yes"):
        providers = {"simulated": SimulatedVideoProvider(), **providers}
    return providers


# --- Servicio ------------------------------------------------------------------------------------


@dataclass
class VideoJob:
    id: str
    owner: str | None
    request_id: str
    provider: str
    model: str
    plan: VideoPlan
    prompt_chars: int
    frames: int
    created: float = field(default_factory=time.time)
    state: str = "pending"  # pending | running | done | failed | cancelled
    error: str | None = None
    fix: str | None = None
    kind: str | None = None
    result: dict[str, Any] | None = None
    path: Path | None = None
    cancelled: bool = False
    resolution: str | None = None
    audio: str = "ambient"
    references: tuple[Frame, ...] = ()
    segment: int = 0  # tramo en curso (1-based) de un vuelo
    segment_paths: list[Path] = field(default_factory=list)

    def segment_files(self) -> list[str]:
        return [
            f"/api/videos/jobs/{self.id}/segments/{n}"
            for n in range(1, len(self.segment_paths) + 1)
        ]

    def as_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "id": self.id,
            "state": self.state,
            "provider": self.provider,
            "model": self.model,
            "requested": {**self.plan.as_dict(), "frames": self.frames},
            "status": f"/api/videos/jobs/{self.id}",
            "progress": {
                "segment": self.segment,
                "segments": self.plan.segments,
                "completed": len(self.segment_paths),
            },
        }
        if self.result is not None:
            payload["result"] = self.result
        if self.error is not None:
            payload.update(error=self.error, fix=self.fix, kind=self.kind)
            if self.segment_paths:  # tramos ya pagados de un vuelo que no terminó
                payload["segmentFiles"] = self.segment_files()
        return payload


def _frame(item: object, role: str, label: str) -> Frame:
    bad = VideoError(400, "invalid", f"El fotograma {label} no es válido.", "Vuelve a elegirlo.")
    if isinstance(item, str):
        item = {"data": item}
    if not isinstance(item, dict) or not isinstance(item.get("data"), str):
        raise bad
    encoded: str = item["data"]
    too_large = VideoError(
        413, "too_large", f"El fotograma {label} supera 12 MB.", "Usa una imagen en HD."
    )
    if len(encoded) > MAX_FRAME_BYTES * 4 // 3 + 8:
        raise too_large
    try:
        data = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise bad from exc
    if len(data) > MAX_FRAME_BYTES:
        raise too_large
    try:
        mime, width, height = image_info(data)
    except ImageError as exc:
        raise VideoError(
            400, "invalid", f"El fotograma {label} no es PNG, JPEG ni WebP.", "Elige otra imagen."
        ) from exc
    if width <= 0 or height <= 0:
        raise bad
    return Frame(role, mime, data, width, height)


def parse_frames(body: dict[str, Any]) -> list[Frame]:
    """Vuelo: `frames` (2 a 6 fotogramas clave, en orden). Si no, `startFrame` obligatorio y
    `endFrame` opcional ({"data": base64} o la cadena base64)."""
    keyframes = body.get("frames")
    if keyframes is not None:
        if not isinstance(keyframes, list) or not 2 <= len(keyframes) <= MAX_FRAMES:
            raise VideoError(
                400,
                "no_frames",
                f"Un vuelo necesita de 2 a {MAX_FRAMES} fotogramas clave.",
                "Elige las imágenes del recorrido en orden.",
            )
        return [_frame(item, "key", f"clave {n}") for n, item in enumerate(keyframes, start=1)]
    if body.get("startFrame") is None:
        raise VideoError(
            400, "no_frames", "Elige el render del fotograma inicial.", "Marca una imagen."
        )
    frames = [_frame(body["startFrame"], "start", "inicial")]
    if body.get("endFrame") is not None:
        frames.append(_frame(body["endFrame"], "end", "final"))
    return frames


class VideoService:
    """Trabajos de vídeo en un hilo; estado consultable. Un vídeo = una llamada de pago; un vuelo
    de dron = una llamada por tramo, en serie y sin reintentos, unidas en un solo MP4."""

    def __init__(
        self,
        root: Path,
        providers: dict[str, VideoProvider] | None = None,
        max_running: int = 1,
    ) -> None:
        self.root = root
        self.providers = providers if providers is not None else default_video_providers()
        self.max_running = max_running
        self._jobs: dict[str, VideoJob] = {}
        self._by_request: dict[tuple[str | None, str], str] = {}
        self._lock = threading.Lock()

    # --- consultas sin coste -------------------------------------------------------------
    def providers_payload(self) -> dict[str, Any]:
        entries = []
        for provider in self.providers.values():
            reason = provider.available()
            entries.append(
                {
                    "id": provider.id,
                    "name": provider.name,
                    "models": provider.models(),
                    "simulated": provider.simulated,
                    "available": reason is None,
                    "reason": reason,
                    "pricing": provider.pricing(),
                }
            )
        return {
            "providers": entries,
            "limits": {
                "maxPromptChars": MAX_PROMPT_CHARS,
                "maxFrames": MAX_FRAMES,
                "maxReferences": 4,
                "maxFrameBytes": MAX_FRAME_BYTES,
                "maxVideoBytes": MAX_VIDEO_BYTES,
            },
            "durations": list(DURATIONS),
            "defaultDuration": DEFAULT_DURATION,
            "aspectRatios": list(ASPECTS),
            "trajectories": [
                {"id": key, "label": label} for key, (label, _) in TRAJECTORIES.items()
            ],
            "fidelityNote": FIDELITY_NOTE,
        }

    def _provider(self, provider_id: object, model: object) -> tuple[VideoProvider, str]:
        provider = self.providers.get(provider_id) if isinstance(provider_id, str) else None
        if provider is None:
            raise VideoError(
                400, "unknown_provider", "Proveedor de vídeo desconocido.", "Elige otro."
            )
        reason = provider.available()
        if reason:
            raise VideoError(503, "unavailable", f"{provider.name} no está disponible.", reason)
        name = model.strip() if isinstance(model, str) else ""
        if not name:
            name = provider.models()[0]
        if len(name) > 100 or not all(c.isalnum() or c in "._-" for c in name):
            raise VideoError(400, "model", "Nombre de modelo no válido.", "Elige uno de la lista.")
        return provider, name

    @staticmethod
    def plan(body: dict[str, Any], frames: list[Frame]) -> VideoPlan:
        raw = body.get("durationSeconds", DEFAULT_DURATION)
        if raw is None:
            raw = DEFAULT_DURATION
        if isinstance(raw, bool) or raw not in DURATIONS:
            raise VideoError(400, "invalid", "Duración no válida.", "Elige 4, 6, 8 o 10 segundos.")
        duration = int(raw)
        aspect = body.get("aspectRatio")
        if aspect is None:
            start = frames[0]
            aspect = "9:16" if start.height > start.width else "16:9"
        elif aspect not in ASPECTS:
            raise VideoError(400, "invalid", "Formato no válido.", "Elige 16:9 o 9:16.")
        resolution = body.get("resolution", GeminiOmniProvider.resolution())
        if not isinstance(resolution, str) or resolution not in RESOLUTIONS:
            raise VideoError(
                400, "invalid", "Resolución no válida.", "Elige 360p, 720p, 1080p o 4k."
            )
        audio = body.get("audio", "ambient")
        if audio not in ("ambient", "silent"):
            raise VideoError(
                400, "invalid", "Audio no válido.", "Elige Sin sonido o Solo ambiente."
            )
        refs = body.get("references", [])
        if not isinstance(refs, list) or len(refs) > 4:
            raise VideoError(
                400, "invalid", "Se admiten hasta 4 referencias.", "Quita referencias adicionales."
            )
        references = tuple(
            _frame(item, "reference", f"de referencia {n}") for n, item in enumerate(refs, 1)
        )
        trajectory = body.get("trajectory") or "free"
        if trajectory not in TRAJECTORIES:
            raise VideoError(400, "invalid", "Trayectoria no válida.", "Elige una de la lista.")
        if frames[0].role == "key":
            return VideoPlan(
                "flight",
                duration,
                str(aspect),
                trajectory=trajectory,
                segments=len(frames) - 1,
                resolution=resolution,
                audio=audio,
                references=references,
            )
        mode = "animate" if len(frames) == 1 else "transition"
        return VideoPlan(
            mode,
            duration,
            str(aspect),
            trajectory=trajectory,
            resolution=resolution,
            audio=audio,
            references=references,
        )

    # --- generación ----------------------------------------------------------------------
    def start(self, body: dict[str, Any], owner: str | None) -> dict[str, Any]:
        request_id = body.get("requestId")
        if not isinstance(request_id, str) or not (8 <= len(request_id) <= 64):
            raise VideoError(400, "invalid", "Falta el identificador de la solicitud.", "Recarga.")
        with self._lock:
            known = self._by_request.get((owner, request_id))
            if known and known in self._jobs:
                return self._jobs[known].as_dict()  # doble clic o reenvío: mismo trabajo
        prompt = body.get("prompt", "")
        if prompt is None:
            prompt = ""
        if not isinstance(prompt, str):
            raise VideoError(400, "invalid", "Prompt no válido.", "Escribe texto.")
        if len(prompt) > MAX_PROMPT_CHARS:
            raise VideoError(
                400, "too_long", f"El prompt supera {MAX_PROMPT_CHARS} caracteres.", "Acórtalo."
            )
        provider, model = self._provider(body.get("provider"), body.get("model"))
        frames = parse_frames(body)
        plan = self.plan(body, frames)
        job = VideoJob(
            uuid.uuid4().hex, owner, request_id, provider.id, model, plan, len(prompt), len(frames)
        )
        with self._lock:
            known = self._by_request.get((owner, request_id))
            if known and known in self._jobs:
                return self._jobs[known].as_dict()
            running = sum(j.state in ("pending", "running") for j in self._jobs.values())
            if running >= self.max_running:
                raise VideoError(
                    429,
                    "busy",
                    "Ya hay un vídeo generándose en el servidor.",
                    "Espera a que termine y vuelve a pulsar Generar.",
                )
            self._jobs[job.id] = job
            self._by_request[(owner, request_id)] = job.id
        threading.Thread(
            target=self._run,
            args=(job, provider, prompt, frames),
            daemon=True,
            name=f"extrude-video-{job.id[:8]}",
        ).start()
        return job.as_dict()

    def _generate(
        self, job: VideoJob, provider: VideoProvider, prompt: str, frames: list[Frame]
    ) -> tuple[bytes, str]:
        """MP4 final y modelo. En un vuelo, un tramo por pareja de fotogramas clave."""
        if job.plan.mode != "flight":
            job.segment = 1
            generated = provider.generate(
                job.model, prompt, frames, job.plan, lambda: job.cancelled
            )
            return generated.data, generated.model
        model = job.model
        self.root.mkdir(parents=True, exist_ok=True)
        for index in range(job.plan.segments):
            if job.cancelled:
                raise ProviderError("cancelled", "Generación cancelada.", "Vuelve a generarla.")
            job.segment = index + 1
            plan = replace(job.plan, segment=index + 1)
            pair = [frames[index], frames[index + 1]]
            # Una llamada de pago por tramo: nunca se repite sola
            generated = provider.generate(model, prompt, pair, plan, lambda: job.cancelled)
            if len(generated.data) > MAX_VIDEO_BYTES:
                raise ProviderError("invalid", "Un tramo recibido es demasiado grande.", RETRY)
            if job.plan.audio == "silent":
                try:
                    generated = replace(generated, data=strip_audio(generated.data))
                except Mp4ConcatError as exc:
                    raise ProviderError(
                        "audio", "No se pudo quitar el sonido del tramo.", "Usa Solo ambiente."
                    ) from exc
            mp4_info(generated.data)  # valida que sea MP4 antes de guardarlo
            path = self.root / f"{job.id}_{index + 1}.mp4"
            path.write_bytes(generated.data)
            job.segment_paths.append(path)
            model = generated.model
        parts = [path.read_bytes() for path in job.segment_paths]
        try:
            return concat_mp4(parts), model
        except Mp4ConcatError as exc:
            print(f"[extrude serve] No se pudieron unir los tramos: {exc}", flush=True)
            job.result = {"joined": False}
            return parts[0], model

    def _run(
        self, job: VideoJob, provider: VideoProvider, prompt: str, frames: list[Frame]
    ) -> None:
        job.state = "running"
        started = time.monotonic()
        try:
            data, model = self._generate(job, provider, prompt, frames)
            if job.plan.audio == "silent":
                try:
                    data = strip_audio(data)
                except Mp4ConcatError as exc:
                    raise ProviderError(
                        "audio", "No se pudo quitar el sonido del MP4.", "Usa Solo ambiente."
                    ) from exc
            limit = MAX_FLIGHT_BYTES if job.plan.mode == "flight" else MAX_VIDEO_BYTES
            if len(data) > limit:
                raise ProviderError("invalid", "El vídeo recibido es demasiado grande.", RETRY)
            width, height, seconds = mp4_info(data)
            if job.cancelled:
                job.state = "cancelled"
                return
            joined = (job.result or {}).get("joined", True)
            self.root.mkdir(parents=True, exist_ok=True)
            path = self.root / f"{job.id}.mp4"
            path.write_bytes(data)
            job.path = path
            job.result = {
                "mime": MP4,
                "width": width or None,
                "height": height or None,
                "durationSeconds": seconds or float(job.plan.total_seconds),
                "bytes": len(data),
                "model": model,
                "file": f"/api/videos/jobs/{job.id}/file",
                "simulated": provider.simulated,
                "joined": joined,
                "segmentFiles": job.segment_files(),
            }
            job.state = "done"
        except (ProviderError, ImageError) as exc:
            job.error, job.fix, job.kind = exc.problem, exc.fix, exc.kind
            if job.segment_paths and not job.cancelled:
                done, total = len(job.segment_paths), job.plan.segments
                job.fix = (
                    f"{exc.fix} Los {done} de {total} tramos ya generados se pueden descargar."
                    if done > 1
                    else f"{exc.fix} El primer tramo ya generado se puede descargar."
                )
            job.state = "cancelled" if job.cancelled else "failed"
        except Exception as exc:  # el hilo no debe morir en silencio: el visor espera un estado
            print(f"[extrude serve] Error inesperado generando vídeo: {exc!r}", flush=True)
            job.error, job.fix, job.kind = (
                "Error inesperado al generar el vídeo.",
                RETRY,
                "internal",
            )
            job.state = "failed"
        finally:
            self._log(job, time.monotonic() - started)
            self._prune()

    def _log(self, job: VideoJob, seconds: float) -> None:
        """Registro sin prompt ni fotogramas: proveedor, modelo, modo, estado y tamaño."""
        entry = {
            "at": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "provider": job.provider,
            "model": job.model,
            "state": job.state,
            "kind": job.kind,
            "mode": job.plan.mode,
            "trajectory": job.plan.trajectory,
            "frames": job.frames,
            "segments": job.plan.segments,
            "segmentsDone": len(job.segment_paths) if job.plan.mode == "flight" else None,
            "resolution": job.plan.resolution,  # None = la de EXTRUDE_GEMINI_VIDEO_RESOLUTION
            "audio": job.plan.audio,
            "references": len(job.plan.references),
            "durationSeconds": job.plan.duration,
            "aspectRatio": job.plan.aspect,
            "promptChars": job.prompt_chars,
            "bytes": job.result.get("bytes") if job.result else None,
            "seconds": round(seconds, 2),
        }
        try:
            self.root.mkdir(parents=True, exist_ok=True)
            with (self.root / "log.jsonl").open("a", encoding="utf-8") as handle:
                handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
        except OSError:
            pass

    def _prune(self) -> None:
        with self._lock:
            finished = sorted(
                (j for j in self._jobs.values() if j.state not in ("pending", "running")),
                key=lambda j: j.created,
            )
            for old in finished[: max(len(finished) - KEEP_JOBS, 0)]:
                self._jobs.pop(old.id, None)
                self._by_request.pop((old.owner, old.request_id), None)
                for path in [old.path, *old.segment_paths]:
                    if path is not None:
                        path.unlink(missing_ok=True)

    def get(self, job_id: str, owner: str | None) -> VideoJob:
        with self._lock:
            job = self._jobs.get(job_id)
        if job is None or job.owner != owner:
            raise VideoError(
                404,
                "not_found",
                "Ese vídeo ya no está en el servidor.",
                "Si no llegó a guardarse en tu biblioteca, vuelve a generarlo.",
            )
        return job

    def cancel(self, job_id: str, owner: str | None) -> dict[str, Any]:
        """Deja de esperar y descarta el resultado. El proveedor puede terminar (y facturar)."""
        job = self.get(job_id, owner)
        if job.state in ("pending", "running"):
            job.cancelled = True
            job.state = "cancelled"
        return job.as_dict()

    def file(self, job_id: str, owner: str | None, segment: int | None = None) -> tuple[bytes, str]:
        """MP4 final o, con `segment`, uno de los tramos de un vuelo (también si falló)."""
        job = self.get(job_id, owner)
        missing = VideoError(
            404, "not_found", "El vídeo no está disponible.", "Vuelve a generarlo."
        )
        if segment is not None:
            if not 1 <= segment <= len(job.segment_paths):
                raise missing
            path = job.segment_paths[segment - 1]
            if not path.is_file():
                raise missing
            return path.read_bytes(), MP4
        if job.state != "done" or job.path is None or not job.path.is_file():
            raise missing
        return job.path.read_bytes(), MP4
