import pytest
from edt_domain.commands import CommandError, UpdateObject, apply_commands
from edt_domain.layout_report import validate_layout
from edt_domain.schema import DoorState, Floor, LayoutDoc, LayoutObject, Opening, Space, VenueGeometry


def site(door_width=1.2):
    def room(key, x, end, kind):
        return Space(
            id=key,
            name=key,
            kind=kind,
            boundary=[(x, 0), (end, 0), (end, 8), (x, 8)],
            ceiling_m=3,
            clear_height_m=3,
            source="drawing",
        )

    def door(key, edge, offset, width, target, roles):
        return Opening(
            id=key,
            space_id="hall",
            kind="door",
            edge_index=edge,
            offset_m=offset,
            width_m=width,
            height_m=2.1,
            connects_to=target,
            roles=roles,
            passable=True,
            source="drawing",
        )

    floor = Floor(
        id="ground",
        name="홀·야외",
        elevation_m=0,
        spaces=[room("hall", 0, 8, "hall"), room("deck", 8.16, 13, "outdoor")],
        openings=[
            door("entry", 0, 1, 1.8, "outside", ["main_entrance", "exit"]),
            door("link", 1, 3, door_width, "deck", []),
        ],
    )
    return VenueGeometry(schema_version="1.0", units="m", origin_note="남서쪽", floors=[floor])


def item(key, x, y, width, depth, seats=0, **options):
    return LayoutObject(
        id=key,
        label=key,
        type="prop",
        seat_count=seats,
        height_m=0.6,
        footprint={"shape": "rect", "center": (x, y), "size": (width, depth)},
        **options,
    )


def layout(*items, **kwargs):
    return LayoutDoc(schema_version="1.0", objects=list(items), **kwargs)


def test_individual_seat_positions_direction_and_furniture_rotation():
    bench = item("bench", 4, 4, 3, 0.5, 3, model_preset="terrace_bench")
    block = item("plant", 4, 3.36, 0.2, 0.24)
    d = layout(bench, block)
    row = validate_layout(site(), d).seat_access.rows[0]
    assert row.edge_index == 0 and row.reachable_ranges == [(1, 1), (3, 3)]
    assert row.reachable == 2
    reversed_bench = bench.model_copy(
        update={"footprint": bench.footprint.model_copy(update={"rotation_deg": 180})}
    )
    assert validate_layout(site(), layout(reversed_bench, block)).seat_access.reachable == 3
    assert validate_layout(site(), layout(bench)).seat_access.rows[0].reachable_ranges == [(1, 3)]


def test_doors_enforce_actual_walker_width_and_separate_missing_entry():
    seat = item("terrace", 11, 5, 1.65, 0.57, 3, model_preset="terrace_bench")
    doc = layout(seat)
    assert validate_layout(site(), doc).seat_access.reachable == 3
    narrow = validate_layout(site(0.64), doc).seat_access
    assert (narrow.blocked, narrow.unassessed) == (3, 0)

    def close(key):
        return doc.model_copy(update={"door_states": [DoorState(opening_id=key, passable=False, use=None)]})

    closed = validate_layout(site(), close("link")).seat_access
    assert closed.entry_id == "entry" and closed.rows[0].reachable == 0
    no_entry = validate_layout(site(), close("entry")).seat_access
    assert no_entry.unassessed == 3 and no_entry.rows[0].reachable is None


def test_uploaded_model_requires_explicit_side_and_can_reset_to_default():
    custom = item("custom", 4, 4, 2, 0.6, 4, model_asset_id="tenant-model", model_preset="terrace_bench")
    base = layout(custom)
    assert validate_layout(site(), base).seat_access.rows[0].status == "edge_needed"

    def change(edge):
        return UpdateObject(op="update_object", id="custom", seat_access_edge=edge)

    configured = apply_commands(base, [change(1)])
    r = validate_layout(site(), configured).seat_access.rows[0]
    assert r.reachable == 4 and r.approach_line[0][0] == pytest.approx(5.351)
    assert apply_commands(configured, [change(None)]) == base
    with pytest.raises(CommandError):
        apply_commands(base, [change(6)])


def test_clockwise_polygon_outward_and_unconfigured_legacy_report():
    poly = item("row", 4, 4, 3, 0.5, 5, seat_access_edge=1).model_dump()
    poly["footprint"] = {"shape": "polygon", "points": [(2, 4), (2, 5), (6, 5), (6, 4)]}
    doc = layout(LayoutObject.model_validate(poly))
    result = validate_layout(site(), doc)
    row = result.seat_access.rows[0]
    assert row.approach_line[0][1] == pytest.approx(5.351)
    assert row.reachable_ranges == [(1, 5)]
    old = result.model_dump(exclude={"seat_access"})
    assert type(result).model_validate(old).seat_access is None


def test_round_seats_number_counterclockwise_from_the_selected_compass_direction():
    circular = item("round", 4, 4, 1, 1, 8).model_dump()
    circular["footprint"] = {"shape": "circle", "center": (4, 4), "radius_m": 0.8}
    obstacle = item("partition", 4, 2.8, 0.14, 0.2)
    doc = layout(LayoutObject.model_validate(circular), obstacle)
    assert validate_layout(site(), doc).seat_access.rows[0].status == "first_seat_needed"
    for edge, expected in [(0, [(2, 8)]), (1, [(1, 6), (8, 8)]), (2, [(1, 4), (6, 8)])]:
        configured = apply_commands(
            doc, [UpdateObject(op="update_object", id="round", seat_access_edge=edge)]
        )
        row = validate_layout(site(), configured).seat_access.rows[0]
        assert row.reachable_ranges == expected and row.reachable == 7
        assert row.approach_circle.first_deg == edge * 90 - 90
