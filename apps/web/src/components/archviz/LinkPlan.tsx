import type { PlacePreview, Point } from "@/lib/api";
import { roundPoint } from "../../lib/plan-geometry";
import type { Flight, Level, Placement } from "./connected-types";
import { flightGeometry, landing, minimumRun, placementFlight } from "./flight-geometry";
import { bounds, outline, spansOf } from "./project-path";

// Work in plan metres so both the editor and the minimap show the same cutout
// and centre line as the walk. Screen-space strokes keep small flights legible.
export function PlanFlight({flight,scale,anchor,invalid,mini}:{
  flight:Flight; scale:number; anchor?:"bottom"|"top"; invalid?:boolean; mini?:boolean;
}){
  const {ring,sections,axis,exit,kind}=flightGeometry(flight);
  const {width,start,end}=flight;
  const ink=anchor ? invalid?"#aa4532":"#70401c" : mini?"#80542a":"#b7a086";
  const fill=anchor ? invalid?"#ffcfbf":"#edbf7d" : mini?"#ecc898":"#eee6da";
  const at=(p:Point,d:Point,s:number,r=0):Point=>[p[0]+s*d[0]-r*d[1],p[1]+s*d[1]+r*d[0]];
  const anchorPoint=anchor==="top"?end:start;
  const dir=anchor==="top"?exit:axis;
  const dist=anchor==="top" ? landing : -landing;
  const approach=[at(anchorPoint,dir,0,width/2),at(anchorPoint,dir,dist,width/2),
    at(anchorPoint,dir,dist,-width/2),at(anchorPoint,dir,0,-width/2)];
  const ticks:string[]=[];
  if(kind!=="ramp" && kind!=="lift" && !mini){
    // Each section can be a turn, a long straight section or just one
    // small sample of a spiral. Interpolate to avoid a dense band of ink.
    let next=.25;
    for(let i=1;i<sections.length;i++){
      const a=sections[i-1], b=sections[i];
      const length=Math.hypot(b.center[0]-a.center[0],b.center[1]-a.center[1]);
      while(next<length){
        const lerp=(p:Point,q:Point)=>[p[0]+(q[0]-p[0])*next/length,p[1]+(q[1]-p[1])*next/length];
        ticks.push("M"+lerp(a.left,b.left)+"L"+lerp(a.right,b.right));
        next+=.25;
      }
      next-=length;
    }
  }
  const size=Math.min(.3,width*.32,6/scale);
  const tip=at(end,exit,-size);
  return <g stroke={ink} strokeWidth={(anchor?1.25:.9)/scale} strokeLinejoin="round" fill="none">
    <polygon points={ring.join(" ")} fill={fill} fillOpacity={.87}/>
    {kind==="lift" ? <path strokeWidth={.85/scale} d={"M"+at(start,axis,0,width/2)+"L"+at(end,exit,0,-width/2)+
      "M"+at(start,axis,0,-width/2)+"L"+at(end,exit,0,width/2)}/> :
      <path d={ticks.join("")} strokeWidth={.65/scale} opacity={.75}/>}
    {(anchor||mini) && <>
      <polyline points={sections.map(s=>s.center).join(" ")} strokeWidth={(mini?1:1.65)/scale}/>
      <path d={"M"+at(tip,exit,-size,size)+"L"+tip+"L"+at(tip,exit,-size,-size)}
        strokeWidth={(mini?1:1.65)/scale} strokeLinecap="round"/>
    </>}
    {anchor && <>
      <polygon points={approach.join(" ")} strokeDasharray={3/scale+" "+2/scale}/>
      <circle cx={anchorPoint[0]} cy={anchorPoint[1]} r={4.5/scale} fill="white" strokeWidth={1.6/scale}/>
      <circle cx={anchorPoint[0]} cy={anchorPoint[1]} r={2/scale} fill={ink} stroke="none"/>
    </>}
  </g>;
}

type Props = {
  level: Level;
  anchor?: "bottom" | "top";
  placement?: Placement;
  onPick?: (point: Point) => void;
  invalid?: boolean;
  existing?: Flight[];
  stairs?: NonNullable<PlacePreview["evidence"]>["stair_candidates"];
};

export default function LinkPlan({level,anchor,placement,onPick,invalid,existing=[],stairs=[]}: Props) {
  const {floor,doc,offset}=level;
  const {minX,minY,width,depth}=bounds(floor.spaces.flatMap(room=>room.boundary));
  const scale=Math.min(292/width,152/depth);
  const x=160-(minX+width/2)*scale, y=90+(minY+depth/2)*scale;
  const draw=([u,v]:Point):Point=>[x+u*scale,y-v*scale];
  const ring=(vertices:Point[])=>"M"+vertices.map(draw).join("L")+"Z";
  const fixed=[...floor.columns??[],...floor.fixed_objects??[]];
  const restricted=[...floor.no_go_zones??[],...(floor.floor_zones??[]).filter(z=>!z.walkable)];
  const walls=spansOf(floor,doc).filter(s=>!s.passage).map(s=>"M"+draw(s.a)+"L"+draw(s.b)).join("");
  const focus=placement && anchor ? placement[anchor] : undefined;
  const pick=(u:number,v:number)=>onPick?.(roundPoint([
    Math.max(minX,Math.min(minX+width,u)), Math.max(minY,Math.min(minY+depth,v)),
  ]));

  const flight=placement && anchor && Number.isFinite(placement.run+placement.width) && placement.width>0 && placement.width<=3 &&
    placement.run>=minimumRun(placement.kind??"straight",placement.width) && placement.run<=15 ?
    placementFlight(placement,anchor) : undefined;
  const label=anchor==="bottom"?"연결 시작점":"연결 도착점";
  return <><svg viewBox="0 0 320 180" role={onPick?"group":"img"} tabIndex={onPick?0:undefined}
    aria-label={level.name+(onPick?" "+label+" 선택. 방향키로 10cm, Shift와 방향키로 1cm 이동":" 평면도")}
    style={{display:"block",width:"100%",height:"auto",background:"white",cursor:onPick?"crosshair":undefined}}
    onClick={event=>{
      if(!onPick)return;
      const transform=event.currentTarget.getScreenCTM();
      if(!transform)return;
      const p=new DOMPoint(event.clientX,event.clientY).matrixTransform(transform.inverse());
      pick((p.x-x)/scale,(y-p.y)/scale);
    }}
    onKeyDown={event=>{
      if(!onPick)return;
      const dirs:Record<string,Point>={ArrowUp:[0,1],ArrowDown:[0,-1],ArrowLeft:[-1,0],ArrowRight:[1,0]};
      const dir=dirs[event.key];
      if(!dir)return;
      event.preventDefault();
      const step=event.shiftKey ? .01 : .1;
      const [u,v]=focus??[minX+width/2,minY+depth/2];
      pick(u+dir[0]*step,v+dir[1]*step);
    }}>
    {floor.spaces.map(room=><path key={room.id} d={ring(room.boundary)} stroke="#d1bfa5"
      fill={room.kind==="outdoor"?"#e5ebda":"#fffcf5"}/>)}
    {restricted.map(zone=><path key={zone.id} d={ring(zone.boundary)} fill="#dfccb5" opacity=".7"/>)}
    <path d={(doc.objects??[]).map(o=>ring(outline(o.footprint))).join("")} fill="#eadcc6" stroke="#b49770" strokeWidth=".8"/>
    <path d={fixed.map(o=>ring(outline(o.footprint))).join("")} fill="#ab9276" stroke="#83684b"/>
    {stairs.map(([u,v,w,d,angle],i)=><path key={i} className="lc-stair-mark" pointerEvents="none"
      d={ring(outline({shape:"rect",center:[u,v],size:[w,d],rotation_deg:angle}))}/>)}
    <path d={walls} stroke="#624d36" strokeWidth="2.5" strokeLinecap="square"/>
    <g transform={`translate(${x},${y}) scale(${scale},${-scale})`}>
      <g transform={`translate(${-offset[0]},${-offset[1]})`}>
        {existing.map(f=><PlanFlight key={f.from} flight={f} scale={scale}/>)}
      </g>
      {flight ? <PlanFlight flight={flight} anchor={anchor} invalid={invalid} scale={scale}/> :
        focus && <circle cx={focus[0]} cy={focus[1]} r={4/scale} fill="#aa4532"/>}
    </g>
  </svg>
  {!!stairs.length && <small className="lc-stair-key">도면의 계단 후보 {stairs.length}곳 · 위치 참고용</small>}</>;
}
