"""Caminos dibujados solo con sus bordes → franjas entre bordes paralelos."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

import ezdxf
import numpy as np
import pytest
from shapely.geometry import Point

from extrude.build import build_scene
from extrude.config import parse_config
from extrude.dxf_reader import read_dxf
from extrude.edge_strips import strips_from_edges
from extrude.model import PolylineFeature, Provenance
from extrude.report import _warnings
from extrude.topology import build_footprints

SRC = Provenance("LWPOLYLINE", None)
PATH_W = 6.0
LENGTH = 200.0


def line(*points: tuple[float, float]) -> np.ndarray:
    return np.array(points, dtype=float)


def feature(points: np.ndarray, *, closed: bool = False) -> PolylineFeature:
    xyz = np.column_stack([points, np.zeros(len(points))])
    return PolylineFeature("C", xyz, closed, SRC)


def test_two_parallel_edges_become_one_strip() -> None:
    strips = strips_from_edges(
        [line((0, 0), (LENGTH, 0)), line((0, PATH_W), (LENGTH, PATH_W))], 35.0
    )
    assert len(strips) == 1
    assert strips[0].polygon.area == pytest.approx(LENGTH * PATH_W, rel=0.02)
    assert strips[0].lines == (0, 1)


def test_block_between_two_paths_is_not_filled() -> None:
    # Dos caminos de 6 m separados por una manzana de 30 m (< anchura máxima): cada borde
    # interior tiene pareja a ambos lados y se queda con la más cercana, la de su camino
    block = 30.0
    ys = [0.0, PATH_W, PATH_W + block, 2 * PATH_W + block]
    strips = strips_from_edges([line((0, y), (LENGTH, y)) for y in ys], 35.0)
    assert sum(s.polygon.area for s in strips) == pytest.approx(2 * LENGTH * PATH_W, rel=0.02)
    middle = Point(LENGTH / 2, PATH_W + block / 2)
    assert not any(s.polygon.contains(middle) for s in strips)


def test_edges_farther_than_max_width_are_not_paired() -> None:
    strips = strips_from_edges([line((0, 0), (LENGTH, 0)), line((0, 40), (LENGTH, 40))], 35.0)
    assert strips == []


def test_lone_line_makes_no_surface() -> None:
    assert strips_from_edges([line((0, 0), (LENGTH, 0))], 35.0) == []


def test_transverse_line_stops_the_strip() -> None:
    # Una línea perpendicular entre los bordes no es pareja: no se rellena hasta ella
    edges = [line((0, 0), (LENGTH, 0)), line((LENGTH / 2, 1), (LENGTH / 2, 30))]
    assert strips_from_edges(edges, 35.0) == []


def test_ring_path_around_a_block_keeps_the_block_as_hole() -> None:
    # Paseo perimetral: dos contornos cerrados concéntricos a 6 m; dentro, la manzana
    outer, inner = 100.0, 100.0 - 2 * PATH_W
    o = line((0, 0), (outer, 0), (outer, outer), (0, outer))
    i = line((PATH_W, PATH_W), (PATH_W + inner, PATH_W), (PATH_W + inner, PATH_W + inner))
    i = np.vstack([i, [(PATH_W, PATH_W + inner)]])
    footprints, stats = build_footprints(
        [feature(o, closed=True), feature(i, closed=True)],
        [],
        scale=1,
        tolerance=0.01,
        edge_strip_width=35.0,
    )
    assert stats.edge_strips == 1
    assert len(footprints) == 1
    polygon = footprints[0].polygon
    assert polygon.area == pytest.approx(outer**2 - inner**2, rel=0.03)
    assert len(polygon.interiors) == 1
    assert not polygon.contains(Point(outer / 2, outer / 2))


def _paths_dxf(tmp_path: Path, *, crossings: bool = False, hatch: bool = False) -> Path:
    """Doce caminos paralelos de 6 m dibujados con sus bordes, separados por manzanas de 40 m."""
    doc = ezdxf.new()
    doc.units = 6
    msp = doc.modelspace()
    pitch = PATH_W + 40.0
    for k in range(12):
        for y in (k * pitch, k * pitch + PATH_W):
            msp.add_lwpolyline([(0, y), (LENGTH, y)], dxfattribs={"layer": "CAMINOS"})
    if crossings:
        # Bordes transversales que cierran caminos y manzanas: poligonizar llenaría todo
        top = 11 * pitch + PATH_W
        for x in (0.0, LENGTH):
            msp.add_lwpolyline([(x, 0), (x, top)], dxfattribs={"layer": "CAMINOS"})
    if hatch:
        h = msp.add_hatch(dxfattribs={"layer": "CAMINOS"})
        h.paths.add_polyline_path([(0, -20), (10, -20), (10, -10), (0, -10)], is_closed=True)
    path = tmp_path / "caminos.dxf"
    doc.saveas(path)
    return path


def _road(path: Path, **rule: Any) -> Any:
    config = parse_config(
        {
            "layers": [
                {"match": "CAMINOS", "kind": "road", "height": 0.05, **rule},
                {"match": "*", "kind": "ignore"},
            ]
        }
    )
    # Una capa sin ninguna geometría no figura en el resultado
    return build_scene(read_dxf(path), config).layers.get("CAMINOS")


def _area(layer: Any) -> float:
    return sum(o.footprint.area for o in layer.objects)


def test_road_layer_of_unclosed_edges_switches_to_strips_automatically(tmp_path: Path) -> None:
    layer = _road(_paths_dxf(tmp_path))
    assert layer.stats.topology.edge_strips == 12
    assert len(layer.objects) == 12
    assert _area(layer) == pytest.approx(12 * LENGTH * PATH_W, rel=0.02)


def test_explicit_edge_strips_fill_paths_not_blocks(tmp_path: Path) -> None:
    path = _paths_dxf(tmp_path, crossings=True)
    plain = _road(path, edge_strips=False)
    strips = _road(path, edge_strips=True)
    # Sin franjas, la red cerrada rellena también las manzanas entre caminos
    assert _area(plain) > 5 * 12 * LENGTH * PATH_W
    assert _area(strips) == pytest.approx(12 * LENGTH * PATH_W, rel=0.03)


def test_edge_strips_false_keeps_the_plain_reading(tmp_path: Path) -> None:
    # Bordes paralelos que no cierran nada: la lectura normal no produce superficie
    assert _road(_paths_dxf(tmp_path), edge_strips=False) is None


def test_layers_with_hatches_are_not_switched(tmp_path: Path) -> None:
    layer = _road(_paths_dxf(tmp_path, hatch=True))
    assert layer.stats.topology.edge_strips == 0


def test_other_kinds_are_not_switched(tmp_path: Path) -> None:
    config = parse_config(
        {
            "layers": [
                {"match": "CAMINOS", "kind": "building", "height": 3},
                {"match": "*", "kind": "ignore"},
            ]
        }
    )
    assert "CAMINOS" not in build_scene(read_dxf(_paths_dxf(tmp_path)), config).layers


def test_report_explains_edge_strips() -> None:
    empty = SimpleNamespace(warnings=(), unsupported={}, failed={}, units_assumed=False)
    result = SimpleNamespace(read=empty, build=empty)
    layers = {"CAMINOS": {"topology": {"edge_strips": 12}, "edge_strip_max_width": 35.0}}
    warnings = _warnings(result, layers)  # type: ignore[arg-type]
    assert any("12 franjas" in w and "35 m" in w and "edge_strips: false" in w for w in warnings)
