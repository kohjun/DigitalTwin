import {useEffect,useRef,useState} from "react";
import {RotateCcw} from "lucide-react";
import {floorView} from "./archiveFile";

// The archived pixels never pass through Three.js or a live scene shader.
// CSS perspective places the observer at the centre of the six inside faces.
export default function OriginalView({bytes,names}:{bytes:ArrayBuffer;names:string[]}){
  const [level,choose]=useState(0);
  const [url,setUrl]=useState("");
  const [error,fail]=useState(false);
  const [pose,orient]=useState([0,-8]);
  const drag=useRef<{id:number;x:number;y:number}|undefined>(undefined);
  const frame=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const box=frame.current!;
    const size=()=>box.style.setProperty("--side",Math.ceil(Math.max(box.clientWidth,box.clientHeight)*1.12/2)*2+"px");
    const observer=new ResizeObserver(size);
    size();observer.observe(box);
    return ()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    fail(false);
    const image=new Image();
    let href:string;
    try{href=URL.createObjectURL(floorView(bytes,level));}
    catch{fail(true);return;}
    image.onload=()=>setUrl(href);
    image.onerror=()=>fail(true);
    image.src=href;
    return ()=>{image.onload=null;image.onerror=null;URL.revokeObjectURL(href);};
  },[bytes,level]);
  function turn(dx:number,dy:number){
    orient(([x,y])=>[(x+dx)%360,Math.min(89,Math.max(-89,y+dy))]);
  }
  return <section className="ed-original">
    <div ref={frame} className="ed-room" tabIndex={0} role="region" aria-label="발행 당시 360° 화면. 드래그하거나 방향키로 회전하세요."
      onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);drag.current={id:e.pointerId,x:e.clientX,y:e.clientY};}}
      onLostPointerCapture={()=>{drag.current=undefined;}}
      onPointerMove={e=>{
        const old=drag.current;if(!old || old.id!==e.pointerId)return;
        const rate=100/Math.max(e.currentTarget.clientWidth,e.currentTarget.clientHeight);
        turn((old.x-e.clientX)*rate,(e.clientY-old.y)*rate);
        old.x=e.clientX;old.y=e.clientY;
      }}
      onKeyDown={e=>{
        const keys:Record<string,number[]>={ArrowLeft:[-12,0],ArrowRight:[12,0],ArrowUp:[0,10],ArrowDown:[0,-10]};
        if(Object.hasOwn(keys,e.key)){e.preventDefault();turn(keys[e.key][0],keys[e.key][1]);}
      }}>
      {error?<p role="alert">360° 화면을 열지 못했어요. 사양서에서 발행 이미지를 확인하세요.</p>:
        !url?<p role="status">원본 화면을 여는 중…</p>:
        <div key={url} className="ed-cube" style={{transform:"translateZ(calc(var(--side)/2)) rotateX("+pose[1]+"deg) rotateY("+pose[0]+"deg)"}}>
          {["rotateY(0deg)","rotateY(-90deg)","rotateY(180deg)","rotateY(90deg)","rotateX(-90deg)","rotateX(90deg)"].map((angle,i)=>
            <div key={angle} style={{backgroundImage:"url("+url+")",backgroundPosition:(i%3)*50+"% "+Math.floor(i/3)*100+"%",
              transform:angle+" translateZ(calc(var(--side) / -2))"}}/>)}
        </div>}
    </div>
    <div className="ed-row">
      <select value={level} aria-label="360° 화면 층 선택" onChange={e=>{setUrl("");choose(+e.target.value);orient([0,-8]);}}>
        {names.map((name,i)=><option key={i} value={i}>{name}</option>)}</select>
      <button type="button" onClick={()=>orient([0,-8])}><RotateCcw size={15}/> 처음 시점</button>
      <span>드래그하거나 방향키로 둘러보세요.</span>
    </div>
  </section>;
}
