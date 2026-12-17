import { useEffect, useRef, useState } from "react";
import { Focus, Magnet, Ruler, Minus, Plus, Scan } from "lucide-react";
import type { CollisionDoc } from "@/components/walkthrough/collision";
import { corners, moveSelection, type Furniture } from "./studioLayout";
import { alignFurniture, type AlignmentGuide, type GuideShape, type XY } from "@/lib/furnitureGuides";
import { closestGap, formatGap, type FurnitureGap } from "@/lib/furnitureDistance";
import s from "./studio.module.css";

function footprint(p:Furniture):GuideShape {
  const kind=p.catalogId??p.sourceId??p.id;
  if(/round|pedestal|planter/.test(kind) && Math.abs(p.width-p.depth)<.001)
    return {id:p.id,points:[[p.x,p.y]],radius:p.width/2};
  return {id:p.id,points:corners(p).map(({x,y})=>[x,y])};
}

// Draw the label at a constant CSS pixel size, independently of plan zoom.
function Dimension({gap,scale,view,size,handle,items}:{handle:XY;items:Furniture[];gap:FurnitureGap;scale:number;view:{x:number;y:number};size:XY}) {
  const {from,to,distance,overlap}=gap;
  const midX=(from[0]+to[0])/2,midY=(from[1]+to[1])/2;
  const x=(midX-view.x)*scale,y=(view.y-midY)*scale;
  if(Math.abs(x)>size[0]/2 || Math.abs(y)>size[1]/2)return null;
  const dx=(to[0]-from[0])*scale/2,dy=(from[1]-to[1])*scale/2;
  const angle=Math.atan2(dy,dx)*180/Math.PI;
  const label=overlap?"평면상 겹침":distance===0?"맞닿음":formatGap(distance);
  const ink=overlap?"#F59E0B":"var(--ui-ink)";
  const vertical=Math.abs(dy)>Math.abs(dx);
  // Keep the callout clear of the rotation handle and the most crowded side.
  const options:XY[]=vertical
    ? [[56,0],[-56,0],[76,0],[-76,0],[0,46],[0,-46]]
    : [[0,32],[0,-32],[0,46],[0,-46],[0,64],[0,-64],[-60,0],[60,0]];
  let tx=0,ty=0,best=Infinity;
  for(const [ox,oy] of options){
    const u=Math.min(size[0]/2-44,Math.max(-size[0]/2+44,x+ox))-x;
    const v=Math.min(size[1]/2-15,Math.max(-size[1]/2+15,y+oy))-y;
    const covers=(cx:number,cy:number,r:number)=>Math.abs((cx-midX)*scale-u)<41+r && Math.abs((midY-cy)*scale-v)<13+r;
    let score=Math.abs(u-ox)+Math.abs(v-oy)+(vertical?Math.abs(oy):Math.abs(ox));
    if(covers(handle[0],handle[1],16))score+=200;
    for(const p of items){
      const a=p.angle*Math.PI/180,c=Math.abs(Math.cos(a)),s=Math.abs(Math.sin(a));
      const w=(p.width*c+p.depth*s)*scale/2,h=(p.width*s+p.depth*c)*scale/2;
      if(Math.abs((p.x-midX)*scale-u)<43+w && Math.abs((midY-p.y)*scale-v)<15+h)
        score+=p.id===gap.movingId || p.id===gap.fixedId?100:6;
    }
    if(score<best){best=score;tx=u;ty=v;}
    if(!score)break;
  }
  const len=Math.hypot(dx,dy);
  return <g data-gap={distance} data-neighbor={gap.fixedId} pointerEvents="none"
    transform={`translate(${midX} ${midY}) scale(${1/scale} ${-1/scale})`}>
    <line x2={tx} y2={ty} stroke="var(--ui-muted)" strokeDasharray="2 2"/>
    <g transform={`rotate(${angle})`}>
      {len>.5 ? <>{["#FFFFFF",ink].map((color,i)=><path key={color}
        d={`M${-len} 0H${len}M${-len} -4v8M${len} -4v8`} fill="none" stroke={color} strokeWidth={i?1.5:3}/>)}</> :
        <circle r="3.5" fill={ink} stroke="#FFFFFF" strokeWidth="1.5"/>}
    </g>
    <g transform={`translate(${tx} ${ty})`}>
      <rect x="-40" y="-12" width="80" height="24" rx="6" stroke={ink} fill="#FFFFFF"/>
      <text y="4.5" textAnchor="middle" fontWeight="700" fill="var(--ui-ink)" className={s.gapLabel}>{label}</text>
    </g>
  </g>;
}

export default function Plan({bottleneck, proposal, conflicts, items, floor, selected, together, snap, select, commit, preview, invalid, journey, selection=[], multi=false, choose, moving}:{
  bottleneck?:import("./passage").Passage; proposal?:Furniture[]; conflicts?:Set<string>;
  selection?:string[];multi?:boolean;choose?:(ids:string[])=>void;moving?:ReadonlySet<string>;
  journey?:{analysis?:boolean;desk?:{x:number;y:number};paths:import("./session").Paths;positions:({x:number;y:number}&Partial<import("./eventPreview").Visitor>)[];added:Set<string>};
  items:Furniture[]; floor:CollisionDoc; selected?:Furniture; together:boolean; snap:boolean;
  select:(id:string)=>void; commit:(next:Furniture[])=>void; preview:(items?:Furniture[])=>void; invalid:Set<string>;
}) {
  const [view,setView] = useState({x:12.9,y:11.3,zoom:1});
  const savedView=useRef<typeof view|null>(null);
  const route=bottleneck?.label;
  const center=bottleneck?.point;
  const cx=center?.x,cy=center?.y;
  useEffect(()=>{
    if(route){
      if(!savedView.current)savedView.current=view;
      setView(cx!==undefined && cy!==undefined?{x:cx,y:cy,zoom:2}:{x:12.9,y:11.3,zoom:1});
    }else if(savedView.current){
      setView(savedView.current);
      savedView.current=null;
    }
  },[route,cx,cy]);
  const canvas=useRef<SVGSVGElement>(null);
  const [size,resize]=useState<XY>([0,0]);
  const [measure,setMeasure]=useState(true);
  const isJourney=!!journey;
  useEffect(()=>{
    if(!canvas.current || isJourney)return;
    const observer=new ResizeObserver(([entry])=>resize([entry.contentRect.width,entry.contentRect.height]));
    observer.observe(canvas.current);
    return ()=>observer.disconnect();
  },[isJourney]);
  const [magnet,setMagnet]=useState(true);
  const [guides,setGuides]=useState<AlignmentGuide[]>([]);
  const [box,setBox]=useState<{x:number;y:number;width:number;height:number}>();
  const drag = useRef<{id:number; start:DOMPoint; base:Furniture[]; item?:Furniture; next?:Furniture[];
    dragTo?:(alt:boolean)=>void;
    shapes?:{group:GuideShape[];fixed:GuideShape[]};
    rotate?:{x:number;y:number;start:number};
    matrix:DOMMatrix; view:typeof view; additive:boolean; ids:Set<string>; picked:string[]; moved:boolean} | null>(null);
  function cancel(){
    const d=drag.current;
    if(!d)return;
    drag.current=null;setGuides([]);preview();setBox(undefined);setView(d.view);
  }
  useEffect(()=>{
    const escape=(e:KeyboardEvent)=>{if(e.key==="Escape" && drag.current){e.preventDefault();cancel();}};
    const modifier=(e:KeyboardEvent)=>{
      if(e.key==="Alt" && drag.current?.dragTo){e.preventDefault();drag.current.dragTo(e.type==="keydown");}
    };
    window.addEventListener("keydown",modifier);
    window.addEventListener("keyup",modifier);
    window.addEventListener("keydown",escape,true);
    window.addEventListener("blur",cancel);
    return ()=>{window.removeEventListener("keydown",modifier);window.removeEventListener("keyup",modifier);window.removeEventListener("keydown",escape,true);window.removeEventListener("blur",cancel);};
  });
  const w=27/view.zoom, h=24/view.zoom;
  const targets=items.filter(p=>moving?.has(p.id));
  const scale=Math.min(size[0]/w,size[1]/h);
  const gap=measure && targets.length && !journey ?
    closestGap(targets.map(footprint),items.filter(p=>!moving?.has(p.id)).map(footprint)):undefined;
  const points=targets.flatMap(corners);
  const left=Math.min(...points.map(p=>p.x))-.12, right=Math.max(...points.map(p=>p.x))+.12;
  const bottom=Math.min(...points.map(p=>p.y))-.12, top=Math.max(...points.map(p=>p.y))+.12;
  const radius=.48/view.zoom;
  const handleX=right+radius*1.45, handleY=top+radius*1.45;
  function zoom(factor:number) {
    setView(v => ({...v, zoom:Math.min(5,Math.max(1,v.zoom*factor))}));
  }
  return <div className={s.plan}>
    <svg ref={canvas} viewBox={`${view.x-w/2} ${-view.y-h/2} ${w} ${h}`} aria-label="조인어스 가구 배치도" role="img"
      onPointerDown={event=>{
        if (proposal || !event.isPrimary || event.button !== 0) return;
        const svg=event.currentTarget;
        const matrix=svg.getScreenCTM()!.inverse();
        const start=new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix);
        if(selected && moving && (event.target as Element).closest("[data-turn]")){
          const x=selection.length===1?selected.x:targets.reduce((n,p)=>n+p.x,0)/targets.length;
          const y=selection.length===1?selected.y:targets.reduce((n,p)=>n+p.y,0)/targets.length;
          svg.setPointerCapture(event.pointerId);
          drag.current={id:event.pointerId,start,base:items,item:selected,matrix,view,additive:false,
            ids:new Set(moving),picked:selection,moved:false,rotate:{x,y,start:Math.atan2(-start.y-y,start.x-x)}};
          return;
        }
        const id=(event.target as Element).closest("[data-id]")?.getAttribute("data-id");
        const item=journey?undefined:items.find(i=>i.id===id);
        const additive=multi || event.shiftKey || event.ctrlKey || event.metaKey;
        const ids=new Set<string>();
        if(item){
          if(selection.includes(item.id)) for(const key of moving??selection)ids.add(key);
          else {
            ids.add(item.id);
            if(!additive && together && item.set && !item.id.startsWith("prop_chair"))
              items.filter(p=>p.set===item.set).forEach(p=>ids.add(p.id));
            if(!additive)select(item.id);
          }
        }
        svg.setPointerCapture(event.pointerId);
        drag.current={id:event.pointerId,start,base:items,item,matrix,view,additive,ids,picked:selection,moved:false};
      }}
      onPointerMove={event=>{
        const d=drag.current;
        if (!d || d.id!==event.pointerId) return;
        const pt=new DOMPoint(event.clientX,event.clientY).matrixTransform(d.matrix);
        const dx=pt.x-d.start.x, dy=d.start.y-pt.y;
        if(!d.moved && Math.hypot(dx,dy)<4*Math.abs(d.matrix.a))return;
        d.moved=true;
        if(d.rotate){
          const {x,y,start}=d.rotate;
          const degrees=(Math.atan2(-pt.y-y,pt.x-x)-start)*180/Math.PI;
          const step=event.shiftKey?1:15;
          d.next=moveSelection(d.base,d.ids,0,0,Math.round(degrees/step)*step,d.picked.length===1?d.item:undefined);
          preview(d.next);
          return;
        }
        if (!d.item) {
          if(d.additive && !journey)setBox({x:Math.min(pt.x,d.start.x),y:Math.min(pt.y,d.start.y),width:Math.abs(dx),height:Math.abs(dy)});
          else setView({...d.view,x:Math.min(26,Math.max(0,d.view.x-dx)),y:Math.min(23,Math.max(0,d.view.y-dy))});
          return;
        }
        if(!d.picked.includes(d.item.id) && d.additive)select(d.item.id);
        const step=snap?10:100;
        const shift=(v:number)=>Math.round(v*step)/step;
        const grid:XY=[shift(dx),shift(dy)];
        const {group,fixed}=d.shapes??={
          group:d.base.filter(p=>d.ids.has(p.id)).map(footprint),
          fixed:d.base.filter(p=>!d.ids.has(p.id)).map(footprint),
        };
        d.dragTo=alt=>{
          const {delta,guides}=magnet && !alt
            ? alignFurniture(group,fixed,[dx,dy],grid,Math.min(.12,6*Math.abs(d.matrix.a)))
            : {delta:grid,guides:[]};
          setGuides(guides);
          d.next=moveSelection(d.base,d.ids,...delta);
          preview(d.next);
        };
        d.dragTo(event.altKey);
      }}
      onPointerUp={event=>{
        const d=drag.current;
        if (d?.id!==event.pointerId) return;
        drag.current=null;setGuides([]);
        preview();setBox(undefined);
        if(journey || (d.rotate && !d.next))return;
        if(d.next)commit(d.next);
        else if(!d.moved){
          const key=d.item?.id;
          if(!key)select("");
          else if(d.additive)choose?.(d.picked.includes(key)?d.picked.filter(k=>k!==key):[...d.picked,key]);
          else select(key);
        } else if(!d.item && d.additive){
          const pt=new DOMPoint(event.clientX,event.clientY).matrixTransform(d.matrix);
          const hits=d.base.filter(p=>(p.x-pt.x)*(p.x-d.start.x)<=0 && (p.y+pt.y)*(p.y+d.start.y)<=0);
          choose?.([...new Set([...d.picked,...hits.map(p=>p.id)])]);
        }
      }}
      onPointerCancel={cancel} onLostPointerCapture={cancel}>
      <defs>
        <pattern id="meter-grid" width="1" height="1" patternUnits="userSpaceOnUse">
          <path d="M0 1V0H1" stroke="var(--ui-line)" strokeWidth=".035" fill="none"/>
        </pattern>
      </defs>
      <g transform="scale(1 -1)">
        {floor.polygons.map((p,i)=>{
          const path=[p.outer,...p.holes??[]].map(r=>"M"+r.map(([x,y])=>x+","+y).join("L")+"Z").join("");
          return <g key={i} fillRule="evenodd"><path d={path} fill="#FFFFFF" stroke="var(--ui-ink)" strokeWidth=".09" strokeLinejoin="round"/>
          <path d={path} fill="url(#meter-grid)"/></g>;
        })}
        <g transform="scale(1 -1)" visibility={guides.length||proposal?"hidden":undefined} pointerEvents="none" textAnchor="middle" fill="var(--ui-muted)" fontWeight="600" fontSize=".45">
          <text x="11.8" y="-17.25">메인 홀</text>
          <text x="5.65" y="-4.36">포커</text>
          <text x="12" y="-4.85">라운지</text>
          <text x="19.2" y={journey?.analysis?"-4.95":"-3.17"}>게임존</text>
          <text x="19.52" y="-.92">입구 ↑</text>
        </g>
        {items.map(p=>{
          const active=selection.includes(p.id)||p.id===selected?.id, related=!active && moving?.has(p.id);
          const kind=p.catalogId??p.sourceId??p.id;
          const chair=kind.includes("chair"), round=kind.includes("round") || kind.includes("poker") || kind.includes("pedestal") || kind.includes("planter");
          const tone=journey?.added.has(p.id)?"#10B981":invalid.has(p.id)?"#EF4444":active?"var(--ui-accent)":related?"var(--ui-action)":chair?"var(--brand-50)":"var(--ui-muted)";
          return <g key={p.id} data-id={p.id} data-selected={active} transform={`translate(${p.x} ${p.y}) rotate(${p.angle})`} >
            <title>{p.name}</title>
            {active && <rect x={-p.width/2-.12} y={-p.depth/2-.12} width={p.width+.24} height={p.depth+.24}
              rx={round?p.depth:.12} fill="none" stroke={tone} strokeWidth=".07"/>}
            <rect x={-p.width/2} y={-p.depth/2} width={p.width} height={p.depth}
              rx={round?p.depth/2:.075} fill={tone} stroke={active||related?"var(--ui-accent)":"var(--ui-ink)"} strokeWidth=".035"/>
            {chair && <path d={`M${-p.width*.32} ${p.depth*.31}h${p.width*.64}`} stroke={active?"#FFFFFF":"var(--ui-muted)"} strokeWidth=".055" strokeLinecap="round"/>}
            {kind.includes("billiard") && <rect x={-1.25} y={-.65} width={2.5} height={1.3} rx=".1" fill="var(--ui-action)"/>}
            {kind.startsWith("prop_table_") && <text transform="rotate(-90) scale(1 -1)" fill={related?"var(--ui-ink)":"#FFFFFF"} fontSize=".45" textAnchor="middle" y=".16">{p.sourceId?"":p.id.slice(-1)}</text>}
          </g>;
        })}
        {targets.length>0 && !journey && !proposal && <>
          {targets.length>1 && <rect x={left} y={bottom} width={right-left} height={top-bottom} stroke="var(--ui-accent)" strokeWidth={.045/view.zoom} strokeDasharray={.17/view.zoom} fill="none" pointerEvents="none"/>}
          <line x1={right} y1={top} x2={handleX} y2={handleY} stroke="var(--ui-accent)" strokeWidth={.05/view.zoom} pointerEvents="none"/>
          <g data-turn="" transform={`translate(${handleX} ${handleY}) scale(${radius} ${-radius})`}>
            <title>끌어 회전 · 15° 단위, Shift를 누르면 1°</title>
            <circle r="1" fill="#FFFFFF" stroke="var(--ui-accent)" strokeWidth=".1"/>
            <path d="M.48-.22A.52.52 0 1 0 .45.29M.48-.62V-.2H.06" stroke="var(--ui-ink)" fill="none" strokeWidth=".13" strokeLinecap="round" strokeLinejoin="round"/>
          </g>
        </>}
        {guides.map(({axis,value,start,end,kind,targetId})=>{
          const x1=axis===0?value:start, x2=axis===0?value:end;
          const y1=axis===0?start:value, y2=axis===0?end:value;
          return <g key={axis} pointerEvents="none" data-guide={kind} data-reference={targetId}>
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#FFFFFF" strokeWidth={3} vectorEffect="non-scaling-stroke"/>
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--ui-accent)" strokeWidth={1.5}
              strokeDasharray={kind==="center"?"6 3":undefined} vectorEffect="non-scaling-stroke"/>
            {[[x1,y1],[x2,y2]].map(([x,y],i)=><circle key={i} cx={x} cy={y} r={.105/view.zoom} fill="var(--ui-accent)"/>)}
          </g>;
        })}
        {proposal?.map(p=><g key={p.id} data-proposal={p.id} pointerEvents="none" transform={`translate(${p.x} ${p.y}) rotate(${p.angle})`}>
          <rect x={-p.width/2} y={-p.depth/2} width={p.width} height={p.depth} rx=".07"
            fill={conflicts?.has(p.id)?"#EF4444":"var(--ui-accent)"} fillOpacity=".28"
            stroke={conflicts?.has(p.id)?"#EF4444":"var(--ui-accent)"} strokeWidth="1.5" strokeDasharray="4 2" vectorEffect="non-scaling-stroke"/>
        </g>)}
        {!proposal && gap && scale>0 && <Dimension gap={gap} scale={scale} view={view} size={size} handle={[handleX,handleY]} items={items}/>}
        {bottleneck?.point && <g pointerEvents="none" data-passage={bottleneck.label}>
          <circle cx={bottleneck.point.x} cy={bottleneck.point.y} r={bottleneck.width/2}
            fill="var(--ui-accent)" fillOpacity=".12" stroke="var(--ui-accent)" strokeWidth="2" vectorEffect="non-scaling-stroke"/>
          <circle cx={bottleneck.point.x} cy={bottleneck.point.y} r=".09" fill="var(--ui-accent)"/>
        </g>}
        {journey?.analysis && <g fill="var(--ui-accent)" stroke="var(--ui-accent)" strokeWidth=".05">
          <rect x="16.9" y="3.15" width="2" height=".7"/><rect x="11.7" y="6.1" width="2.6" height=".8"/>
          <path d="M17.9 2.55V.9 M13 5.65V2.4" fill="none" strokeWidth=".16" strokeDasharray=".3 .14"/>
          <g transform="scale(1 -1)" fill="var(--ui-ink)" fontSize=".52" stroke="none" fontWeight="700"><text x="17.3" y="-4.1">접수</text><text x="12.8" y="-7.5">바</text></g>
        </g>}
        {journey?.paths.map(r=>r.path.length>0 && <polyline key={r.label} points={r.path.map(p=>p.x+","+p.y).join(" ")} stroke="var(--ui-accent)" opacity=".78" strokeWidth=".11" fill="none" strokeLinejoin="round" />)}
        {journey?.desk && <g pointerEvents="none" stroke="var(--ui-accent)" strokeWidth=".06">
          <rect x={journey.desk.x-.45} y={journey.desk.y-.45} width=".9" height=".9" rx=".15" fill="var(--brand-50)"/>
          <text transform="scale(1 -1)" textAnchor="middle" x={journey.desk.x} y={-journey.desk.y+.99} fill="var(--ui-ink)" fontSize=".45" stroke="none">접수</text>
          {journey.positions.map(p=>{
            if(!p.chat || p.visitor!==p.chat.members[0])return null;
            const members=journey.positions.filter(q=>q.chat===p.chat);
            const x=members.reduce((sum,q)=>sum+q.x,0)/members.length;
            const y=members.reduce((sum,q)=>sum+q.y,0)/members.length;
            return <g key={p.visitor} strokeWidth=".1" strokeDasharray=".08 .06" stroke="var(--ui-ink)">
              {members.map(q=><line key={q.visitor} x1={q.x} y1={q.y} x2={x} y2={y}/>)}
            </g>;
          })}
          {journey.positions.map(p=>p.solo &&
            <circle key={p.visitor} cx={p.x} cy={p.y} r=".34" fill="none" strokeWidth=".085"/>)}
        </g>}
        {journey?.positions.map((p,i)=>p.state==="seated"?
          <rect key={i} x={p.x-.19} y={p.y-.19} width=".38" height=".38" rx=".04" stroke="white" strokeWidth=".05" fill="var(--ui-accent)"/>:
          <circle key={i} cx={p.x} cy={p.y} r=".25" stroke="white" strokeWidth=".05" fill="var(--ui-ink)"/>)}
      </g>
      {box && <rect {...box} fill="var(--ui-accent)" fillOpacity=".1" stroke="var(--ui-accent)" strokeWidth=".05" pointerEvents="none"/>}
    </svg>
    {drag.current?.next && selected && <output className={s.readout}>{invalid.size?"배치 확인 필요 · ":guides.length?[...new Set(guides.map(g=>g.kind==="center"?"중심":"외곽"))].join("·")+" 정렬 · ":""}{selected.x.toFixed(3)} m　{selected.y.toFixed(3)} m　{selected.angle}°</output>}
    {bottleneck && <span className={s.passageLabel}>{bottleneck.label} 방면 · {bottleneck.width?bottleneck.width.toFixed(2)+" m":"경로 미확인"}</span>}
    {!journey && <div className={s.guideTools}>
      <button aria-label="자석 정렬" title="자석 정렬 · Alt로 잠시 끄기" aria-pressed={magnet} onClick={()=>setMagnet(!magnet)}><Magnet/><span>자석 정렬</span></button>
      <button aria-label="간격 표시" title="가장 가까운 가구까지의 외곽 간격" aria-pressed={measure} onClick={()=>setMeasure(!measure)}><Ruler/><span>간격 표시</span></button>
    </div>}
    <div className={s.tools}>
      <button onClick={()=>zoom(.75)} aria-label="축소" disabled={view.zoom<=1}><Minus/></button>
      <button onClick={()=>zoom(4/3)} aria-label="확대" disabled={view.zoom>=5}><Plus/></button>
      {!journey && <button disabled={!selected} onClick={()=>selected && setView({x:selected.x,y:selected.y,zoom:3})} aria-label="선택 가구 확대"><Focus/></button>}
      <button onClick={()=>setView({x:12.9,y:11.3,zoom:1})} aria-label="전체 도면 맞춤"><Scan/></button>
    </div>
    {journey && <span className={s.legend}>{journey.analysis?"점선 · 접수와 바 대기선":journey.desk?"■ 착석　● 입석·이동　◎ 혼자 둘러보기　점선 대화":"실선 · 입장 동선"}</span>}
  </div>;
}
