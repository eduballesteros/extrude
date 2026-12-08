"""Copas densas: menos geometría conservando apoyo, procedencia e identidad editable."""

from pathlib import Path
from unittest.mock import patch

import ezdxf
import numpy as np
import pytest
from shapely.geometry import Polygon

from extrude.build import build_scene
from extrude.config import parse_config
from extrude.dxf_reader import read_dxf
from extrude.terrain import TerrainSurface


@pytest.mark.parametrize("height", [0.0, 0.1])
@pytest.mark.parametrize("radius", [0.5, 8.0])
@pytest.mark.parametrize("outside", [False, True])
def test_copa_simplificada_sigue_valle_y_conserva_identidad(
    tmp_path: Path, height: float, radius: float, outside: bool
) -> None:
    doc = ezdxf.new()
    doc.units = 6
    msp = doc.modelspace()
    for x, z in ((-20, 10), (0, 0), (20, 10)):
        msp.add_lwpolyline([(x, -20), (x, 20)], dxfattribs={"layer": "T", "elevation": z})
    angles = np.linspace(0, 2 * np.pi, 721)[:-1]
    ring = np.column_stack([radius * np.cos(angles), radius * np.sin(angles)])
    if outside:
        ring[:, 0] -= 20
    msp.add_lwpolyline(ring, close=True, dxfattribs={"layer": "V"})
    path = tmp_path / "copa.dxf"
    doc.saveas(path)
    read = read_dxf(path)
    config = parse_config(
        {
            "layers": [
                {"match": "T", "kind": "terrain"},
                {"match": "V", "kind": "vegetation", "height": height, "base_from_terrain": True},
            ]
        }
    )
    with patch("extrude.build.CANOPY_TOLERANCE_M", 0):
        before = build_scene(read, config).layers["V"]
    after = build_scene(read, config).layers["V"]
    (original,) = before.objects
    (canopy,) = after.objects
    if outside:
        np.testing.assert_array_equal(canopy.mesh.vertices, original.mesh.vertices)
    else:
        assert canopy.mesh.triangle_count < original.mesh.triangle_count / 5
    assert canopy.object_id == original.object_id
    assert canopy.sources == original.sources
    assert canopy.draped
    assert canopy.footprint is not None
    assert canopy.footprint.hausdorff_distance(Polygon(ring)) <= min(
        0.6, Polygon(ring).area ** 0.5 * 0.05
    )
    assert after.stats.ground == before.stats.ground
    assert after.stats.ground_details[0]["contact_clearance_m"] == pytest.approx([0, 0], abs=1e-5)
    terrain = TerrainSurface(
        np.array([[x, y, z] for x, z in ((-20, 10), (0, 0), (20, 10)) for y in (-20, 20)])
    )
    clearance = canopy.mesh.vertices[:, 2] - terrain.height(canopy.mesh.vertices[:, :2])
    assert clearance.min() == pytest.approx(0, abs=1e-6)
    assert clearance.max() == pytest.approx(height, abs=1e-6)
