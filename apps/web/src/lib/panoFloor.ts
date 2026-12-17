type Pixels = {width:number; height:number; data:Uint8ClampedArray};
type Point = [number,number];
const count=360, rad=Math.PI/180;

// A level panorama covers 180 degrees vertically. Use a half-degree lattice
// and trace the strongest continuous band of vertical colour changes.
function contour({width:w,height:h,data}:Pixels) {
  const lo=10, rows=140;
  const energy=new Float32Array(count*rows);
  for(let i=0;i<count;i++) {
    for(let y=0;y<rows;y++) {
      let score=0;
      for(const dx of [-.33,0,.33]) {
        const x=Math.floor((i+dx+count)%count*w/count);
        const above=4*(Math.floor(h*(.5+(y+lo-1.5)/360))*w+x);
        const below=4*(Math.floor(h*(.5+(y+lo+1.5)/360))*w+x);
        let difference=0;
        for(let c=0;c<3;c++)difference+=Math.abs(data[above+c]-data[below+c]);
        score+=Math.min(1,difference/120);
      }
      energy[i*rows+y]=score/3;
    }
  }
  // Run through the seam twice, retaining the middle revolution so neither
  // the left nor the right image border becomes an artificial corner.
  let prev=new Float64Array(rows),next=new Float64Array(rows);
  const trace=new Uint8Array(count*2*rows);
  for(let i=0;i<count*2;i++) {
    for(let y=0;y<rows;y++) {
      let best=prev[y], parent=y;
      for(let a=Math.max(0,y-4);a<=Math.min(rows-1,y+4);a++) {
        const value=prev[a]-.046*(a-y)**2;
        if(value>best){best=value;parent=a;}
      }
      next[y]=best+energy[(i%count)*rows+y];
      trace[i*rows+y]=parent;
    }
    [prev,next]=[next,prev];
  }
  let y=prev.indexOf(Math.max(...prev)),votes=0;
  const path=new Float64Array(count);
  for(let i=count*2-1;i>=count/2;i--){
    if(i<count*1.5){
      if(energy[(i%count)*rows+y]>.22)votes++;
      path[i%count]=Math.tan((y+lo)*rad/2);
    }
    y=trace[i*rows+y];
  }
  return votes>=count*.45 ? path : undefined;
}

// On the floor plane, a straight wall has a*cos(theta)+b*sin(theta)
// equal to tan(depression). This holds for oblique and recessed walls too.
function corners(path:Float64Array):Point[] {
  const rays=Array.from(path,(_,i)=>[Math.cos(i*rad),Math.sin(i*rad)]);
  function fit(start:number,end:number) {
    let xx=0,xy=0,yy=0,xz=0,yz=0;
    for(let i=start;i<end;i++){
      const [x,y]=rays[i%count],z=path[i%count];
      xx+=x*x;xy+=x*y;yy+=y*y;xz+=x*z;yz+=y*z;
    }
    const det=xx*yy-xy*xy;
    const a=(xz*yy-yz*xy)/det,b=(yz*xx-xz*xy)/det;
    let cost=0;
    for(let i=start;i<end;i++){
      const [x,y]=rays[i%count];
      const diff=(Math.atan(a*x+b*y)-Math.atan(path[i%count]))/rad;
      cost+=Math.min(diff*diff,5);
    }
    return {a,b,cost};
  }
  // Merge contiguous short arcs while the added fitting error is small.
  const arcs=Array.from({length:count/5},(_,i)=>({start:i*5,...fit(i*5,i*5+5)}));
  while(arcs.length>3){
    let penalty=85, index=-1;
    for(let i=0;i<arcs.length;i++){
      const x=arcs[i],y=arcs[(i+1)%arcs.length],z=arcs[(i+2)%arcs.length];
      const end=z.start+(z.start<x.start?count:0);
      if(end-x.start>170)continue;
      const turn=Math.abs(Math.atan2(x.a*y.b-x.b*y.a,x.a*y.a+x.b*y.b));
      // Curtains and skirting can interrupt a wall without introducing
      // a new wall direction. Preserve stronger turns even on short arcs.
      const delta=(fit(x.start,end).cost-x.cost-y.cost)*Math.min(1,(turn/(65*rad))**2);
      if(delta<penalty){penalty=delta;index=i;}
    }
    if(index<0)break;
    const x=arcs[index],z=arcs[(index+2)%arcs.length];
    Object.assign(x,fit(x.start,z.start+(z.start<x.start?count:0)));
    arcs.splice((index+1)%arcs.length,1);
  }
  if(arcs.length>24||arcs.reduce((sum,arc)=>sum+arc.cost,0)>count*2)return [];
  const result:Point[]=[];
  for(let i=0;i<arcs.length;i++){
    const right=arcs[i],left=arcs[(i+arcs.length-1)%arcs.length];
    let angle=Math.atan2(right.a-left.a,left.b-right.b)/rad;
    angle+=180*Math.round((right.start-angle)/180);
    if(Math.abs(angle-right.start)>6)angle=right.start;
    const t=angle*rad;
    const drop=((right.a+left.a)*Math.cos(t)+(right.b+left.b)*Math.sin(t))/2;
    if(!Number.isFinite(drop)||drop<=0)return [];
    result.push([((angle+count)%count)/3.6,50+Math.atan(drop)/Math.PI*100]);
  }
  return result.sort((a,b)=>a[0]-b[0]);
}

/** Floor junctions in source image percentages, clockwise from the left seam. */
export function panoFloor(frame:Pixels,cameraHeight:number):Point[] {
  const {width,height,data}=frame;
  if(!Number.isFinite(cameraHeight)||cameraHeight<=0||!Number.isInteger(width)||!Number.isInteger(height)||
     height<180||Math.abs(width/height-2)>.02||data.length!==width*height*4)return [];
  const path=contour(frame);
  return path?corners(path):[];
}
