type Point = [number, number];

const median = (values:number[]) => {
  values.sort((a,b)=>a-b);
  return values[Math.floor(values.length/2)];
};

// Under perspective projection a flat floor has affine inverse depth. Estimate
// its slope from the lower strip, ignoring saturated borders and furniture.
// Only rays continuously connected to the near edge are candidates. The crop
// at the bottom is a limit of observation, never a claim of another wall.
export function visibleFloor(depth:number[][]):Point[] {
  const h=depth.length, w=depth[0]?.length??0;
  if(h<24 || w<24 || depth.some(row=>row.length!==w ||
    !row.every(v=>Number.isFinite(v)&&v>=0&&v<=1)))return [];
  const near=Math.floor(.965*h), step=Math.max(2,Math.round(.055*h));
  const border=Math.ceil(.025*w);
  const samples:{x:number;z:number;slope:number}[]=[];
  for(let x=border;x<w-border;x++){
    const z=depth[near][x], mid=depth[near-step][x], far=depth[near-2*step][x];
    const slope=(z-far)/(2*step);
    if(slope*h<.42 || Math.abs(mid-(z+far)/2)>.018)continue;
    samples.push({x,z,slope});
  }
  if(samples.length<w*.22)return [];
  const slope=median(samples.map(s=>s.slope));
  const seeds=samples.filter(s=>Math.abs(s.slope-slope)<slope*.23);
  if(seeds.length<w*.2)return [];
  // Theil–Sen fit allows a slight roll. Subsample pairs for larger grids.
  const slopes:number[]=[];
  const stride=Math.ceil(seeds.length/48);
  for(let i=0;i<seeds.length;i+=stride)for(let j=i+stride;j<seeds.length;j+=stride){
    const a=seeds[i], b=seeds[j];
    if(b.x-a.x>=w*.09)slopes.push((b.z-a.z)/(b.x-a.x));
  }
  const roll=median(slopes);
  if(!Number.isFinite(roll) || Math.abs(roll)*w>slope*h*.26)return [];
  const base=median(seeds.map(s=>s.z-roll*s.x));
  const tolerance=Math.min(.055,Math.max(.024,1.5*slope));
  let best:Point[]=[], area=0, run:Point[]=[], score=0;
  for(let x=border;x<w-border;x++){
    let top=near;
    for(let y=near;y>=Math.ceil(.55*h);y--){
      const predicted=base+roll*x+slope*(y-near);
      const rise=depth[y][x]-depth[y-step][x];
      if(Math.abs(depth[y][x]-predicted)>tolerance ||
        rise<.38*step*slope || rise>1.75*step*slope)break;
      top=y;
    }
    if(near-top<step) {run=[];score=0;continue;}
    run.push([x,top]);score+=near-top;
    if(score>area){best=run;area=score;}
  }
  if(best.length<w*.19 || area<w*h*.036)return [];
  // Keep a safety margin on the floor side of silhouette edges. Approximate
  // the upper profile with few handles, never a convex hull across obstacles.
  const margin=Math.ceil(w*.02);
  const profile=best.map(([x],i):Point=>[x,Math.max(...best.slice(Math.max(0,i-margin),i+margin+1).map(p=>p[1]))]);
  const keys=[0,profile.length-1];
  while(keys.length<10){
    let worst=1.3, split=-1, at=0;
    for(let k=1;k<keys.length;k++){
      const a=keys[k-1], b=keys[k];
      for(let i=a+1;i<b;i++){
        const diff=profile[i][1]-(profile[a][1]+(i-a)/(b-a)*(profile[b][1]-profile[a][1]));
        const error=diff>0 ? diff*2 : -diff;
        if(error>worst){worst=error;split=i;at=k;}
      }
    }
    if(split<0)break;
    keys.splice(at,0,split);
  }
  // Where the handle budget runs out, pull the chord towards the camera
  // instead of cutting through the (potentially occluded) raw profile.
  const edge=keys.map((i):Point=>[...profile[i]]);
  for(let k=1;k<keys.length;k++){
    const a=keys[k-1], b=keys[k];
    for(let i=a+1;i<b;i++){
      const chord=edge[k-1][1]+(i-a)/(b-a)*(edge[k][1]-edge[k-1][1]);
      if(chord>=profile[i][1])continue;
      const shift=profile[i][1]-chord;
      const top=Math.max(...profile.slice(a,b+1).map(p=>p[1]));
      if(Math.max(edge[k-1][1],edge[k][1])+shift>near-1){
        for(const p of [edge[k-1],edge[k]])p[1]=Math.max(p[1],top);
        break;
      }
      edge[k-1][1]+=shift;
      edge[k][1]+=shift;
    }
  }
  edge.push([edge[edge.length-1][0],near],[edge[0][0],near]);
  return edge.map(([x,y])=>[+((x+.5)*100/w).toFixed(2),+((y+.5)*100/h).toFixed(2)]);
}
