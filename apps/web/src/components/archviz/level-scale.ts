import type { Floor, PlacePreview, Point } from "@/lib/api";

// Use a repeated column grid as a scale reference only on an unmeasured
// estimate. Different storeys may have different envelopes or setbacks.
export function columnAlignment(lower:Floor,upper:PlacePreview){
  const floor=upper.floor;
  if(floor.cad_reference || upper.evidence?.measured_width_m || upper.evidence?.measured_depth_m ||
      upper.evidence?.sources?.some(s=>s.kind==="plan") ||
      floor.spaces.some(s=>s.source==="drawing"||s.source==="measured"))return;
  function centers(plan:Floor){
    return (plan.columns??[]).flatMap(({footprint:f})=>f.shape==="polygon"?[]:[f.center]);
  }
  const base=centers(lower), top=centers(floor);
  if(base.length<3 || top.length!==base.length || base.length>64 ||
    !lower.columns?.every(c=>c.source==="measured" || c.source==="drawing"))return;
  const center=(points:Point[]):Point=>[0,1].map(k=>points.reduce((s,p)=>s+p[k],0)/points.length) as Point;
  const [x,y]=center(base),[u,v]=center(top);
  const ref=base.map(([a,b])=>[a-x,b-y] as Point);
  const source=top.map(([a,b])=>[a-u,b-v] as Point);
  // Reject collinear, tiny, incomplete and rotationally ambiguous matches.
  if(!ref.some(([p,q])=>ref.some(([r,s])=>Math.abs(p*s-q*r)>1)))return;
  const lengths=(points:Point[])=>points.reduce((t,[p,q])=>t+p*p+q*q,0);
  const scale=+Math.sqrt(lengths(ref)/lengths(source)).toFixed(4);
  if(!Number.isFinite(scale)||scale<.5||scale>2)return;
  const candidates=[0,90,180,270].filter(turn=>{
    const a=Math.cos(turn*Math.PI/180),b=Math.sin(turn*Math.PI/180);
    const unmatched=ref.slice();
    for(const [p,q] of source){
      const matches=unmatched.filter(([r,s])=>Math.hypot(r-scale*(a*p-b*q),s-scale*(b*p+a*q))<=.08);
      if(matches.length!==1)return false;
      unmatched.splice(unmatched.indexOf(matches[0]),1);
    }
    return true;
  });
  if(candidates.length!==1)return;
  return {turn:candidates[0],scale};
}
