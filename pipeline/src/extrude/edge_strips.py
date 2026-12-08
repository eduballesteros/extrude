"""Caminos dibujados solo con sus bordes → franjas rellenas.

Muchos planos dibujan un camino como dos bordes paralelos que no se cierran por los extremos y
que acaban sobre otros bordes (uniones en T). Poligonizar esa red no da los caminos: da las
manzanas que quedan entre ellos. Aquí cada borde se empareja con la línea casi paralela más
cercana y se rellena la franja entre ambos:

  1. Se muestrea cada borde cada `SAMPLE_STEP_M` y, en cada punto, se lanza un rayo a cada
     lado, perpendicular al borde, de hasta `max_width` metros.
  2. El rayo se queda con la primera línea que corta. Si esa línea no es casi paralela al
     borde (una transversal), no hay franja en ese punto.
  3. Cada borde tiene el camino a un solo lado: el lado con pareja en más puntos y, a igualdad,
     más cerca. Un camino es más estrecho que las manzanas que separa, así que el lado de la
     manzana no se rellena.
  4. Los cuadriláteros entre puntos consecutivos y sus impactos se unen; un cierre pequeño
     suelda las costuras y se descartan las astillas.

Todo en metros, en el plano XY.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np
import shapely
from numpy.typing import NDArray
from shapely.geometry import MultiPolygon, Polygon
from shapely.geometry.base import BaseGeometry

SAMPLE_STEP_M = 1.0
PARALLEL_MAX_ANGLE_DEG = 35.0
RAY_START_M = 0.05  # el rayo no empieza sobre el propio borde
SEAM_CLOSE_M = 0.6  # cierre que suelda las costuras entre cuadriláteros
MAX_WIDTH_JUMP_M = 5.0  # salto de anchura entre muestras: el rayo cambió de pareja
MIN_PIECE_AREA_M2 = 4.0
MIN_PIECE_WIDTH_M = 0.5  # anchura media 2·A/P: por debajo es una astilla del cierre
SOURCE_DISTANCE_M = 0.5


@dataclass(frozen=True, slots=True)
class Strip:
    polygon: Polygon  # metros; puede tener huecos (un camino en anillo rodea una manzana)
    lines: tuple[int, ...]  # índices de las líneas de entrada que la bordean


def strips_from_edges(lines: Sequence[NDArray[np.float64]], max_width: float) -> list[Strip]:
    """Franjas entre bordes paralelos. `lines`: arrays N×2 (o N×3) en metros; una línea cerrada
    repite el primer punto al final."""
    coords = [np.asarray(c, dtype=np.float64)[:, :2] for c in lines]
    geoms = [shapely.linestrings(c) for c in coords if len(c) >= 2]
    index = [i for i, c in enumerate(coords) if len(c) >= 2]
    if len(geoms) < 1:
        return []
    segments = _Segments(coords, index)
    if not segments.count:
        return []
    quads: list[BaseGeometry] = []
    for k, line in enumerate(geoms):
        quads.extend(_line_quads(k, coords[index[k]], line, segments, max_width))
    if not quads:
        return []
    merged = shapely.union_all(quads)
    closed = merged.buffer(SEAM_CLOSE_M, join_style="mitre").buffer(
        -SEAM_CLOSE_M, join_style="mitre"
    )
    pieces = [
        p
        for p in _polygons(closed)
        if p.area >= MIN_PIECE_AREA_M2 and 2 * p.area / p.length >= MIN_PIECE_WIDTH_M
    ]
    tree = shapely.STRtree(geoms)
    strips = []
    for piece in pieces:
        near = tree.query(piece.boundary, predicate="dwithin", distance=SOURCE_DISTANCE_M)
        strips.append(Strip(piece, tuple(sorted(index[int(i)] for i in near))))
    return strips


class _Segments:
    """Todos los segmentos rectos de las líneas, con su dirección y su línea de origen."""

    def __init__(self, coords: list[NDArray[np.float64]], index: list[int]) -> None:
        starts, ends, owner = [], [], []
        for k, i in enumerate(index):
            c = coords[i]
            keep = np.linalg.norm(c[1:] - c[:-1], axis=1) > 1e-9
            starts.append(c[:-1][keep])
            ends.append(c[1:][keep])
            owner.append(np.full(int(keep.sum()), k))
        a = np.concatenate(starts) if starts else np.empty((0, 2))
        b = np.concatenate(ends) if ends else np.empty((0, 2))
        self.count = len(a)
        self.owner = np.concatenate(owner) if owner else np.empty(0, int)
        d = b - a
        self.direction = d / np.maximum(np.linalg.norm(d, axis=1, keepdims=True), 1e-12)
        self.geoms = shapely.linestrings(np.stack([a, b], axis=1)) if self.count else []
        self.tree = shapely.STRtree(self.geoms)


@dataclass(frozen=True, slots=True)
class _Samples:
    """Puntos de muestreo de un borde, tramo a tramo: cada tramo recto usa su propia normal,
    así una esquina no inclina los rayos de los tramos que la forman."""

    points: NDArray[np.float64]
    tangent: NDArray[np.float64]
    along: NDArray[np.float64]  # distancia recorrida sobre el borde
    segment: NDArray[np.int64]  # tramo al que pertenece cada muestra

    @classmethod
    def of(cls, coords: NDArray[np.float64]) -> _Samples | None:
        a, b = coords[:-1], coords[1:]
        lengths = np.linalg.norm(b - a, axis=1)
        keep = lengths > 1e-9
        a, b, lengths = a[keep], b[keep], lengths[keep]
        if not len(a):
            return None
        counts = np.maximum(1, np.ceil(lengths / SAMPLE_STEP_M).astype(np.int64)) + 1
        segment = np.repeat(np.arange(len(a)), counts)
        first = np.repeat(np.cumsum(counts) - counts, counts)
        t = (np.arange(len(segment)) - first) / (counts[segment] - 1)
        points = a[segment] + (b - a)[segment] * t[:, None]
        tangent = ((b - a) / lengths[:, None])[segment]
        start = np.concatenate([[0.0], np.cumsum(lengths)[:-1]])
        along = start[segment] + lengths[segment] * t
        return cls(points, tangent, along, segment)


def _line_quads(
    k: int,
    coords: NDArray[np.float64],
    line: shapely.LineString,
    segments: _Segments,
    max_width: float,
) -> list[BaseGeometry]:
    samples = _Samples.of(coords)
    if samples is None:
        return []
    normal = np.stack([-samples.tangent[:, 1], samples.tangent[:, 0]], axis=1)
    closed = bool(line.is_closed)
    best: tuple[int, NDArray[np.float64]] | None = None
    for sign in (1, -1):
        dist = _cast(k, line, closed, samples, sign * normal, segments, max_width)
        hits = dist[np.isfinite(dist)]
        if not len(hits):
            continue
        if best is None or _better(hits, best[1][np.isfinite(best[1])]):
            best = (sign, dist)
    if best is None:
        return []
    sign, dist = best
    offset = sign * normal
    points = samples.points
    far = points + offset * np.where(np.isfinite(dist), dist, 0.0)[:, None]
    same = samples.segment[:-1] == samples.segment[1:]
    ok = (
        same
        & np.isfinite(dist[:-1])
        & np.isfinite(dist[1:])
        & (np.abs(np.diff(np.nan_to_num(dist))) <= MAX_WIDTH_JUMP_M)
    )
    rings = [*np.stack([points[:-1], points[1:], far[1:], far[:-1], points[:-1]], axis=1)[ok]]
    # Esquinas: entre el final de un tramo y el principio del siguiente (mismo vértice), la
    # franja se cierra en el cruce de los dos bordes desplazados
    ends = np.flatnonzero(~same)
    pairs = [(int(e), int(e) + 1) for e in ends]
    if closed and samples.segment[-1] != samples.segment[0]:
        pairs.append((len(points) - 1, 0))
    for e, s in pairs:
        if np.isfinite(dist[e]) and np.isfinite(dist[s]):
            corner = _corner(points[e], far[e], samples.tangent[e], far[s], samples.tangent[s])
            if corner is not None and np.linalg.norm(corner - points[e]) <= 2 * max_width:
                rings.append(np.array([points[e], far[e], corner, far[s], points[e]]))
    if not rings:
        return []
    quads = shapely.polygons(np.array(rings))
    valid = shapely.is_valid(quads)
    fixed = [shapely.make_valid(q) for q in quads[~valid]]
    return [q for q in quads[valid] if q.area > 0] + [g for g in fixed if g.area > 0]


def _corner(
    vertex: NDArray[np.float64],
    far_in: NDArray[np.float64],
    dir_in: NDArray[np.float64],
    far_out: NDArray[np.float64],
    dir_out: NDArray[np.float64],
) -> NDArray[np.float64] | None:
    """Cruce de las rectas desplazadas del tramo que llega y del que sale; si son casi
    paralelas (sin esquina), el punto medio."""
    cross = dir_in[0] * dir_out[1] - dir_in[1] * dir_out[0]
    if abs(cross) < 1e-3:
        return None if np.allclose(far_in, far_out) else (far_in + far_out) / 2
    delta = far_out - far_in
    t = (delta[0] * dir_out[1] - delta[1] * dir_out[0]) / cross
    return np.asarray(far_in + dir_in * t)


def _better(hits: NDArray[np.float64], other: NDArray[np.float64]) -> bool:
    if len(hits) != len(other):
        return len(hits) > len(other)
    return float(np.median(hits)) < float(np.median(other))


def _cast(
    k: int,
    line: shapely.LineString,
    closed: bool,
    samples: _Samples,
    direction: NDArray[np.float64],
    segments: _Segments,
    max_width: float,
) -> NDArray[np.float64]:
    """Distancia de cada punto a su pareja paralela en `direction`; NaN si no la hay."""
    points, tangent, along = samples.points, samples.tangent, samples.along
    rays = shapely.linestrings(
        np.stack([points + direction * RAY_START_M, points + direction * max_width], axis=1)
    )
    ray_idx, seg_idx = segments.tree.query(rays, predicate="intersects")
    dist = np.full(len(points), np.nan)
    if not len(ray_idx):
        return dist
    hit = shapely.intersection(rays[ray_idx], segments.geoms[seg_idx])
    origin = shapely.points(points[ray_idx])
    d = shapely.distance(origin, hit)
    keep = np.isfinite(d)
    own = segments.owner[seg_idx] == k
    if own.any():
        # El propio borde solo cuenta lejos del punto: caminos en U o contornos cerrados
        at = shapely.line_locate_point(line, shapely.point_on_surface(hit[own]))
        gap = np.abs(at - along[ray_idx[own]])
        if closed:
            gap = np.minimum(gap, line.length - gap)
        keep[np.flatnonzero(own)[gap < 1.5 * max_width]] = False
    ray_idx, seg_idx, d = ray_idx[keep], seg_idx[keep], d[keep]
    if not len(ray_idx):
        return dist
    order = np.lexsort((d, ray_idx))
    first = order[np.r_[True, ray_idx[order][1:] != ray_idx[order][:-1]]]
    rays_hit, segs_hit, d_hit = ray_idx[first], seg_idx[first], d[first]
    parallel = np.abs(np.einsum("ij,ij->i", segments.direction[segs_hit], tangent[rays_hit]))
    accept = parallel >= math.cos(math.radians(PARALLEL_MAX_ANGLE_DEG))
    dist[rays_hit[accept]] = d_hit[accept]
    return dist


def _polygons(geometry: BaseGeometry) -> list[Polygon]:
    if isinstance(geometry, Polygon):
        return [geometry] if not geometry.is_empty else []
    if isinstance(geometry, MultiPolygon):
        return list(geometry.geoms)
    if hasattr(geometry, "geoms"):
        return [p for g in geometry.geoms for p in _polygons(g)]
    return []
