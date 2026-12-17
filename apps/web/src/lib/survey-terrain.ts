export type SurveyMesh = { points: number[][]; faces: number[][] };
type ContourPoint = [number, number];
type Contour = { height: number; segments: [ContourPoint, ContourPoint][] };
const contourCache = new WeakMap<SurveyMesh, { interval: number; lines: Contour[] }>();

/** Survey elevations are floor-relative metres. Limit the number of isolines at every site scale. */
export function surveyContours(survey: SurveyMesh) {
  const cached = contourCache.get(survey);
  if (cached) return cached;
  const zs = survey.points.map(p => p[2]), low = Math.min(...zs), high = Math.max(...zs);
  const target = Math.max((high - low) / 8, .001), decade = 10 ** Math.floor(Math.log10(target));
  const interval = ([1, 2, 5, 10].find(m => m * decade >= target) ?? 10) * decade;
  const lines: Contour[] = [];
  const first = Math.floor(low / interval) + 1;
  for (let index = 0; index < 9; index++) {
    const height = (first + index) * interval, segments: Contour["segments"] = [];
    if (height >= high) break;
    if (height <= low) continue;
    const levelEdges = new Set<string>();
    for (const face of survey.faces) {
      const points = face.map(i => survey.points[i]);
      if (points.every(p => p[2] === height)) continue;
      const hits: ContourPoint[] = [];
      for (let i = 0; i < 3; i++) {
        const j = (i + 1) % 3, a = points[i], b = points[j];
        if (a[2] === height && b[2] === height) {
          const key = Math.min(face[i], face[j]) + "," + Math.max(face[i], face[j]);
          if (!levelEdges.has(key)) segments.push([[a[0], a[1]], [b[0], b[1]]]);
          levelEdges.add(key); hits.length = 0; break;
        }
        if (a[2] === height) hits.push([a[0], a[1]]);
        else if ((a[2] < height && b[2] > height) || (b[2] < height && a[2] > height)) {
          const t = (height - a[2]) / (b[2] - a[2]);
          hits.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
        }
      }
      if (hits.length === 2) segments.push([hits[0], hits[1]]);
    }
    if (segments.length) lines.push({ height, segments });
  }
  const data = { interval, lines };
  contourCache.set(survey, data);
  return data;
}
type XY = { x: number; y: number };
type Facet = { boundary: number[][]; a: number; b: number; c: number };

function makeIndex(survey: SurveyMesh) {
  const facets = survey.faces.map(face => {
    const boundary = face.map(i => survey.points[i]);
    const [[x, y, z], [x1, y1, z1], [x2, y2, z2]] = boundary;
    const det = (x1 - x) * (y2 - y) - (x2 - x) * (y1 - y);
    const a = ((z1 - z) * (y2 - y) - (z2 - z) * (y1 - y)) / det;
    const b = ((x1 - x) * (z2 - z) - (x2 - x) * (z1 - z)) / det;
    return { boundary, a, b, c: z - a * x - b * y };
  });
  const xs = survey.points.map(p => p[0]), ys = survey.points.map(p => p[1]);
  const x0 = Math.min(...xs), y0 = Math.min(...ys);
  const count = Math.min(32, Math.ceil(Math.sqrt(facets.length)));
  const cell = (value: number) => Math.max(0, Math.min(count - 1, Math.floor(value)));
  const scaleX = count / (Math.max(...xs) - x0), scaleY = count / (Math.max(...ys) - y0);
  const ix = (x: number) => cell((x - x0) * scaleX);
  const iy = (y: number) => cell((y - y0) * scaleY);
  const cells: Facet[][] = Array.from({ length: count * count }, () => []);
  for (const facet of facets) {
    const xx = facet.boundary.map(p => ix(p[0])), yy = facet.boundary.map(p => iy(p[1]));
    for (let j = Math.min(...yy); j <= Math.max(...yy); j++) {
      for (let i = Math.min(...xx); i <= Math.max(...xx); i++) cells[j * count + i].push(facet);
    }
  }
  return { facets, at: (x: number, y: number) => cells[iy(y) * count + ix(x)] };
}

const indices = new WeakMap<SurveyMesh, ReturnType<typeof makeIndex>>();
export function surveyedSurface(survey: SurveyMesh) {
  let index = indices.get(survey);
  if (!index) { index = makeIndex(survey); indices.set(survey, index); }
  return index;
}

function inFacet(facet: Facet, x: number, y: number) {
  return facet.boundary.every(([ax, ay], i, vertices) => {
    const [bx, by] = vertices[(i + 1) % 3];
    return (bx - ax) * (y - ay) - (by - ay) * (x - ax) >= -1e-9 * Math.hypot(bx - ax, by - ay);
  });
}

export function surveyLevel(survey: SurveyMesh, at: XY) {
  const facet = surveyedSurface(survey).at(at.x, at.y).find(f => inFacet(f, at.x, at.y));
  return facet ? facet.a * at.x + facet.b * at.y + facet.c : -Infinity;
}

/** On each plane a maximum lies on the clipped edge, at a vertex, or at the disk's uphill tangent. */
export function surveyFootprintLevel(survey: SurveyMesh, center: number[], size: number[], angleDeg: number, circular: boolean) {
  const [cx, cy] = center, [w, h] = size.map(n => n / 2);
  const angle = angleDeg * Math.PI / 180, cs = Math.cos(angle), sn = Math.sin(angle);
  const corners = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => [cx + x * cs - y * sn, cy + x * sn + y * cs]);
  let highest = -Infinity;
  for (const facet of surveyedSurface(survey).facets) {
    const { a, b, c, boundary } = facet;
    const contact = (x: number, y: number) => { highest = Math.max(highest, a * x + b * y + c); };
    if (circular) {
      const grade = Math.hypot(a, b);
      const x = cx + (grade ? w * a / grade : 0), y = cy + (grade ? w * b / grade : 0);
      if (inFacet(facet, x, y)) contact(x, y);
    } else {
      for (const [x, y] of corners) if (inFacet(facet, x, y)) contact(x, y);
    }
    boundary.forEach(([x, y], i) => {
      const [ex, ey] = boundary[(i + 1) % 3];
      const sx = x - cx, sy = y - cy, dx = ex - x, dy = ey - y;
      let enter = 0, leave = 1;
      if (circular) {
        const length2 = dx * dx + dy * dy;
        const mid = -(sx * dx + sy * dy) / length2;
        const remaining = w * w - (sx + mid * dx) ** 2 - (sy + mid * dy) ** 2;
        if (remaining < -1e-12) return;
        const half = Math.sqrt(Math.max(0, remaining) / length2);
        enter = Math.max(0, mid - half); leave = Math.min(1, mid + half);
      } else {
        for (const [start, delta, half] of [[sx * cs + sy * sn, dx * cs + dy * sn, w], [-sx * sn + sy * cs, -dx * sn + dy * cs, h]]) {
          if (Math.abs(delta) < 1e-12) { if (Math.abs(start) > half) return; }
          else {
            const t1 = (-half - start) / delta, t2 = (half - start) / delta;
            enter = Math.max(enter, Math.min(t1, t2)); leave = Math.min(leave, Math.max(t1, t2));
          }
        }
      }
      if (leave >= enter) { contact(x + dx * enter, y + dy * enter); contact(x + dx * leave, y + dy * leave); }
    });
  }
  return highest;
}
