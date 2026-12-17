import { useRef, useState } from "react";
import { ArrowRight, RotateCcw } from "lucide-react";
import { cornersOf, projectWall, type Corners } from "@/lib/wallProjection";
import { measuredEnvelope, type Edges } from "@/lib/photoRoom";

const names = ["왼쪽 위", "오른쪽 위", "오른쪽 아래", "왼쪽 아래"];
const clamp = (v:number) => Math.max(0,Math.min(100,Math.round(v*100)/100));
type Size = NonNullable<ReturnType<typeof projectWall>>;

export type Calibration = {points:Corners; angle:string; behind:string};
export function WallMeasure({ src, aspect, edges, suggestedAngle, onConfirm, multi }: {
  src: string; aspect: number; edges: Edges; suggestedAngle?:number; onConfirm: (size: Size)=>void;
  multi?: {value:Calibration; change:(patch:Partial<Calibration>)=>void; width:string; setWidth:(v:string)=>void; video:boolean};
}) {
  const [local,setLocal]=useState<Calibration>(()=>({points:cornersOf(edges),behind:"0",angle:String(suggestedAngle??68)}));
  const [localWidth,setLocalWidth]=useState("");
  const {points,behind,angle}=multi?.value??local;
  const change=multi?.change??((patch:Partial<Calibration>)=>setLocal(prev=>({...prev,...patch})));
  const setPoints=(points:Corners)=>change({points});
  const width=multi?.width??localWidth, setWidth=multi?.setWidth??setLocalWidth;
  const original = useRef<Corners | null>(null);
  const [visible,setVisible] = useState(false);
  const [near,setNear] = useState(edges.near);
  const [active,setActive] = useState(0);
  const [moving,setMoving] = useState(false);
  const drag = useRef<{x:number;y:number;start:[number,number]}|null>(null);
  const shot = useRef<HTMLDivElement>(null);
  const [x,y] = points[active];
  const fov=Number(angle);
  const measure=(a:number)=>visible
    ? measuredEnvelope({left:points[0][0],right:points[2][0],top:points[0][1],bottom:points[2][1],near},Number(width),aspect,a)
    : behind.trim() ? projectWall(points,Number(width),aspect,a,Number(behind)) : undefined;
  const size=measure(fov);
  const low=measure(fov+5), high=measure(fov-5);
  function move(i:number, nextX:number, nextY:number) {
    const updated: Corners = [...points];
    updated[i]=[clamp(nextX),clamp(nextY)];
    if (visible) {
      updated[i^1]=[points[i^1][0],clamp(nextY)];
      updated[3-i]=[clamp(nextX),points[3-i][1]];
    }
    setPoints(updated);
  }
  return <div className="measure-photo">
    <div className="wall-stage">
      <div ref={shot} className="measure-shot">
        <img src={src} alt="뒤쪽 벽 네 모서리에 점을 맞춰 주세요" draggable={false}/>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <polygon points={points.map(p=>p.join(",")).join(" ")}/>
          {visible && <line x1="0" x2="100" y1={near} y2={near}/>}
        </svg>
        {points.map(([px,py],i)=><button type="button" key={i} className="wall-pin"
          style={{left:px+"%",top:py+"%"}} aria-label={names[i]+" 모서리"} aria-pressed={active===i}
          onFocus={()=>setActive(i)} onClick={()=>setActive(i)}
          onPointerDown={e=>{
            if (!e.isPrimary || e.button!==0) return;
            setActive(i);setMoving(true);
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current={x:e.clientX,y:e.clientY,start:points[i]};
          }} onPointerMove={e=>{
            const d=drag.current, r=shot.current?.getBoundingClientRect();
            if (!r || !d || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
            move(i,d.start[0]+100*(e.clientX-d.x)/r.width,d.start[1]+100*(e.clientY-d.y)/r.height);
          }} onLostPointerCapture={()=>{drag.current=null;setMoving(false);}}
          onKeyDown={e=>{
            const step=e.shiftKey?1:.1;
            if(!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key))return;
            e.preventDefault();
            move(i,px+(e.key==="ArrowLeft"?-step:e.key==="ArrowRight"?step:0),
              py+(e.key==="ArrowUp"?-step:e.key==="ArrowDown"?step:0));
          }}/>)}
        {moving && <div className="wall-loupe" aria-hidden="true" style={{[x>50?"left":"right"]:"4px",
          backgroundImage:`url("${src}")`, backgroundSize:`${(shot.current?.clientWidth ?? 0)*2.5}px ${(shot.current?.clientHeight ?? 0)*2.5}px`,
          backgroundPosition:`calc(50% + ${(.5-x/100)*(shot.current?.clientWidth ?? 0)*2.5}px) calc(50% + ${(.5-y/100)*(shot.current?.clientHeight ?? 0)*2.5}px)`}}/>}
      </div>
      <div className="wall-fine">
        <label>조정할 점<select value={active} onChange={e=>setActive(+e.target.value)}>
          {names.map((name,i)=><option value={i} key={i}>{name}</option>)}
        </select></label>
        <button type="button" onClick={()=>{setPoints(cornersOf(edges));setNear(edges.near);}}><RotateCcw size={15}/> 자동 감지로</button>
        <label>가로<input type="range" min={0} max={100} step={.01} value={x} onChange={e=>move(active,+e.target.value,y)}/></label>
        <label>세로<input type="range" min={0} max={100} step={.01} value={y} onChange={e=>move(active,x,+e.target.value)}/></label>
      </div>
    </div>
    <fieldset>
      <legend>뒤쪽 벽의 네 모서리에 점을 맞추세요</legend>
      <small>점을 끌거나 선택한 뒤 방향키로 조절하세요. 모서리를 가린 가구는 제외하세요.</small>
      <label>벽 실측 폭 (m)<input type="number" step="any" min={1} max={500} placeholder="예: 4.5" value={width} onChange={e=>setWidth(e.target.value)}/></label>
      <label>가로 화각 (°)<input type="number" min={visible?30:20} max={visible?110:120} step="any" value={angle} onChange={e=>change({angle:e.target.value})}/></label>
      {multi?.video && <small>영상 전체에 같은 화각을 적용합니다.</small>}
      <small>{suggestedAngle ? `사진의 렌즈 정보로 추정한 화각은 ${suggestedAngle}°입니다.` : "렌즈 정보가 없어 68°로 가정했습니다."} 줌이나 잘라내기를 했다면 실제 화각으로 바꿔 주세요.</small>
      {!multi && <label>깊이 기준<select value={visible?"visible":"room"} onChange={e=>{
        const v=e.target.value==="visible";
        if(v) {
          original.current=points;
          const [a,b,c,d]=points;
          setPoints(cornersOf({left:(a[0]+d[0])/2,right:(b[0]+c[0])/2,top:(a[1]+b[1])/2,bottom:(d[1]+c[1])/2,near}));
        } else if(original.current) setPoints(original.current);
        setVisible(v);
      }}><option value="room">방 전체</option><option value="visible">보이는 바닥</option></select></label>}
      {visible ? <>
        <label>가까운 바닥 끝<input type="range" min={51} max={100} step={.1} value={near} onChange={e=>setNear(+e.target.value)}/></label>
        <small>정면 수평 사진에서만 사용하세요. 흰 점선까지 계산합니다.</small>
      </> : <>
        <label>카메라 뒤 (m)<input type="number" min={0} max={499} step="any" value={behind} onChange={e=>change({behind:e.target.value})}/></label>
        <small>촬영 위치에서 등 뒤 벽까지의 거리입니다. 벽에 붙여 찍었다면 0으로 두세요.</small>
      </>}
      <output>{size ? `깊이 약 ${size.depth_m} m · 높이 약 ${size.ceiling_m} m` : width ? "벽 모서리 순서, 화각과 실측값을 확인하세요." : "벽 실측 폭을 입력하세요."}</output>
      {size && low && high && <small className="wall-range">화각이 ±5° 달라지면 깊이는 {low.depth_m}~{high.depth_m}m입니다. 저장 전 실측값과 대조하세요.</small>}
      {!multi && <button type="button" disabled={!size} onClick={()=>size && onConfirm(size)}>치수 검토 후 공간 만들기 <ArrowRight size={16}/></button>}
    </fieldset>
  </div>;
}
