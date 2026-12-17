import * as THREE from "three";

// Geometry uses a unit footprint, y=0 at the installation base and +Z facing the room.
// Scale once at the end so thin artwork, cords and textile trim survive resizing.
type Parts = { body: THREE.BufferGeometry[]; accent: THREE.BufferGeometry[]; glow: THREE.BufferGeometry[] };
type Pair = [number, number];
const box = (w: number, h: number, d: number, x: number, y: number, z: number) =>
  new THREE.BoxGeometry(w, h, d).translate(x, y, z);
const lathe = (profile: Pair[], segments = 24) =>
  new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments);
const drum = (r: number, h: number, y: number, z = 0, sides = 20) =>
  new THREE.CylinderGeometry(r, r, h, sides).translate(0, y, z);
const ring = (radius: number, tube: number, y: number, z = 0) =>
  new THREE.TorusGeometry(radius, tube, 6, 24).rotateX(Math.PI / 2).translate(0, y, z);
const face = (points: Pair[], z: number) =>
  new THREE.ShapeGeometry(new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)))).translate(0, 0, z);

function pendant(cord=.008): Parts {
  // The profile doubles back inside the shade, leaving the globe visible from below.
  const shade = lathe([
    [.085, .236], [.17, .201], [.245, .14], [.39, .094], [.487, .072],
    [.49, .086], [.464, .099], [.36, .12], [.269, .158], [.212, .212],
    [.16, .246], [.116, .257], [.085, .257], [.085, .236],
  ], 32);
  return {
    body: [shade, drum(cord, .645, .6325, 0, 8), drum(.148, .034, .983)],
    accent: [
      ring(.49, .01, .077), drum(.09, .13, .221), drum(.055, .04, .305),
      ring(.088, .012, .276), drum(.115, .02, .956), drum(.042, .026, .933),
    ],
    glow: [new THREE.SphereGeometry(.157, 20, 12).scale(1, .58, 1).translate(0, .157 * .58, 0)],
  };
}

function globe(): Parts {
  // An opal diffuser with a rolled brass collar and a rigid suspension rod.
  return {
    body:[drum(.15,.04,.98), drum(.022,.48,.72,0,10),
      lathe([[.065,.57],[.095,.49],[.27,.46],[.36,.412],[.36,.391],[.32,.391],[.22,.44],[.065,.45],[.065,.57]])],
    accent:[ring(.49,.01,.225),ring(.35,.012,.401),drum(.082,.075,.538),drum(.097,.043,.942)],
    glow:[new THREE.SphereGeometry(.49,28,16).scale(1,.225/.49,1).translate(0,.225,0)],
  };
}

function flush(): Parts {
  // A recessed canopy, rolled rim and frosted convex lens meet the ceiling at y=1.
  const casing = lathe([
    [.44, .23], [.48, .23], [.494, .28], [.496, .34], [.496, .75],
    [.486, .81], [.35, .87], [.35, 1], [0, 1], [0, .83], [.44, .83], [.44, .23],
  ], 32);
  return {
    body: [casing],
    accent: [ring(.463, .014, .23), drum(.5, .06, .555, 0, 32)],
    glow: [lathe([[0, 0], [.28, .036], [.404, .105], [.448, .18], [.454, .26], [0, .26]], 32)],
  };
}

function cove(): Parts {
  // A folded return hides the diode strip from below. The front reveal
  // catches the reflected light, with the main diffuser facing the ceiling.
  return {
    body: [
      box(1, .14, 1, 0, .07, 0), box(1, .84, .13, 0, .56, -.435),
      box(1, .69, .105, 0, .485, .4475), box(1, .095, .195, 0, .9525, .4025),
      ...[-1, 1].map(side => box(.009, .765, .765, side*.4955, .5225, .0125)),
    ],
    accent: [box(.975, .13, .53, 0, .205, -.04), box(1, .04, .122, 0, .85, .428)],
    glow: [box(.96, .12, .41, 0, .33, -.04), box(.981, .04, .075, 0, .89, .454)],
  };
}

function sconce(): Parts {
  // A shallow stepped backplate, brass arm and opal diffuser with a pair of ferrules.
  const plate = (r: number, depth: number, z: number) =>
    new THREE.CylinderGeometry(r, r, depth, 24).rotateX(Math.PI / 2).scale(1, .556, 1).translate(0, .48, z);
  const z = .09;
  const glass = lathe([
    [.21, .15], [.31, .18], [.375, .24], [.39, .3], [.39, .72],
    [.37, .78], [.3, .84], [.21, .86],
  ]).scale(.88, 1, 1.05).translate(0, 0, z);
  return {
    body: [plate(.5, .088, -.456), drum(.236, .071, .136, z), drum(.236, .068, .87, z)],
    accent: [
      plate(.428, .052, -.386), box(.095, .39, .07, 0, .306, -.34),
      box(.115, .055, .42, 0, .14, -.12), ring(.227, .018, .158, z), ring(.227, .018, .85, z),
      drum(.14, .059, .075, z), drum(.055, .05, .025, z), drum(.14, .058, .93, z), drum(.058, .044, .978, z),
    ],
    glow: [glass],
  };
}

function landscape() {
  const ink = [
    new THREE.CircleGeometry(.134, 28).scale(1, .8, 1).translate(.13, .72, .195),
    face([[-.37, .295], [-.37, .464], [-.24, .545], [-.155, .525], [.014, .411],
      [.22, .547], [.37, .494], [.37, .264], [.06, .225]], .22),
    face([[-.37, .122], [-.37, .249], [-.213, .225], [.065, .266], [.37, .339], [.37, .122]], .287),
  ];
  const dark = [
    face([[-.37, .264], [-.37, .345], [-.234, .383], [-.067, .354], [.178, .429],
      [.37, .392], [.37, .352], [.081, .272], [-.215, .245]], .257),
    face([[-.176, .167], [-.086, .675], [-.075, .777], [-.083, .674], [-.155, .167]], .316),
    box(.144, .008, .012, 0, .084, .213),
  ];
  // A tapered branch on the foreground ridge.
  for (let i = 0; i < 7; i++) {
    const y = .36 + i * .059, x = -.137 + i * .0105;
    const span = (i % 2 === 0 ? -1 : 1) * (.17 - i * .014);
    dark.push(face([[x, y], [x + span * .18, y + .057], [x + span * .52, y + .092],
      [x + span, y + .105], [x + span * .77, y + .054], [x + span * .45, y + .016]], .328));
  }
  return {ink,dark};
}

function art(study: "landscape"|"arch"|"sun" = "landscape"): Parts {
  const frame = [box(.048, 1, 1, -.476, .5, 0), box(.048, 1, 1, .476, .5, 0),
    box(.904, .038, 1, 0, .019, 0), box(.904, .038, 1, 0, .981, 0)];
  const {ink,dark}=study==="landscape" ? landscape() : study==="arch" ? {
    ink:[new THREE.CircleGeometry(.32,32,0,Math.PI).scale(1,.81,1).translate(0,.57,.22),
      box(.64,.43,.02,0,.355,.22)],
    dark:[-.15,-.05,.05,.15].map(x=>box(.027,.46,.02,x,.37,.26)),
  } : {
    ink:[new THREE.CircleGeometry(.285,32).scale(1,.81,1).translate(-.04,.62,.215)],
    dark:[0,1,2,3].map(i=>box(.68-i*.09,.045,.02,i*.045,.16+i*.075,.27)),
  };
  const both = (parts: THREE.BufferGeometry[]) => [...parts, ...parts.map(g => g.clone().rotateY(Math.PI))];
  return { body: both(ink), accent: [...frame, ...both(dark)], glow: [box(.904, .924, .34, 0, .5, 0)] };
}

function curtains(): Parts {
  const cloth: THREE.BufferGeometry[] = [];
  const rod = new THREE.CylinderGeometry(.006, .006, .976, 12).rotateZ(Math.PI / 2)
    .scale(1, .77, 11.25).translate(0, .989, 0);
  const fittings: THREE.BufferGeometry[] = [rod];
  const bands: THREE.BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    // Gather each panel into a curved waist. The lower hem relaxes toward the floor.
    const cols = 40, rows = 16;
    const panel = new THREE.PlaneGeometry(1, 1, cols, rows);
    for (let row = 0; row <= rows; row++) {
      const v = 1 - row / rows;
      const gather = Math.exp(-Math.pow((v - .406) / .228, 2));
      for (let col = 0; col <= cols; col++) {
        const u = side === 1 ? col / cols : 1 - col / cols;
        const inner = .2 - .07 * v + .163 * gather;
        const x = side * (inner + (.482 - inner) * u);
        const phase = (u * 5 + .095 * Math.sin(Math.PI * v) * Math.sin(Math.PI * u)) * Math.PI * 2;
        const wave = Math.cos(phase);
        const y = .983 * v + (1 - v) * .005 * (1 + wave);
        const z = (.382 - .188 * gather) * wave + .086 * Math.sin(v * Math.PI);
        panel.attributes.position.setXYZ(row * (cols + 1) + col, x, y, z);
      }
    }
    panel.computeVertexNormals();
    cloth.push(panel);
    fittings.push(new THREE.SphereGeometry(1, 12, 8).scale(.014, .011, .153).translate(.486 * side, .989, 0),
      box(.016, .016, .5, .462 * side, .989, -.25));
    for (let n = 0; n < 6; n++) {
      fittings.push(new THREE.TorusGeometry(.008, .0018, 5, 12).rotateY(Math.PI / 2)
        .scale(1, .77, 11.25).translate(side * (.13 + .352 * n / 5), .989, 0));
    }
    bands.push(new THREE.CylinderGeometry(.083, .082, .028, 18, 1, true).scale(1, 1, 4.9)
      .translate(side * .409, .399, .085));
  }
  return { body: cloth, accent: fittings, glow: bands };
}

function rug(): Parts {
  const trim: THREE.BufferGeometry[] = [], yarn: THREE.BufferGeometry[] = [];
  const diamond = (x: number, z: number, rx: number, rz: number, y: number) =>
    face([[-rx, 0], [0, rz], [rx, 0], [0, -rz]], 0).rotateX(-Math.PI / 2).translate(x, y, z);
  for (const side of [-1, 1]) {
    trim.push(box(.922, .12, .027, 0, .8, side * .441), box(.018, .12, .856, side * .429, .8, 0));
    yarn.push(box(.922, .12, .011, 0, .8, side * .474), box(.009, .12, .918, side * .449, .8, 0));
    for (let i = 0; i < 26; i++) {
      const width = i % 2 ? .034 : .04;
      yarn.push(box(width, .29, .02, side * (.46 + width / 2), .31, (i - 12.5) * .037));
    }
    for (let i = -4; i <= 4; i++) yarn.push(diamond(.09 * i, .363 * side, .023, .034, .84));
  }
  for (let i = -1; i <= 1; i++) {
    const x = i * .263;
    yarn.push(diamond(x, 0, .13, .284, .84), diamond(x, 0, .046, .084, 1));
    trim.push(diamond(x, 0, .094, .199, .92));
  }
  return { body: [box(.922, .76, 1, 0, .38, 0)], accent: trim, glow: yarn };
}

const builders: Record<string, () => Parts> = {
  globe_pendant: globe, wood_pendant: ()=>pendant(.019),
  arch_print: ()=>art("arch"), sun_print: ()=>art("sun"),
  flush_light: flush, cove_light: cove,
  pendant_lamp: pendant, wall_sconce: sconce, framed_art: art, linen_curtain: curtains, woven_rug: rug,
};

export const isDecor = (preset: string) => Object.hasOwn(builders, preset);

// The stored catalog preset stays stable for editing and measurement.
export function decorShape(preset:string,id?:string) {
  const match=id?.match(/^style_\d+_(\w+?)_(\d+)$/);
  if(!match)return preset;
  const [,theme,serial]=match;
  if(preset==="pendant_lamp"){
    if(theme==="lounge")return "globe_pendant";
    if(theme==="natural")return "wood_pendant";
  }
  if(preset==="framed_art"){
    if(theme==="modern")return "arch_print";
    if(theme==="lounge")return "sun_print";
    if(theme==="gallery")return ["arch_print","sun_print","framed_art"][Number(serial)%3];
  }
  return preset;
}

export function decorGeometry(preset: string, w: number, d: number, h: number) {
  if (!isDecor(preset)) return null;
  const parts = builders[preset]();
  for (const group of [parts.body, parts.accent, parts.glow]) {
    for (const part of group) part.scale(w, h, d);
  }
  return parts;
}
