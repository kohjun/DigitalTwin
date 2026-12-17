// Joinus plan coordinates in metres. Reuse WalkDetails' vertex colours and
// batched materials so the fixture rows need no extra draw calls or lights.
type Turn = (
  finish: "brass" | "body" | "opal" | "glass", color: number,
  profile: [height: number, radius: number][],
  x: number, y: number, z: number, sides?: number,
) => () => unknown;

export function appendWalkFixtures(turn: Turn) {
  const bronze = 0xb9976c, brass = 0xc69b61, graphite = 0x27241f;
  // room_parts.json and build_room.py give the cable termination and the
  // 340 mm shade diameter. Leave the existing suspension and lightmap intact.
  for (const y of [4, 6.5, 9, 11.5, 14, 16.5]) {
    const x = 13.458, z = 2.55;
    // Folded lip, gently convex reflector, shoulder, and cable gland.
    turn("brass", bronze, [
      [-.035,.111],[-.037,.15],[-.04,.167],[-.039,.171],[-.036,.173],
      [-.032,.173],[-.025,.169],[.012,.15],[.061,.123],[.11,.093],
      [.154,.066],[.17,.055],[.173,.05],[.174,.026],
    ], x, y, z, 36)();
    turn("brass", graphite, [
      [.172,.033],[.178,.033],[.18,.031],[.182,.019],[.199,.019],
      [.202,.016],[.204,.01],[.21,.009],[.21,.005],
    ], x, y, z, 16)();
    // The diffuser in render_joinus.fixtures starts 42 mm below the spot.
    turn("opal", 0xffead5, [
      [-.042,0],[-.042,.104],[-.041,.108],[-.038,.113],[-.032,.116],
    ], x, y, z, 32)();
  }

  // Keep the original luminous cores. Moulded glass follows their tapered
  // envelope, with the 44 mm brass socket used by the Blender panorama.
  for (let i = 0; i < 10; i++) {
    const x = 15.593, y = 7.369 + i * .868, z = 2.3;
    turn("glass", 0xffe4ba, [
      [-.071,0],[-.07,.018],[-.067,.027],[-.061,.032],[-.052,.034],
      [-.027,.034],[.012,.029],[.031,.023],[.04,.021],[.057,.02],
    ], x, y, z, 20)();
    turn("brass", brass, [
      [.056,.017],[.056,.022],[.059,.023],[.063,.023],[.064,.021],
      [.068,.021],[.069,.022],[.101,.022],[.105,.021],[.111,.014],[.111,.006],
    ], x, y, z, 16)();
    turn("body", graphite, [[.11,.009],[.12,.009],[.124,.006],[.124,.003]], x, y, z, 12)();
  }

  // The GLB contains the table rail at 3.15 m but only the offline render
  // adds the nine downlights. Recess each lens within its dark metal bezel.
  for (let i = 0; i < 9; i++) {
    const x = 11.657, y = 6.649 + i * 1.3, z = 3.08;
    turn("body", graphite, [
      [-.057,.037],[-.064,.038],[-.065,.04],[-.065,.046],[-.062,.047],
      [.05,.047],[.054,.046],[.056,.041],[.056,.014],
    ], x, y, z, 20)();
    turn("opal", 0xfff3db, [[-.061,0],[-.061,.038],[-.055,.038]], x, y, z, 16)();
  }
}
