import { wallPose, type Corners } from "./wallProjection.ts";

type View = { points: Corners; aspect: number; angle: number; behind?: number };
type Pose = { x: number; y: number; distance: number };
type Estimate = Pose & { depth: number; height: number; index: number; bearings: number[] };
export type WallFusion = {
  size?: { width_m: number; depth_m: number; ceiling_m: number };
  issue?: string;
  poses: (Pose | undefined)[];
  excluded: number[];
  /** Range of independent full-room depth estimates in metres, before joint fitting. */
  spread: number;
};

const rounded = (n: number) => +n.toFixed(2);
function median(values: number[]) {
  values.sort((a,b)=>a-b);
  return (values[Math.floor((values.length-1)/2)] + values[Math.floor(values.length/2)])/2;
}

// The six distances between unit rays are invariant to camera rotation.
// Match them in the camera and wall frames without estimating yaw, pitch or roll.
function bearings(points: number[][]) {
  const unit = points.map(p => {
    const length = Math.hypot(...p);
    return p.map(c => c / length);
  });
  return unit.flatMap((p,i) => unit.slice(i+1).map(q =>
    Math.hypot(p[0]-q[0],p[1]-q[1],p[2]-q[2])));
}

// Damped least squares. Only depth and height are shared, while each camera
// can move laterally and vertically. Distance to the rear wall is measured.
function fit(shots: Estimate[], width: number, depth: number, height: number) {
  const residuals = (params: number[]) => shots.flatMap((s,i) => {
    const [d,h] = params, x=params[2+i*2], y=params[3+i*2];
    const z = d - (s.depth - s.distance);
    return bearings([[-x,y-h,z],[width-x,y-h,z],[width-x,y,z],[-x,y,z]])
      .map((value,j) => value - s.bearings[j]);
  });
  let p = [depth, height, ...shots.flatMap(s=>[s.x,s.y])];
  // Huber loss damps isolated corner errors above about half a degree.
  const loss = (v: number[]) => v.reduce((sum,x) =>
    sum + (Math.abs(x)<.01 ? x*x : .02*Math.abs(x)-.0001),0);
  for (let step=0; step<8; step++) {
    const r = residuals(p);
    const jac = p.map((_,j) => {
      const q = p.slice();
      q[j] += .0001;
      return residuals(q).map((value,i)=>(value-r[i])/.0001);
    });
    const a = jac.map((column,i) => {
      const weighted = column.map((v,k)=>v*.01/Math.max(.01,Math.abs(r[k])));
      const dot = (vec: number[]) => weighted.reduce((sum,v,k)=>sum+v*vec[k],0);
      const row = jac.map(dot);
      row[i] += .000001;
      return [...row,-dot(r)];
    });
    // Positive definite normal matrix with damping on its diagonal.
    for (let i=0; i<p.length; i++) {
      const pivot = a[i][i];
      for (let j=i; j<=p.length; j++) a[i][j] /= pivot;
      for (let k=0; k<p.length; k++) if (k!==i) {
        const factor = a[k][i];
        for (let j=i; j<=p.length; j++) a[k][j] -= factor*a[i][j];
      }
    }
    const next = p.map((v,i)=>v+a[i][p.length]);
    if (loss(residuals(next)) >= loss(r)) break;
    p = next;
  }
  return p;
}

export function fuseWalls(views: View[], width: number): WallFusion {
  const result: WallFusion = {poses: views.map(()=>undefined), excluded: [], spread:0};
  const fail = (issue:string) => ({...result, issue});
  if (!Number.isFinite(width) || width<1 || width>500) return fail("벽 실측 폭을 1~500m로 입력하세요.");
  if (views.length<2) return fail("같은 벽을 다른 위치에서 촬영한 장면을 추가하세요.");
  const shots: Estimate[] = [];
  views.forEach(({points,aspect,angle,behind=0},index)=>{
    const pose = wallPose(points,width,aspect,angle,behind);
    if (!pose || pose.distance<=0 || pose.x<-.05*width || pose.x>1.05*width ||
        pose.y<0 || pose.y>pose.height) {
      result.excluded.push(index);
      return;
    }
    const {x,y,distance} = pose;
    result.poses[index]={x,y,distance};
    const f = 50/Math.tan(angle*Math.PI/360);
    const rays = bearings(points.map(([u,v])=>[u-50,(v-50)/aspect,f]));
    // A changed FOV field cannot turn the same frame into a second camera.
    if (shots.some(s=>Math.hypot(x-s.x,y-s.y,distance-s.distance)<.08 ||
        (aspect===views[s.index].aspect && points.every(([u,v],i)=>{
          const [a,b]=views[s.index].points[i];
          return Math.hypot(u-a,v-b)<.05;
        })))) {
      result.excluded.push(index);
      return;
    }
    shots.push({...pose,index,bearings:rays});
  });
  if (shots.length<2) return fail(result.poses.some(p=>!p)
    ? "각 장면의 벽 네 모서리와 화각, 카메라 뒤 거리를 확인하세요."
    : "촬영 위치가 너무 가깝습니다. 옆으로 이동해서 찍은 장면을 추가하세요.");
  const d = median(shots.map(s=>s.depth)), h = median(shots.map(s=>s.height));
  const accepted = shots.filter(s=>Math.abs(s.depth-d)<=d*.075 && Math.abs(s.height-h)<=h*.075);
  if (accepted.length<=shots.length/2) return fail("장면별 치수 차이가 큽니다. 같은 벽인지 확인하고 모서리와 화각, 카메라 뒤 거리를 조정하세요.");
  result.excluded.push(...shots.filter(s=>!accepted.includes(s)).map(s=>s.index));
  result.excluded.sort((a,b)=>a-b);
  const depths = accepted.map(s=>s.depth);
  result.spread = rounded(Math.max(...depths)-Math.min(...depths));
  const params = fit(accepted,width,median(depths),median(accepted.map(s=>s.height)));
  const [depth,height] = params;
  if (!params.every(Number.isFinite) || Math.abs(depth-d)>d*.08 || Math.abs(height-h)>h*.08 ||
      rounded(depth)<1 || rounded(depth)>500 || rounded(height)<1 || rounded(height)>100 ||
      accepted.some((s,i)=>depth<=s.depth-s.distance || params[2+i*2]<-.05*width ||
        params[2+i*2]>1.05*width || params[3+i*2]<0 || params[3+i*2]>height))
    return fail("복원 치수가 불안정합니다. 벽의 모서리와 촬영 거리를 다시 확인하세요.");
  accepted.forEach((s,i)=>{
    result.poses[s.index]={x:params[2+i*2],y:params[3+i*2],distance:depth-(s.depth-s.distance)};
  });
  result.size={width_m:width,depth_m:rounded(depth),ceiling_m:rounded(height)};
  return result;
}
