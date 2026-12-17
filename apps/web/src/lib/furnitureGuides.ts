/** All coordinates are metres in the floor plan, with positive y pointing up. */
export type XY = [number, number];
export type GuideShape = { id: string; points: XY[]; radius?: number };
export type AlignmentGuide = {
  axis: 0 | 1;
  value: number;
  start: number;
  end: number;
  kind: "center" | "edge";
  targetId: string;
};

export function rectShape(id: string, [x,y]: XY, width: number, depth: number, angleDeg: number): GuideShape {
  const radians=angleDeg*Math.PI/180, c=Math.cos(radians), s=Math.sin(radians);
  return {id,points:[[-1,-1],[1,-1],[1,1],[-1,1]].map(([u,v])=>[
    x+(u*width*c-v*depth*s)/2, y+(u*width*s+v*depth*c)/2,
  ])};
}

function bounds(shapes: GuideShape[]) {
  const min:XY=[Infinity,Infinity], max:XY=[-Infinity,-Infinity];
  for(const {points,radius=0} of shapes) for(const [x,y] of points) {
    min[0]=Math.min(min[0],x-radius); min[1]=Math.min(min[1],y-radius);
    max[0]=Math.max(max[0],x+radius); max[1]=Math.max(max[1],y+radius);
  }
  const center:XY=[(min[0]+max[0])/2,(min[1]+max[1])/2];
  return {min,max,center};
}

/** Use unsnapped pointer coordinates for attraction. Only aligned axes override the grid.
 * Opposing edges are intentionally excluded so a narrow passage isn't snapped shut. */
export function alignFurniture(moving: GuideShape[],fixed: GuideShape[],rawDelta: XY,gridDelta: XY,tolerance: number) {
  const delta:XY=[...gridDelta],guides:AlignmentGuide[]=[];
  if(!moving.length || tolerance<=0) return {delta,guides};
  const ids=new Set(moving.map(p=>p.id)), group=bounds(moving);
  const targets=fixed.filter(p=>p.points.length && !ids.has(p.id)).map(p=>({id:p.id,...bounds([p])}));
  for(const axis of [0,1] as const) {
    const cross=axis===0?1:0;
    let best: {score:number;target:typeof targets[number];key:"center"|"min"|"max"}|undefined;
    for(const target of targets) {
      const gap=Math.max(0,group.min[cross]+rawDelta[cross]-target.max[cross],
        target.min[cross]-group.max[cross]-rawDelta[cross]);
      if(gap>5)continue;
      for(const key of ["center","min","max"] as const) {
        const error=Math.abs(target[key][axis]-group[key][axis]-rawDelta[axis]);
        if(error>tolerance+1e-9)continue;
        // Preserve an untouched axis on a straight drag, including sub-grid offsets.
        if(Math.abs(rawDelta[axis])<1e-7 && error>.0005)continue;
        const score=error/tolerance+gap*.08+(key==="center"?0:.08);
        if(!best || score<best.score-1e-8 || (Math.abs(score-best.score)<1e-8 && target.id<best.target.id))
          best={score,target,key};
      }
    }
    if(!best)continue;
    const {key,target}=best;
    delta[axis]=Math.round((target[key][axis]-group[key][axis])*1000)/1000;
    guides.push({axis,value:target[key][axis],start:target.min[cross],end:target.max[cross],
      targetId:target.id,kind:key==="center"?"center":"edge"});
  }
  for(const line of guides) {
    const cross=line.axis===0?1:0;
    line.start=Math.min(line.start,group.min[cross]+delta[cross]);
    line.end=Math.max(line.end,group.max[cross]+delta[cross]);
  }
  return {delta,guides};
}
