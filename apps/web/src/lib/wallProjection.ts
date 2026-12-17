import type { Edges } from "./photoRoom";

type Point = [number, number];
type Vector = [number, number, number];
export type Corners = [Point, Point, Point, Point];
export function cornersOf(e: Edges): Corners {
  return [[e.left,e.top],[e.right,e.top],[e.right,e.bottom],[e.left,e.bottom]];
}
const dot = (a: Vector, b: Vector) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const delta = (a: Vector,b: Vector): Vector => [a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const scale = (a: Vector,s: number): Vector => [a[0]*s,a[1]*s,a[2]*s];
const length = (a:Vector) => Math.hypot(...a);
const cross = (a:Vector,b:Vector):Vector => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];

// Fit the homography of a vertical rectangle. Recover relative corner depths
// from the intersection of its diagonals, which bisect each other in 3D.
// Principal point at the image centre, square pixels, distortion already removed.
export function wallPose(corners: Corners, width: number, aspect: number, fov: number, behind: number) {
  if (![...corners.flat(), width, aspect, fov, behind].every(Number.isFinite) ||
      width < 1 || width > 500 || aspect <= 0 || fov < 20 || fov > 120 || behind < 0 ||
      corners.flat().some(x=>x<0 || x>100)) return;
  const f = 50/Math.tan(fov*Math.PI/360);
  const [a,b,c,d] = corners.map(([x,y]):Vector=>[x-50,(y-50)/aspect,f]);
  if (a[0]>=b[0] || d[0]>=c[0] || a[1]>=d[1] || b[1]>=c[1]) return;
  const ac=delta(c,a), bd=delta(d,b), ab=delta(b,a);
  const det=cross(ac,bd)[2];
  if (det < 10) return;
  const t=cross(ab,bd)[2]/det, u=cross(ab,ac)[2]/det;
  if (Math.min(t,u,1-t,1-u)<.08) return;
  const origin=scale(a,1-t);
  const across=delta(scale(b,1-u),origin), down=delta(scale(d,u),origin);
  const w=length(across), h=length(down), normal=cross(across,down);
  const cosine=Math.abs(dot(across,down))/(w*h);
  if (!Number.isFinite(cosine) || cosine > .12 || length(normal)<.001) return;
  const metres=width/w;
  const distance=metres*Math.abs(dot(origin,normal))/length(normal);
  const height=h*metres;
  const depth=distance+behind;
  if (depth<1 || depth>500 || height<1 || height>100) return;
  // Resolve the camera in the wall's local frame. The image Y axis points down.
  const x=-metres*dot(origin,across)/w;
  const vertical=cross(normal,across);
  const y=height+metres*dot(origin,vertical)/length(vertical);
  return {x,y,distance,height,depth};
}

export function projectWall(corners: Corners, width: number, aspect: number, fov: number, behind: number) {
  const pose=wallPose(corners,width,aspect,fov,behind);
  if (!pose) return;
  return { width_m:width, depth_m:+pose.depth.toFixed(2), ceiling_m:+pose.height.toFixed(2) };
}
