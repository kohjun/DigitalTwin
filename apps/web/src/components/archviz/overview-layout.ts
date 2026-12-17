// The floor boxes are measured once, before any view-specific separation.
// Project all eight corners per storey rather than fitting a sphere around
// a potentially tall and narrow stack of offset plans.
type Position=[number,number,number];
export type LevelBox={min:Position;max:Position};
export type View="building"|"split"|number;

export function overviewLayout(boxes:LevelBox[],view:View,width:number,height:number) {
  const split=view==="split";
  const yaw=.55, pitch=split?.48:typeof view==="number"?.84:.64;
  const sx=Math.sin(yaw),cx=Math.cos(yaw),sp=Math.sin(pitch),cp=Math.cos(pitch);
  let left=Infinity,right=-Infinity,bottom=Infinity,top=-Infinity,near=Infinity,far=-Infinity;
  const offsets=boxes.map(({min,max},i)=>{
    if(typeof view==="number" && i!==view)return null;
    let low=Infinity,high=-Infinity;
    for(const x of [min[0],max[0]])for(const y of [min[1],max[1]])for(const z of [min[2],max[2]]){
      const u=x*cx-z*sx,v=y*cp-(x*sx+z*cx)*sp;
      left=Math.min(left,u);right=Math.max(right,u);
      low=Math.min(low,v);high=Math.max(high,v);
    }
    const gap=split && i>0?Math.max(0,(top-low+(high-low)*.12)/cp):0;
    bottom=Math.min(bottom,low+gap*cp);top=Math.max(top,high+gap*cp);
    near=Math.min(near,(min[0]*sx+min[2]*cx)*cp+(min[1]+gap)*sp);
    far=Math.max(far,(max[0]*sx+max[2]*cx)*cp+(max[1]+gap)*sp);
    return gap;
  });
  const u=(left+right)/2,v=(bottom+top)/2,w=(near+far)/2;
  const target:Position=[u*cx+sx*(cp*w-sp*v),v*cp+w*sp,-u*sx+cx*(cp*w-sp*v)];
  const radius=Math.max(4,Math.hypot(right-left,top-bottom,far-near));
  const eye:Position=[target[0]+2*radius*sx*cp,target[1]+2*radius*sp,target[2]+2*radius*cx*cp];
  const zoom=.9*Math.min(Math.max(width,1)/(right-left),Math.max(height,1)/(top-bottom));
  return {offsets,target,eye,zoom,radius};
}
