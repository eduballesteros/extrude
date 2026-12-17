"""Unión de varios MP4 en uno solo, sin recodificar (copia de muestras).

Pensado para los tramos de un vuelo de dron generados por separado: mismo proveedor, mismos
códecs y la misma resolución. Se copian las muestras de cada archivo tal cual y se reconstruyen
las tablas de cada pista (`stts`, `ctts`, `stss`, `stsc`, `stsz`, `stco`/`co64`), sumando las
duraciones. Si un tramo trae parámetros de códec distintos (otra `avcC`), la pista lleva varias
descripciones de muestra (`stsd` con varias entradas), algo previsto por ISO/IEC 14496-12.

Limitaciones deliberadas (devuelven `Mp4ConcatError` y el visor ofrece los tramos sueltos):
MP4 fragmentados (`moof`), `stz2`, pistas que no coinciden en número o tipo entre archivos y
escalas de tiempo de pista distintas. Las listas de edición (`edts`) se eliminan: en audio AAC
supone a lo sumo unas decenas de milisegundos de desfase.
"""

from __future__ import annotations

import struct
from dataclasses import dataclass, field

MAX_UINT32 = 0xFFFFFFFF


class Mp4ConcatError(ValueError):
    """Los archivos no se pueden unir sin recodificar."""


# --- Lectura de cajas ----------------------------------------------------------------------------


@dataclass
class Box:
    kind: bytes
    start: int  # inicio de la caja (cabecera incluida)
    body: int  # inicio del contenido
    end: int


def boxes(data: bytes, start: int = 0, end: int | None = None) -> list[Box]:
    end = len(data) if end is None else end
    found: list[Box] = []
    i = start
    while i + 8 <= end:
        size, kind = struct.unpack(">I4s", data[i : i + 8])
        head = 8
        if size == 1:
            if i + 16 > end:
                raise Mp4ConcatError("Caja MP4 truncada.")
            size = struct.unpack(">Q", data[i + 8 : i + 16])[0]
            head = 16
        elif size == 0:
            size = end - i
        if size < head or i + size > end:
            raise Mp4ConcatError("Caja MP4 con un tamaño no válido.")
        found.append(Box(kind, i, i + head, i + size))
        i += size
    return found


def child(data: bytes, parent: Box, kind: bytes) -> Box | None:
    return next((b for b in boxes(data, parent.body, parent.end) if b.kind == kind), None)


def need(box: Box | None, what: str) -> Box:
    if box is None:
        raise Mp4ConcatError(f"Falta la caja «{what}» en el MP4.")
    return box


def raw(data: bytes, box: Box) -> bytes:
    return data[box.start : box.end]


def make_box(kind: bytes, *parts: bytes) -> bytes:
    payload = b"".join(parts)
    if 8 + len(payload) > MAX_UINT32:
        raise Mp4ConcatError("El vídeo unido es demasiado grande.")
    return struct.pack(">I4s", 8 + len(payload), kind) + payload


def full_box(kind: bytes, version: int, flags: int, *parts: bytes) -> bytes:
    return make_box(kind, struct.pack(">I", (version << 24) | flags), *parts)


def version_flags(data: bytes, box: Box) -> tuple[int, int]:
    value = struct.unpack(">I", data[box.body : box.body + 4])[0]
    return value >> 24, value & 0xFFFFFF


# --- Modelo de una pista -------------------------------------------------------------------------


@dataclass
class Track:
    handler: bytes
    timescale: int
    duration: int  # en la escala de la pista (mdhd)
    entries: list[bytes]  # entradas de `stsd`, cada una una caja completa
    deltas: list[tuple[int, int]]  # stts: (número de muestras, duración)
    offsets: list[tuple[int, int]] | None  # ctts: (número de muestras, desfase sin signo)
    ctts_version: int
    sync: list[int] | None  # stss (1-based); None = todas son clave
    sizes: list[int]
    chunks: list[tuple[int, int, int]] = field(default_factory=list)  # (offset, muestras, sdi)


@dataclass
class Movie:
    data: bytes
    ftyp: bytes
    moov: Box
    timescale: int
    duration: int
    traks: list[Box]
    tracks: list[Track]


def _u32s(data: bytes, start: int, count: int) -> list[int]:
    return list(struct.unpack(f">{count}I", data[start : start + 4 * count]))


def _pairs(data: bytes, box: Box) -> list[tuple[int, int]]:
    count = struct.unpack(">I", data[box.body + 4 : box.body + 8])[0]
    values = _u32s(data, box.body + 8, 2 * count)
    return list(zip(values[0::2], values[1::2], strict=True))


def _mdhd(data: bytes, box: Box) -> tuple[int, int]:
    version, _ = version_flags(data, box)
    if version == 1:
        return struct.unpack(">IQ", data[box.body + 20 : box.body + 32])
    return struct.unpack(">II", data[box.body + 12 : box.body + 20])


def _track(data: bytes, trak: Box) -> Track:
    mdia = need(child(data, trak, b"mdia"), "mdia")
    timescale, duration = _mdhd(data, need(child(data, mdia, b"mdhd"), "mdhd"))
    hdlr = need(child(data, mdia, b"hdlr"), "hdlr")
    handler = data[hdlr.body + 8 : hdlr.body + 12]
    minf = need(child(data, mdia, b"minf"), "minf")
    stbl = need(child(data, minf, b"stbl"), "stbl")
    if child(data, stbl, b"stz2") is not None:
        raise Mp4ConcatError("El MP4 usa «stz2», que no se puede unir.")

    stsd = need(child(data, stbl, b"stsd"), "stsd")
    entries = [raw(data, b) for b in boxes(data, stsd.body + 8, stsd.end)]
    if not entries:
        raise Mp4ConcatError("La pista no describe su códec.")

    deltas = _pairs(data, need(child(data, stbl, b"stts"), "stts"))
    ctts = child(data, stbl, b"ctts")
    offsets = _pairs(data, ctts) if ctts else None
    ctts_version = version_flags(data, ctts)[0] if ctts else 0
    stss = child(data, stbl, b"stss")
    sync = None
    if stss:
        count = struct.unpack(">I", data[stss.body + 4 : stss.body + 8])[0]
        sync = _u32s(data, stss.body + 8, count)

    stsz = need(child(data, stbl, b"stsz"), "stsz")
    constant, count = struct.unpack(">II", data[stsz.body + 4 : stsz.body + 12])
    sizes = [constant] * count if constant else _u32s(data, stsz.body + 12, count)

    stco = child(data, stbl, b"stco")
    co64 = child(data, stbl, b"co64")
    if stco:
        n = struct.unpack(">I", data[stco.body + 4 : stco.body + 8])[0]
        chunk_offsets = _u32s(data, stco.body + 8, n)
    elif co64:
        n = struct.unpack(">I", data[co64.body + 4 : co64.body + 8])[0]
        chunk_offsets = list(struct.unpack(f">{n}Q", data[co64.body + 8 : co64.body + 8 + 8 * n]))
    else:
        raise Mp4ConcatError("Falta la tabla de bloques (stco/co64).")

    stsc = need(child(data, stbl, b"stsc"), "stsc")
    count = struct.unpack(">I", data[stsc.body + 4 : stsc.body + 8])[0]
    values = _u32s(data, stsc.body + 8, 3 * count)
    runs = list(zip(values[0::3], values[1::3], values[2::3], strict=True))
    chunks: list[tuple[int, int, int]] = []
    for index, (first, per_chunk, sdi) in enumerate(runs):
        last = runs[index + 1][0] - 1 if index + 1 < len(runs) else len(chunk_offsets)
        for number in range(first, last + 1):
            if not 1 <= number <= len(chunk_offsets):
                raise Mp4ConcatError("Tabla de bloques incoherente.")
            if not 1 <= sdi <= len(entries):
                raise Mp4ConcatError("Descripción de muestra inexistente.")
            chunks.append((chunk_offsets[number - 1], per_chunk, sdi))
    if sum(c[1] for c in chunks) != len(sizes):
        raise Mp4ConcatError("El número de muestras no cuadra con los bloques.")
    if sum(n for n, _ in deltas) != len(sizes):
        raise Mp4ConcatError("El número de muestras no cuadra con sus duraciones.")
    return Track(
        handler, timescale, duration, entries, deltas, offsets, ctts_version, sync, sizes, chunks
    )


def parse(data: bytes) -> Movie:
    top = boxes(data)
    if not top or top[0].kind != b"ftyp":
        raise Mp4ConcatError("El archivo no es un MP4.")
    if any(b.kind == b"moof" for b in top):
        raise Mp4ConcatError("Los MP4 fragmentados no se pueden unir.")
    moov = need(next((b for b in top if b.kind == b"moov"), None), "moov")
    mvhd = need(child(data, moov, b"mvhd"), "mvhd")
    timescale, duration = _mdhd(data, mvhd)  # mismo formato que mdhd en esos campos
    traks = [b for b in boxes(data, moov.body, moov.end) if b.kind == b"trak"]
    if not traks:
        raise Mp4ConcatError("El MP4 no tiene pistas.")
    return Movie(
        data, raw(data, top[0]), moov, timescale, duration, traks, [_track(data, t) for t in traks]
    )


# --- Escritura -----------------------------------------------------------------------------------


def _compress(pairs: list[tuple[int, int]]) -> list[tuple[int, int]]:
    out: list[tuple[int, int]] = []
    for count, value in pairs:
        if out and out[-1][1] == value:
            out[-1] = (out[-1][0] + count, value)
        elif count:
            out.append((count, value))
    return out


def _table(kind: bytes, version: int, pairs: list[tuple[int, int]]) -> bytes:
    body = b"".join(struct.pack(">II", a, b) for a, b in pairs)
    return full_box(kind, version, 0, struct.pack(">I", len(pairs)), body)


@dataclass
class _Merged:
    template: Track
    trak: Box
    entries: list[bytes] = field(default_factory=list)
    deltas: list[tuple[int, int]] = field(default_factory=list)
    offsets: list[tuple[int, int]] = field(default_factory=list)
    has_ctts: bool = False
    ctts_version: int = 0
    sync: list[int] = field(default_factory=list)
    all_sync: bool = True
    sizes: list[int] = field(default_factory=list)
    duration: int = 0  # escala de la pista
    movie_duration: int = 0  # escala de la película final
    # (archivo, offset original, muestras, sdi final, bytes del bloque) en orden de escritura
    chunks: list[tuple[int, int, int, int, int]] = field(default_factory=list)


def _stbl(track: _Merged, chunk_offsets: list[int]) -> bytes:
    stsd = full_box(b"stsd", 0, 0, struct.pack(">I", len(track.entries)), *track.entries)
    parts = [stsd, _table(b"stts", 0, _compress(track.deltas))]
    if track.has_ctts:
        parts.append(_table(b"ctts", track.ctts_version, _compress(track.offsets)))
    if not track.all_sync:
        parts.append(
            full_box(
                b"stss",
                0,
                0,
                struct.pack(">I", len(track.sync)),
                struct.pack(f">{len(track.sync)}I", *track.sync),
            )
        )
    runs: list[tuple[int, int, int]] = []
    for number, (_, _, per_chunk, sdi, _) in enumerate(track.chunks, start=1):
        if not runs or runs[-1][1:] != (per_chunk, sdi):
            runs.append((number, per_chunk, sdi))
    parts.append(
        full_box(
            b"stsc",
            0,
            0,
            struct.pack(">I", len(runs)),
            b"".join(struct.pack(">III", *run) for run in runs),
        )
    )
    parts.append(
        full_box(
            b"stsz",
            0,
            0,
            struct.pack(">II", 0, len(track.sizes)),
            struct.pack(f">{len(track.sizes)}I", *track.sizes),
        )
    )
    if chunk_offsets and max(chunk_offsets) > MAX_UINT32:
        parts.append(
            full_box(
                b"co64",
                0,
                0,
                struct.pack(">I", len(chunk_offsets)),
                struct.pack(f">{len(chunk_offsets)}Q", *chunk_offsets),
            )
        )
    else:
        parts.append(
            full_box(
                b"stco",
                0,
                0,
                struct.pack(">I", len(chunk_offsets)),
                struct.pack(f">{len(chunk_offsets)}I", *chunk_offsets),
            )
        )
    return make_box(b"stbl", *parts)


def _with_duration(data: bytes, box: Box, duration: int, offset_v0: int, offset_v1: int) -> bytes:
    """Copia de una caja completa (mvhd, tkhd, mdhd) con otra duración."""
    out = bytearray(raw(data, box))
    version, _ = version_flags(data, box)
    rel = box.body - box.start
    if version == 1:
        struct.pack_into(">Q", out, rel + offset_v1, duration)
    else:
        if duration > MAX_UINT32:
            raise Mp4ConcatError("Duración demasiado larga para el MP4.")
        struct.pack_into(">I", out, rel + offset_v0, duration)
    return bytes(out)


def _rebuild(data: bytes, box: Box, replace: dict[bytes, bytes | None]) -> bytes:
    """Copia de un contenedor sustituyendo (bytes) o quitando (None) hijos por tipo."""
    parts: list[bytes] = []
    for sub in boxes(data, box.body, box.end):
        if sub.kind in replace:
            new = replace[sub.kind]
            if new is not None:
                parts.append(new)
        else:
            parts.append(raw(data, sub))
    return make_box(box.kind, *parts)


def _moov(movie: Movie, merged: list[_Merged], duration: int, offsets: list[list[int]]) -> bytes:
    data = movie.data
    traks: list[bytes] = []
    for track, chunk_offsets in zip(merged, offsets, strict=True):
        trak = track.trak
        mdia = need(child(data, trak, b"mdia"), "mdia")
        minf = need(child(data, mdia, b"minf"), "minf")
        new_minf = _rebuild(data, minf, {b"stbl": _stbl(track, chunk_offsets)})
        mdhd = need(child(data, mdia, b"mdhd"), "mdhd")
        new_mdia = _rebuild(
            data,
            mdia,
            {b"minf": new_minf, b"mdhd": _with_duration(data, mdhd, track.duration, 16, 24)},
        )
        tkhd = need(child(data, trak, b"tkhd"), "tkhd")
        traks.append(
            _rebuild(
                data,
                trak,
                {
                    b"mdia": new_mdia,
                    b"edts": None,
                    b"tkhd": _with_duration(data, tkhd, track.movie_duration, 20, 28),
                },
            )
        )
    parts: list[bytes] = []
    pending = iter(traks)
    for sub in boxes(data, movie.moov.body, movie.moov.end):
        if sub.kind == b"trak":
            parts.append(next(pending))
        elif sub.kind == b"mvhd":
            parts.append(_with_duration(data, sub, duration, 16, 24))
        elif sub.kind != b"mvex":
            parts.append(raw(data, sub))
    return make_box(b"moov", *parts)


def concat_mp4(parts: list[bytes]) -> bytes:
    """Un único MP4 con los archivos `parts` uno detrás de otro. Uno solo se devuelve tal cual."""
    if not parts:
        raise Mp4ConcatError("No hay vídeos que unir.")
    if len(parts) == 1:
        return parts[0]
    movies = [parse(part) for part in parts]
    first = movies[0]
    handlers = [t.handler for t in first.tracks]
    merged = [_Merged(t, trak) for t, trak in zip(first.tracks, first.traks, strict=True)]
    movie_duration = 0
    for index, movie in enumerate(movies):
        if [t.handler for t in movie.tracks] != handlers:
            raise Mp4ConcatError("Los tramos no tienen las mismas pistas (vídeo/audio).")
        movie_duration += round(movie.duration * first.timescale / max(movie.timescale, 1))
        for target, track in zip(merged, movie.tracks, strict=True):
            if track.timescale != target.template.timescale:
                raise Mp4ConcatError("Los tramos usan escalas de tiempo distintas.")
            remap: dict[int, int] = {}
            for number, entry in enumerate(track.entries, start=1):
                if entry not in target.entries:
                    target.entries.append(entry)
                remap[number] = target.entries.index(entry) + 1
            base = len(target.sizes)
            target.deltas.extend(track.deltas)
            if track.offsets is not None:
                if not target.has_ctts:
                    target.has_ctts = True
                    target.offsets = [(base, 0)] if base else []
                target.offsets.extend(track.offsets)
                target.ctts_version = max(target.ctts_version, track.ctts_version)
            elif target.has_ctts:
                target.offsets.append((len(track.sizes), 0))
            if track.sync is None:
                target.sync.extend(range(base + 1, base + len(track.sizes) + 1))
            else:
                target.all_sync = False
                target.sync.extend(base + n for n in track.sync)
            sample = 0
            for offset, per_chunk, sdi in track.chunks:
                size = sum(track.sizes[sample : sample + per_chunk])
                if offset + size > len(movie.data):
                    raise Mp4ConcatError("Un bloque apunta fuera del archivo.")
                target.chunks.append((index, offset, per_chunk, remap[sdi], size))
                sample += per_chunk
            target.sizes.extend(track.sizes)
            target.duration += track.duration or sum(n * d for n, d in track.deltas)
    for target in merged:
        target.movie_duration = round(
            target.duration * first.timescale / max(target.template.timescale, 1)
        )
        if target.all_sync:
            target.sync = []

    # Orden de escritura: por archivo y, dentro de cada uno, por posición original (respeta el
    # entrelazado audio/vídeo del proveedor).
    order = sorted(
        (
            (chunk[0], chunk[1], t, c)
            for t, track in enumerate(merged)
            for c, chunk in enumerate(track.chunks)
        ),
    )
    payload_size = sum(merged[t].chunks[c][4] for _, _, t, c in order)

    def layout(start: int) -> list[list[int]]:
        offsets = [[0] * len(track.chunks) for track in merged]
        position = start
        for _, _, t, c in order:
            offsets[t][c] = position
            position += merged[t].chunks[c][4]
        return offsets

    placeholder = layout(0)
    head = len(first.ftyp) + len(_moov(first, merged, movie_duration, placeholder))
    mdat_head = 8 if payload_size + 8 <= MAX_UINT32 else 16
    offsets = layout(head + mdat_head)
    moov = _moov(first, merged, movie_duration, offsets)
    if len(first.ftyp) + len(moov) != head:  # stco → co64 cambiaría el tamaño
        offsets = layout(len(first.ftyp) + len(moov) + mdat_head)
        moov = _moov(first, merged, movie_duration, offsets)
    body = bytearray()
    for _, _, t, c in order:
        file_index, offset, _, _, size = merged[t].chunks[c]
        body += movies[file_index].data[offset : offset + size]
    if mdat_head == 8:
        mdat = struct.pack(">I4s", 8 + len(body), b"mdat")
    else:
        mdat = struct.pack(">I4sQ", 1, b"mdat", 16 + len(body))
    return first.ftyp + moov + mdat + bytes(body)


def strip_audio(data: bytes) -> bytes:
    """Quita pistas de audio sin recodificar; conserva offsets con cajas libres.

    Los bytes de audio sin pista quedan inaccesibles al reproductor.
    """
    top = boxes(data)
    if any(box.kind == b"moof" for box in top):
        raise Mp4ConcatError("No se puede quitar audio de un MP4 fragmentado.")
    moov = need(next((b for b in top if b.kind == b"moov"), None), "moov")
    parts = []
    for box in boxes(data, moov.body, moov.end):
        if box.kind == b"trak":
            mdia = need(child(data, box, b"mdia"), "mdia")
            hdlr = need(child(data, mdia, b"hdlr"), "hdlr")
            if data[hdlr.body + 8 : hdlr.body + 12] == b"soun":
                parts.append(make_box(b"free", bytes(box.end - box.start - 8)))
                continue
        parts.append(raw(data, box))
    return data[: moov.start] + make_box(b"moov", *parts) + data[moov.end :]
