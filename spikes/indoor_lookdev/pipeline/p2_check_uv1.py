"""UV_Lightmap 겹침 교차 검사(객체 간 포함). build_room.py가 쓴 output/blender/uv1_islands.json을 shapely로 봅니다.

    uv run python spikes/indoor_lookdev/pipeline/p2_check_uv1.py

Blender uv.select_overlap은 build_room.py에서 이미 돌립니다. 여기서는 아틀라스(A·B)마다
- 객체끼리 포함한 겹침, 0–1 밖으로 나간 UV
- 사용률, 섬 수, 섬 사이 최소 간격(px)
를 냅니다. 결과는 output/blender/uv1_check.json.
"""

from __future__ import annotations

import common

SIZES = {"A": 2048, "B": 1024}


def check(entries: dict, size: int) -> dict:
    from shapely.geometry import Polygon, box
    from shapely.ops import unary_union
    from shapely.strtree import STRtree

    faces, owners = [], []
    for name, polys in entries.items():
        for pts in polys:
            if len(pts) >= 3:
                poly = Polygon(pts).buffer(0)
                if poly.area > 0:
                    faces.append(poly)
                    owners.append(name)
    tree = STRtree(faces)
    overlaps = []
    for i, face in enumerate(faces):
        for j in tree.query(face):
            if j > i and face.intersection(faces[j]).area > 1e-9:
                overlaps.append((owners[i], owners[j]))
    outside = sum(1 for f in faces if not box(0, 0, 1, 1).buffer(1e-6).contains(f))
    merged = unary_union([f.buffer(1e-7) for f in faces])
    islands = [g for g in getattr(merged, "geoms", [merged]) if g.area > 0]
    itree = STRtree(islands)
    gap = None
    for i, island in enumerate(islands):
        nearest = [island.distance(islands[j]) for j in itree.query(island.buffer(0.05)) if j != i]
        if nearest:
            gap = min(gap, min(nearest)) if gap is not None else min(nearest)
    return {
        "faces": len(faces),
        "islands": len(islands),
        "usage": round(sum(f.area for f in faces), 4),
        "outside": outside,
        "overlap_pairs": len(overlaps),
        "overlap_examples": overlaps[:6],
        "min_gap_px": round(gap * size, 1) if gap is not None else None,
    }


def main() -> int:
    common.utf8_console()
    data = common.read_json(common.OUTPUT / "blender" / "uv1_islands.json")
    build = common.read_json(common.OUTPUT / "blender" / "build_report.json")
    result = {}
    failed = False
    for atlas, size in SIZES.items():
        entries = {name: v["faces"] for name, v in data.items() if v["atlas"] == atlas}
        if not entries:
            continue
        row = check(entries, size)
        result[atlas] = {"size_px": size, "objects": len(entries), **row}
        failed |= bool(row["overlap_pairs"] or row["outside"])
        print(f"[p2_check_uv1] 아틀라스 {atlas}({size}px): 객체 {len(entries)} · 섬 {row['islands']} · 사용률 {row['usage']:.1%} · 0–1 밖 {row['outside']} · 겹침 {row['overlap_pairs']}쌍 · 섬 사이 최소 {row['min_gap_px']}px")
    print(f"  Blender uv.select_overlap 겹친 면: {build.get('overlap_faces_select_overlap')}")
    common.write_json(common.OUTPUT / "blender" / "uv1_check.json", result)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
