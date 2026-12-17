// Coordinates are percentages of the still frame. Only the visible-floor
// measurement below assumes a level camera looking straight at the wall.
export type Edges = { left: number; right: number; top: number; bottom: number; near: number };

type Pixels = { width: number; height: number; data: Uint8ClampedArray };

function quantile(values: number[], p: number) {
  return values.sort((a, b) => a - b)[Math.floor((values.length - 1) * p)];
}

// A front-facing plane is almost constant in inverse depth. The floor and
// side walls instead rise roughly linearly away from their intersection.
function crease(profile: number[], direction: 1 | -1) {
  const n = profile.length;
  const mid = Math.floor(n / 2);
  const base = quantile(profile.slice(mid - 3, mid + 4), .5);
  const ray = (i: number) => profile[mid + i * direction] - base;
  for (let i = Math.ceil(n * .07); i < n * .46; i++) {
    if (!(ray(i) > .05 && ray(i + 1) > .05 && ray(i + 2) > .05)) continue;
    const slopes: number[] = [];
    for (let j = i - 2; j < i + 3; j++) {
      if (Number.isFinite(ray(j+1))) slopes.push(ray(j+1) - ray(j));
    }
    const slope = quantile(slopes, .5);
    // Intersect the rising surface with the far wall. Abrupt steps have
    // no reliable gradient, so use the observed jump without extrapolating.
    if (slope < .006 || ray(i) - ray(i-1) > .14) return (mid + i * direction) * 100 / n;
    const offset = Math.min(n * .08, ray(i) / slope);
    return (mid + (i - offset) * direction + .5) * 100 / n;
  }
}

// Snap only to coherent contrast near the depth estimate. Capping individual
// votes prevents a chandelier or table leg from outweighing a long faint seam.
function snap(frame: Pixels, guess: number, horizontal: boolean, floorDepth?: number[]) {
  const { width, height, data } = frame;
  const size = horizontal ? height : width;
  const across = horizontal ? width : height;
  const radius = Math.max(1, Math.round(size * .025));
  const stride = horizontal ? width * 4 : 4;
  const centre = Math.round(size * guess / 100);
  const samples = Array.from({length: 40}, (_, i) => .31 + i * .009);
  // The wall/floor seam can be faint and only visible between chairs. Ignore
  // high-contrast edges on foreground furniture, even if they span the frame.
  const far = floorDepth && quantile([...floorDepth], .12);
  const visible = floorDepth && far != null
    ? samples.filter(t => floorDepth[Math.floor(t * floorDepth.length)] <= far + .055)
    : samples;
  if (visible.length < 7) return guess;
  let best = 0, result = guess;
  const gap = floorDepth ? Math.max(1, Math.round(size / 360)) : 1;
  for (let p = Math.max(gap, centre - radius); p <= Math.min(size - gap, centre + radius); p++) {
    let support = 0;
    for (const t of visible) {
      const q = Math.floor(across * t);
      const k = 4 * (horizontal ? p * width + q : q * width + p);
      let contrast = 0;
      for (let c = k; c < k + 3; c++) contrast += Math.abs(data[c + (gap - 1) * stride] - data[c - gap * stride]);
      support += Math.min(1, contrast / (floorDepth ? 24 : 285));
    }
    const score = support / (1 + 1.25 * ((p - centre) / radius) ** 2);
    if (support >= visible.length * (floorDepth ? .58 : .2) && score > best) { best = score; result = 100 * p / size; }
  }
  return result;
}

// A pale wall meeting another pale wall may change by only a few grey
// levels. Require a consistent signed gradient over most of the seam.
function paleSeam({width,height,data}:Pixels,horizontal:boolean,guess:number) {
  const n=horizontal?height:width, stride=horizontal?width*4:4;
  const gap=Math.max(2,Math.round(n/400));
  const centre=Math.round(n*guess/100), radius=Math.ceil(n*.026);
  let peak=0, at=guess;
  for(let p=Math.max(gap,centre-radius);p<Math.min(n-gap,centre+radius);p++){
    let sum=0, votes=0;
    for(let j=0;j<48;j++){
      const q=Math.floor((horizontal?width:height)*(.31+j*.008));
      const k=4*(horizontal?p*width+q:q*width+p);
      const v=data[k+1+stride*(gap-1)]-data[k+1-stride*gap];
      if(Math.abs(v)>=3)votes+=Math.sign(v);
      sum+=Math.max(-20,Math.min(20,v));
    }
    const score=Math.abs(sum)/(1+.15*((p-centre)/radius)**2);
    if(Math.abs(votes)>=32&&score>peak){peak=score;at=p*100/n;}
  }
  return peak>170?at:undefined;
}

export function wallDraft(depth: number[][], frame?: Pixels, multiple=false): Edges {
  const h = depth.length, w = depth[0]?.length ?? 0;
  if (h < 16 || w < 16 || depth.some(row => row.length !== w || !row.every(Number.isFinite))) {
    return { left: 24, right: 76, top: 26, bottom: 70, near: 97 };
  }
  // Nearer furniture raises inverse depth. Use the distant samples across
  // a broad strip instead of averaging furniture into the room boundary.
  const rows = depth.map(row => quantile(row.slice(Math.floor(w * .28), Math.ceil(w * .72)), .12));
  const band = depth.slice(Math.floor(h * .29), Math.ceil(h * .61));
  const cols = depth[0].map((_, x) => quantile(band.map(row => row[x]), .25));
  function edge(horizontal: boolean, direction: 1 | -1, fallback: number) {
    const guess = crease(horizontal ? rows : cols, direction);
    if(multiple && frame && (!horizontal || (guess!=null && direction===-1))){
      const seam=paleSeam(frame,horizontal,guess??(direction===1?94:6));
      if(seam!=null && direction*(seam-50)>3)return Math.round(seam*10)/10;
    }
    if (guess == null) return fallback;
    const floor = horizontal && direction === 1 ? depth[Math.floor(h * guess / 100)] : undefined;
    const result = frame ? snap(frame, guess, horizontal, floor) : guess;
    if (direction * (result - 50) < 3) return fallback;
    return Math.round(result * 10) / 10;
  }
  return { left: edge(false,-1,24), right: edge(false,1,76), top: edge(true,-1,26),
    bottom: Math.min(94, edge(true,1,70)), near: 97 };
}

export function measuredEnvelope(e: Edges, width: number, aspect: number, fov: number) {
  if (![width, aspect, fov, ...Object.values(e)].every(Number.isFinite) || width < 1 || width > 500 || aspect <= 0 ||
    e.bottom <= 50 || e.near <= e.bottom || e.right <= e.left || e.top >= e.bottom || fov < 30 || fov > 110) return;
  const units = width / (e.right - e.left);
  const ceiling = units * (e.bottom - e.top) / aspect;
  const farDistance = 50 * units / Math.tan(fov * Math.PI / 360);
  const depth = farDistance * (1 - (e.bottom - 50)/(e.near - 50));
  if (!Number.isFinite(depth) || depth < 1 || depth > 500 || ceiling < 1 || ceiling > 100) return;
  return { width_m: width, depth_m: +depth.toFixed(2), ceiling_m: +ceiling.toFixed(2) };
}
