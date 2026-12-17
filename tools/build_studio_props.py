"""Build the project's original, texture-free catalogue models with Blender 4.3.2.

From the repository root:
  blender --background --factory-startup --python-exit-code 1 --python tools/build_studio_props.py
Append "-- --out-dir PATH" to build a separate bundle. Existing different binaries are preserved.
"""

import argparse
import filecmp
import json
import math
import shutil
import struct
import sys
import tempfile
from pathlib import Path

import bpy
from mathutils import Vector

TOOLS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS_DIR))
import normalize_prop_glb as pipeline

PROPS_DIR = TOOLS_DIR.parent / "apps/web/public/assets/props"
MAX_TRIANGLES = 2000


class Model:
    """Independent solids share one mesh, one material and per-vertex pigment."""

    def __init__(self):
        self.vertices = []
        self.faces = []
        self.colors = []

    def solid(self, rings, color):
        start = len(self.vertices)
        sides = len(rings[0])
        pigment = tuple(int(color[i:i + 2], 16) / 255 for i in (0, 2, 4)) + (1.0,)
        for ring in rings:
            self.vertices.extend(ring)
            self.colors.extend([pigment] * sides)
        self.faces.append(tuple(start + k for k in reversed(range(sides))))
        for level in range(len(rings) - 1):
            low = start + level * sides
            for k in range(sides):
                nxt = (k + 1) % sides
                self.faces.append((low + k, low + nxt, low + sides + nxt, low + sides + k))
        top = start + (len(rings) - 1) * sides
        self.faces.append(tuple(top + k for k in range(sides)))

    def panel(self, center, size, radius, color, bevel=0.003):
        """Round-corner timber, upholstery or steel plate with a narrow bevel."""
        x, y, z = center
        width, depth, height = size
        rim = min(bevel, height / 3, radius / 2)
        rings = []
        for dz, inset in ((-height/2, rim), (-height/2 + rim, 0),
                          (height/2 - rim, 0), (height/2, rim)):
            ring = []
            for quadrant, (sx, sy) in enumerate(((1, 1), (-1, 1), (-1, -1), (1, -1))):
                cx = x + sx * (width/2 - radius)
                cy = y + sy * (depth/2 - radius)
                for i in range(3):
                    angle = (quadrant + i/2) * math.pi/2
                    ring.append((cx + (radius-inset)*math.cos(angle),
                                 cy + (radius-inset)*math.sin(angle), z + dz))
            rings.append(ring)
        self.solid(rings, color)

    def post(self, foot, tip, bottom_radius, top_radius, color, sides=8):
        axis = Vector(tip) - Vector(foot)
        rotation = axis.to_track_quat("Z", "Y")
        rings = []
        for center, radius in ((foot, bottom_radius), (tip, top_radius)):
            ring = []
            for i in range(sides):
                angle = i * math.tau / sides
                local = Vector((radius * math.cos(angle), radius * math.sin(angle), 0))
                ring.append(Vector(center) + rotation @ local)
            rings.append(ring)
        self.solid(rings, color)

    def build(self, name):
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(self.vertices, [], self.faces)
        mesh.update()
        colors = mesh.color_attributes.new(name="Pigment", type="BYTE_COLOR", domain="POINT")
        for element, color in zip(colors.data, self.colors):
            element.color_srgb = color
        material = bpy.data.materials.new("Pigment")
        material.use_nodes = True
        shader = material.node_tree.nodes.get("Principled BSDF")
        shader.inputs["Roughness"].default_value = 0.9
        pigment = material.node_tree.nodes.new("ShaderNodeVertexColor")
        pigment.layer_name = colors.name
        material.node_tree.links.new(pigment.outputs["Color"], shader.inputs["Base Color"])
        mesh.materials.append(material)
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)


def cafe_chair(m):
    oak, cane = "94694B", "DEB881"
    for sx in (-1, 1):
        for sy in (-1, 1):
            m.post((sx*.202, sy*.186, .008), (sx*.158, sy*.149, .431), .015, .023, oak)
        m.post((sx*.155, .14, .408), (sx*.175, .210, .801), .019, .016, oak)
        m.post((sx*.181, -.161, .16), (sx*.181, .161, .16), .012, .012, oak)
    m.panel((0, -.015, .429), (.46, .438, .048), .073, oak)
    m.panel((0, -.020, .454), (.415, .39, .024), .069, cane)
    # A continuous bentwood crest sweeps back around the seated visitor.
    width = .021
    sections = []
    for k in range(11):
        t = -1 + k/5
        x, y, z = t*.207, .224 - .077*t*t, .761 - .022*t*t
        sections.append([(x,y-width,z-.045), (x,y+width,z-.045),
                         (x,y+width,z+.045), (x,y-width,z+.045)])
    m.solid(sections, oak)


def party_table(m):
    oak, endgrain = "C79969", "966D4E"
    m.panel((0, 0, .723), (1.60, .80, .054), .093, oak, .009)
    # Two trestles and a stretcher leave room for chairs along both long sides.
    for x in (-.48, .48):
        m.panel((x, 0, .042), (.128,.60,.084), .036, endgrain)
        for sign in (-1, 1):
            m.post((x, sign*.218, .066), (x, sign*.075, .634), .049, .045, endgrain)
        m.panel((x, 0, .661), (.12, .62, .077), .026, endgrain)
    m.panel((0, 0, .242), (.98, .065, .083), .014, endgrain)


def banquet_table(m):
    # An ivory linen overhang has shallow scallops between the folds.
    m.post((0, 0, 0), (0, 0, .045), .36, .32, "79624D", 32)
    m.post((0, 0, .045), (0, 0, .70), .11, .085, "987752", 24)
    rings = []
    for radius, z, relief in ((.885, .49, .018), (.897, .515, .016), (.89, .68, .008),
                              (.90, .73, 0), (.892, .75, 0)):
        ring = []
        for i in range(96):
            angle = math.tau * i / 96
            fold = (1 - math.cos(12 * angle)) / 2
            r = radius - relief * fold
            ring.append((r * math.cos(angle), r * math.sin(angle), z + relief * fold))
        rings.append(ring)
    m.solid(rings, "E9DBBE")


def banquet_chair(m):
    timber, fabric = "987657", "98A492"
    for sx in (-1, 1):
        for sy in (-1, 1):
            m.post((sx*.197, sy*.19, .004), (sx*.172, sy*.163, .43), .016, .023, timber)
        m.post((sx*.173, .163, .38), (sx*.17, .213, .853), .024, .016, timber)
    m.panel((0, -.015, .426), (.46, .45, .064), .054, timber, .012)
    m.panel((0, -.018, .467), (.449, .44, .054), .065, fabric, .016)
    m.panel((0, .206, .735), (.416, .068, .275), .032, timber, .012)
    m.panel((0, .171, .738), (.371, .026, .226), .012, fabric, .005)


def cocktail_table(m):
    m.post((0, 0, 0), (0, 0, .036), .28, .255, "66766E", 32)
    m.post((0, 0, .036), (0, 0, .12), .11, .048, "AC9370", 24)
    m.post((0, 0, .12), (0, 0, 1.025), .047, .04, "AA8B65", 24)
    m.post((0, 0, .99), (0, 0, 1.041), .08, .18, "62716B", 24)
    m.post((0, 0, 1.038), (0, 0, 1.071), .345, .35, "967756", 48)
    m.post((0, 0, 1.071), (0, 0, 1.08), .35, .344, "D4B48A", 48)


def lounge_sofa(m):
    linen, shadow, timber = "A6AC96", "8E9884", "806047"
    m.panel((0,0,.104), (1.59,.65,.15), .08, timber, .013)
    m.panel((0,0,.237), (1.76,.75,.20), .09, shadow, .032)
    for x in (-.827,.827):
        m.panel((x,.004,.409), (.146,.756,.33), .065, linen, .035)
    m.panel((0,.306,.505), (1.64,.166,.50), .07, shadow, .045)
    for x in (-.50,0,.50):
        m.panel((x,-.075,.357), (.496,.59,.135), .057, linen, .032)
        m.panel((x,.203,.579), (.495,.165,.402), .06, linen, .042)


def terrace_bench(m):
    steel, cedar = "47564F", "BB875E"
    for x in (-.57,.57):
        for y in (-.168,.168):
            m.post((x,y,.004), (x,y,.421), .027, .027, steel)
        m.panel((x,0,.414), (.069,.48,.049), .018, steel)
        m.post((x,.158,.39), (x,.259,.774), .022, .022, steel)
    for i in range(4):
        m.panel((0, -.189 + i*.126,.452), (1.65,.113,.039), .021, cedar)
    for i in range(2):
        m.panel((0, .214+i*.026, .603+i*.135), (1.65,.033,.112), .013, cedar)


def terrace_planter(m):
    clay, rim, earth = "BB785F", "D19273", "5C5042"
    m.post((0,0,0), (0,0,.372), .153, .214, clay, 16)
    m.post((0,0,.352), (0,0,.395), .222, .222, rim, 16)
    m.post((0,0,.395), (0,0,.398), .195, .195, earth, 16)
    greens = ("728563", "839577", "647D60")
    for branch, (dx,dy,h) in enumerate(((.058,.032,1.46), (-.082,.03,1.2), (.07,-.061,.995))):
        m.post((dx*.15,dy*.15,.392), (dx,dy,h), .012, .005, "7E7954", 6)
        for index in range(7):
            t = .18 + index*.128
            angle = branch*2.10 + index*2.40
            direction = Vector((math.cos(angle), math.sin(angle), 0))
            side = Vector((-direction.y, direction.x, 0))
            base = Vector((dx*t,dy*t,.395+(h-.395)*t))
            length = .23 - index*.01
            mid = base + direction*length*.52 + Vector((0,0,.064))
            tip = base + direction*length + Vector((0,0,.085+index*.007))
            # Narrow cross sections keep the leaf attached to its petiole.
            sections = []
            for center, half_width in ((base,.002), (mid,.042-index*.002), (tip,.002)):
                sections.append([center+side*half_width, center+Vector((0,0,half_width*.32)),
                                 center-side*half_width, center-Vector((0,0,half_width*.09))])
            m.solid(sections, greens[(branch+index)%len(greens)])


def platform_bed(m):
    m.panel((0, 0, .13), (1.40, 1.86, .26), .045, "8A6C54")
    m.panel((0, 0, .30), (1.65, 2.12, .10), .06, "AF8C69")
    m.panel((0, .99, .56), (1.65, .14, .68), .055, "9B8067")
    m.panel((0, -.04, .44), (1.55, 1.96, .21), .075, "E9E1D2", .024)
    m.panel((0, -.34, .56), (1.54, 1.32, .12), .08, "9DAF9E", .028)
    m.panel((0, -.84, .625), (1.50, .19, .022), .055, "B98665")
    for x in (-.39, .39):
        m.panel((x, .66, .59), (.65, .38, .13), .10, "F2EDDF", .035)


def portable_hoop(m):
    m.panel((0, .42, .15), (1.08, 1.0, .30), .09, "465857", .022)
    m.post((0, .55, .22), (0, .03, 3.24), .078, .06, "647977")
    m.post((0, .32, 2.39), (0, -.32, 3.14), .041, .041, "647977")
    m.panel((0, -.32, 3.35), (1.55, .075, .95), .03, "D2D9D1")
    for x in (-.27, .27):
        m.panel((x, -.365, 3.38), (.025, .012, .31), .005, "A36C4C")
    m.panel((0, -.365, 3.53), (.56, .012, .025), .005, "A36C4C")
    m.post((0, -.35, 3.05), (0, -.53, 3.05), .035, .035, "AE6A40")
    for i in range(20):
        a, b = math.tau*i/20, math.tau*(i+1)/20
        def rim(angle, radius, z):
            return (radius*math.cos(angle), -.72+radius*math.sin(angle), z)
        m.post(rim(a, .225, 3.05), rim(b, .225, 3.05), .014, .014, "AF6745", 6)
        if i % 2 == 0:
            m.post(rim(a, .218, 3.04), rim(b, .15, 2.72), .007, .007, "E1D7BB", 5)


def portable_scoreboard(m):
    for x in (-.48, .48):
        m.panel((x, 0, .095), (.10, .58, .065), .025, "49574F")
        m.post((x, 0, .11), (x, 0, .91), .026, .026, "66796E")
        for y in (-.225, .225):
            m.post((x-.027, y, .055), (x+.027, y, .055), .055, .055, "393C38", 10)
    m.panel((0, 0, 1.185), (1.38, .135, .83), .035, "385548")
    # Four printed seven-segment digits on a cream board, built as flat solids.
    m.panel((0, -.07, 1.185), (1.29, .018, .72), .008, "E9DFBF")
    segments = [(0,.19,.14,.026), (.075,.10,.026,.14), (.075,-.10,.026,.14),
                (0,-.19,.14,.026), (-.075,-.10,.026,.14), (-.075,.10,.026,.14), (0,0,.14,.026)]
    for x, active, color in [(-.46, (0,1,6,4,3), "A5523F"), (-.22, (5,6,1,2), "A5523F"),
                             (.22, (1,2), "365546"), (.46, (0,1,2,3,4,5,6), "365546")]:
        for i in active:
            dx, dz, w, h = segments[i]
            ring = [(x+dx+sx*w/2, y, 1.185+dz+sz*h/2) for y in (-.079,-.082)
                    for sx, sz in [(-1,-1),(1,-1),(1,1),(-1,1)]]
            m.solid([ring[:4], ring[4:]], color)


def market_stall(m):
    m.panel((0, 0, .47), (2.02, .98, .92), .045, "B39472")
    m.panel((0, 0, .96), (2.18, 1.12, .08), .045, "D7B994")
    for x in (-.95, .95):
        for y in (-.45, .45):
            m.post((x, y, .94), (x, y, 2.14), .036, .036, "685C4A")
    for i in range(7):
        x0, x1 = -1.2 + i*2.4/7, -1.2 + (i+1)*2.4/7
        rings = [[(x, -.69, 2.08), (x, .69, 2.08), (x, .69, 2.18),
                  (x, 0, 2.55), (x, -.69, 2.18)] for x in (x0, x1)]
        m.solid(rings, "8C9E81" if i % 2 == 0 else "EDE2C6")


def practice_court(m):
    m.panel((0, 0, .005), (10, 16, .01), .04, "AF997C")
    for x in (-4.78, 4.78):
        m.panel((x, 0, .013), (.05, 15.56, .006), .006, "EBE3CB")
    for y in (-7.78, 0, 7.78):
        m.panel((0, y, .013), (9.58, .05, .006), .006, "EBE3CB")
    for y in (-6.3, 6.3):
        m.panel((0, y, .013), (3.3, 2.85, .006), .04, "A67E5F")
    for i in range(28):
        a, b = math.tau*i/28, math.tau*(i+1)/28
        ring = [[(r*math.cos(t), r*math.sin(t), z) for r,z in
                 ((1.10,.011),(1.15,.011),(1.15,.018),(1.10,.018))] for t in (a,b)]
        m.solid(ring, "EBE3CB")


def bar_counter(m):
    m.panel((0, 0, .055), (.67, 2.41, .11), .048, "614F42")
    m.panel((0, 0, .49), (.70, 2.45, .81), .042, "936C50")
    # Vertical flutes on the long customer-facing panel.
    for i in range(17):
        y = -1.15 + i * 2.3 / 16
        m.post((.353, y, .13), (.353, y, .87), .018, .018, "C19567", 6)
    m.panel((0, 0, .925), (.8, 2.6, .085), .065, "E0CBA8", .012)
    m.panel((-.30, 0, 1.01), (.09, 2.48, .08), .025, "AD8057")
    for y in (-.89, .89):
        m.post((.34, y, .17), (.39, y, .15), .016, .016, "846B45")
    m.post((.39, -1.05, .15), (.39, 1.05, .15), .016, .016, "B99E75", 10)


def dj_console(m):
    m.panel((0, 0, .055), (1.92, .63, .11), .06, "293739")
    m.panel((0, 0, .43), (2.07, .72, .73), .06, "47575B")
    m.panel((0, -.367, .47), (1.89, .026, .51), .012, "657579")
    m.panel((0, 0, .809), (2.2, .80, .055), .048, "364448")
    m.panel((0, .015, .86), (1.72, .51, .06), .045, "273235")
    for x in (-.55, .55):
        m.post((x, .03, .888), (x, .03, .91), .202, .197, "98A5A1", 24)
        m.post((x, .03, .908), (x, .03, .922), .158, .158, "394746", 24)
        m.post((x, .03, .921), (x, .03, .928), .043, .043, "BC9B71", 12)
    for x in (-.18, -.06, .06, .18):
        m.panel((x, -.03, .894), (.016, .19, .008), .003, "849998")
        m.panel((x, -.04 + x*.22, .912), (.055, .035, .03), .008, "BDCBC4")
        m.post((x, .144, .89), (x, .144, .95), .022, .018, "A99B82")


def poker_table(m):
    for x in (-.55, .55):
        m.panel((x, 0, .035), (.23, .67, .07), .07, "645446")
        m.post((x, 0, .06), (x, 0, .69), .09, .115, "816148", 10)
    m.panel((0, 0, .26), (1.10, .07, .09), .024, "8D7053")

    def oval(width, depth, bottom, top, color):
        rings = []
        for z, inset in ((bottom, .018), (bottom + .01, 0), (top - .008, 0), (top, .008)):
            rings.append([((width / 2 - inset) * math.cos(i * math.tau / 32),
                           (depth / 2 - inset) * math.sin(i * math.tau / 32), z) for i in range(32)])
        m.solid(rings, color)

    oval(1.95, .95, .665, .735, "987957")
    oval(2, 1, .729, .784, "534D42")
    oval(1.78, .78, .775, .8, "47745F")
    for x in (-.63, 0, .63):
        y = .439 * math.sqrt(1 - (x / .94) ** 2)
        for side in (-1, 1):
            m.post((x, side*y, .779), (x, side*y, .787), .029, .03, "B2AB95", 12)
            m.post((x, side*y, .786), (x, side*y, .789), .021, .021, "3D423A", 12)


def trail_map(m):
    for x in (-.48, .48):
        m.panel((x, 0, .035), (.20, .40, .07), .025, "51594F")
        m.panel((x, 0, .82), (.075, .075, 1.56), .012, "705742")
    m.panel((0, 0, 1.24), (1.16, .105, .76), .035, "675442")
    m.panel((0, -.055, 1.24), (1.06, .018, .66), .025, "E7E2C8")
    m.panel((0, -.067, 1.48), (.90, .013, .078), .012, "576C55")
    trail = [(-.40, -.079, 1.09), (-.21, -.079, 1.25), (.04, -.079, 1.16), (.22, -.079, 1.34), (.40, -.079, 1.29)]
    for start, end in zip(trail, trail[1:]):
        m.post(start, end, .015, .015, "B1764D")
    for x, _, z in (trail[0], trail[-1]):
        m.post((x, -.071, z), (x, -.097, z), .03, .03, "476A60", 12)
    m.panel((0, 0, 1.66), (1.22, .24, .065), .029, "747C69")


BUILDERS = {
    "cafe_chair_wood": cafe_chair, "cafe_party_table": party_table,
    "lounge_sofa_linen": lounge_sofa, "terrace_slatted_bench": terrace_bench,
    "terrace_planter": terrace_planter,
    "hotel_linen_round": banquet_table, "hotel_upholstered_chair": banquet_chair,
    "hotel_cocktail_pedestal": cocktail_table,
    "residential_platform_bed": platform_bed, "gym_portable_hoop": portable_hoop,
    "gym_portable_scoreboard": portable_scoreboard,
    "market_canvas_stall": market_stall, "gym_practice_court": practice_court, "garden_trail_map": trail_map,
    "bar_counter_oak": bar_counter, "dj_console_booth": dj_console, "holdem_poker_table": poker_table,
}


def verify(path, dimensions):
    with path.open("rb") as file:
        file.seek(12)
        length, kind = struct.unpack("<I4s", file.read(8))
        if kind != b"JSON":
            raise ValueError(f"{path.name}: missing glTF JSON chunk")
        asset = json.loads(file.read(length))
    primitives = [p for mesh in asset["meshes"] for p in mesh["primitives"]]
    if len(primitives) != 1 or "COLOR_0" not in primitives[0]["attributes"] or asset.get("textures"):
        raise ValueError(f"{path.name}: expected one vertex-colored primitive without textures")
    pipeline.clear_scene()
    pipeline.import_model(path)
    meshes = pipeline.collect_meshes()
    lo, hi = pipeline.compute_world_bounds(meshes)
    error = max(abs((hi-lo)[i]-size) for i, size in enumerate(dimensions))
    if max(error, abs(lo.z), abs((lo.x+hi.x)/2), abs((lo.y+hi.y)/2)) > .001:
        raise ValueError(f"{path.name}: bounds {tuple(lo)}..{tuple(hi)} expected {dimensions}")
    triangles = pipeline.count_triangles(meshes)
    if not 0 < triangles <= MAX_TRIANGLES:
        raise ValueError(f"{path.name}: {triangles} triangles")
    print(f"[studio] {path.name}: {dimensions} m, {triangles} triangles, {path.stat().st_size} bytes")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out-dir", type=Path, default=PROPS_DIR)
    args = parser.parse_args(sys.argv[sys.argv.index("--")+1:] if "--" in sys.argv else [])
    entries = json.loads((PROPS_DIR / "catalog.json").read_text(encoding="utf-8"))["entries"]
    catalog = {entry["id"]: entry for entry in entries}
    args.out_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        files = []
        for key, create in BUILDERS.items():
            entry = catalog[key]
            dims = entry["targetSizeM"]
            file = Path(tmp) / entry["glb"]
            pipeline.clear_scene()
            model = Model()
            create(model)
            model.build(key)
            pipeline.export_normalized_scene(
                file, width=dims[0], depth=dims[1], height=dims[2], stretch=True,
                max_tris=MAX_TRIANGLES,
            )
            verify(file, dims)
            target = args.out_dir / file.name
            if target.exists() and not filecmp.cmp(file, target, shallow=False):
                raise FileExistsError(f"{target}: existing GLB differs. Build into a separate --out-dir for review.")
            files.append((file, target))
        for file, target in files:
            try:
                destination = target.open("xb")
            except FileExistsError:
                if not filecmp.cmp(file, target, shallow=False):
                    raise
                continue
            try:
                with destination, file.open("rb") as source:
                    shutil.copyfileobj(source, destination)
            except BaseException:
                target.unlink()
                raise


if __name__ == "__main__":
    main()
