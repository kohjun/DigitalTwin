"""Public collection material must be self-contained and safe to reuse in a different project."""

import pytest
from edt_api.collection_documents import EXAMPLES, new_copy, snapshot
from edt_api.design_examples import footprint, space
from edt_api.place_drafts import PlaceDraft
from edt_domain.layout_report import validate_layout
from edt_domain.schema import (
    Column,
    DoorState,
    DxfReference,
    FixedObject,
    Floor,
    FloorZone,
    InventoryItem,
    LayoutDoc,
    LayoutObject,
    NoGoZone,
    Opening,
    SafetyAsset,
    TourStop,
    VenueGeometry,
    Zone,
)
from edt_domain.walkthrough import build_walkthrough


@pytest.mark.parametrize(("slug", "seats"), [("cafe", 12), ("party", 14), ("banquet", 36)])
def test_collection_examples_have_accessible_seats_and_independent_editable_copies(slug, seats):
    geometry, doc = EXAMPLES[slug]
    report = validate_layout(geometry, doc)
    assert not report.issues
    assert report.seat_access.reachable == seats == sum(o.seat_count or 0 for o in doc.objects)
    assert build_walkthrough(geometry, doc).spawn
    venue, version, layout = new_copy("사본", slug, geometry, doc)
    assert venue.versions == [version] and layout.venue_version is version
    assert version.approved_by is None and not version.editor and not venue.assets
    revision, = layout.revisions
    assert revision.number == 0 and not revision.commands
    assert VenueGeometry.model_validate(version.geometry) == geometry
    assert LayoutDoc.model_validate(revision.doc) == doc
    revision.doc["objects"][0]["footprint"]["center"][0] = -20
    version.geometry["floors"][0]["spaces"][0]["boundary"][0][0] = -20
    assert doc.objects[0].footprint.center[0] > 0
    assert geometry.floors[0].spaces[0].boundary[0] == (0, 0)


def test_public_snapshot_keeps_selected_room_connections_and_separates_private_lookup():
    a = space("private_a", "private_name", "private_kind", 0, 0, 5, 5, 3)
    b = space("private_b", "private_name", "private_kind", 5.15, 0, 3, 5, 3)
    door = Opening(id="private_door", kind="door", space_id=a.id, edge_index=1, offset_m=2, width_m=1.2,
                   height_m=2, connects_to=b.id, passable=True, source="drawing")
    deck = FloorZone(id="private_deck", kind="private_zone", boundary=[(1, 1), (2, 1), (2, 2), (1, 2)],
                     level_m=.15, source="drawing", walkable=True)
    floor = Floor(
        id="private_id", name="private_floor", elevation_m=4.5, spaces=[a, b], openings=[door], floor_zones=[deck],
        columns=[Column(id="private_column", footprint=footprint(3, 3, .25, .25), source="drawing")],
        fixed_objects=[FixedObject(id="private_obstacle", kind="private_kind", footprint=footprint(3, 4, 2, .2),
                                   source="drawing", height_m=1.4, mobility="fixed")],
        no_go_zones=[NoGoZone(id="private_zone", boundary=[(0, 0), (.5, 0), (0, .5)], reason="private")],
        safety_assets=[SafetyAsset(id="private_asset", kind="private_kind", position=(3, 2))],
        cad_reference=DxfReference(origin=(123456, 123456), unit_code=1),
    )
    geometry = VenueGeometry(schema_version="1.0", units="m", origin_note="private_location",
                             floors=[EXAMPLES["cafe"][0].floors[0], floor],
                             inventory=[InventoryItem(kind="private", size=(1, 1), count=1)])
    chair = LayoutObject(id="private_chair", type="chair_row", label="private_label", seat_count=1,
                         footprint=footprint(1.5, 1.5, .5, .5, 32), height_m=.85, support_zone_id=deck.id,
                         model_preset="chair_wood", tags=["private"], color="#ab9d78")
    screen = LayoutObject(id="private_screen", type="screen", label="private_screen", model_preset="private_model",
                          height_m=1.7, footprint=footprint(4, 2, 1, .2), video_url="https://private.test/clip.mp4",
                          color="private_color", model_asset_id="private_file")
    layout = LayoutDoc(
        schema_version="1.0", floor_id=floor.id, objects=[chair, screen],
        door_states=[DoorState(opening_id=door.id, passable=False)],
        zones=[Zone(id="private_zone", label="private_note", polygon=[(1, 1), (1, 2), (2, 2)])],
        tour=[TourStop(label="private_tour", pos=(1, 2), heading_deg=0, pitch_deg=0)],
    )
    published, public, lookup = snapshot(geometry, layout)
    assert "private" not in published.model_dump_json() + public.model_dump_json()
    assert not published.inventory and len(published.floors) == 1
    visible = published.floors[0]
    assert visible.cad_reference is None and not visible.safety_assets
    assert (visible.openings[0].space_id, visible.openings[0].connects_to) == tuple(s.id for s in visible.spaces)
    assert public.floor_id == visible.id and public.door_states[0].opening_id == visible.openings[0].id
    assert public.objects[0].footprint == chair.footprint and public.objects[0].seat_count == 1
    assert public.objects[0].model_preset == "chair_wood" and public.objects[0].color == chair.color
    assert public.objects[0].support_zone_id == visible.floor_zones[0].id
    assert public.objects[1].model_preset is None and public.objects[1].video_url is None
    assert lookup == {"item_1": chair.id, "item_2": screen.id}
    assert layout.objects[1].model_asset_id == "private_file"


def test_place_assistant_snapshot_excludes_address_and_camera_notes():
    draft = PlaceDraft(name="private_title", address="private_address", category="cafe",
                       width_m=10, depth_m=8, floor_label="private_floor", source_label="private_label")
    geometry, layout = draft.generate()
    published, public, _ = snapshot(geometry, layout)
    assert "private" not in published.model_dump_json() + public.model_dump_json()
    assert len(layout.objects) == len(public.objects) > 0
    assert not public.tour and not public.aisle_paths and not public.dimensions
    assert not validate_layout(published, public).blocked
    with pytest.raises(ValueError, match="^공개할 층을 찾을 수 없습니다"):
        snapshot(geometry, layout.model_copy(update={"floor_id": "unknown"}))
