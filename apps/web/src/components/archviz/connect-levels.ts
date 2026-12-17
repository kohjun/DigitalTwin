import type { Floor, Point } from "@/lib/api";
import { doorFrame, type DoorFrame } from "../../lib/plan-geometry.ts";
import { doorIsOpen } from "../../lib/doors.ts";
import { insideRing } from "../walkthrough/collision.ts";
import type { Connection, Level, Links, Upper, Yard } from "./connected-types.ts";
import { connectedWalk, suggestStair } from "./connected-walk.ts";
import { attachYardItems } from "./yard-items.ts";
import { minimumRun } from "./flight-geometry.ts";

type Base = Pick<Level,"floor"|"doc">;
export function exits({floor,doc}:Base) {
  return (floor.openings??[]).flatMap(door=>{
    if(door.kind!=="door" || door.connects_to!=="outside" || !doorIsOpen(door,doc) ||
      door.width_m<.55 || door.height_m<1.7 || (door.sill_m??0)>.08)return [];
    const room=floor.spaces.find(s=>s.id===door.space_id && s.kind!=="outdoor");
    const frame=room && doorFrame(room.boundary,door);
    return frame?[{door,frame,room}]:[];
  });
}

function yardBoundary(frame:DoorFrame,yard:Yard) {
  const {dir,normal,start,end}=frame;
  const mid:Point=[(start[0]+end[0])/2,(start[1]+end[1])/2];
  const at=(side:number,depth:number):Point=>[mid[0]+side*dir[0]+depth*normal[0],mid[1]+side*dir[1]+depth*normal[1]];
  const half=yard.width/2;
  const ring=[at(half,0),at(-half,0),at(-half,yard.depth),at(half,yard.depth)];
  // Clip each edge against the open rectangle, allowing a shared wall at depth zero.
  function overlaps(poly:Point[]) {
    const [x,y]=at(0,yard.depth/2);
    if(insideRing(poly,{x,y}))return true;
    const local=poly.map(([x,y])=>{
      const dx=x-mid[0],dy=y-mid[1];
      return [dx*dir[0]+dy*dir[1],dx*normal[0]+dy*normal[1]];
    });
    return local.some((a,i)=>{
      const b=local[(i+1)%local.length];
      let lo=0,hi=1;
      for(const [j,min,max] of [[0,-half+.001,half-.001],[1,.001,yard.depth-.001]]){
        const delta=b[j]-a[j];
        if(Math.abs(delta)<1e-9){if(a[j]<min||a[j]>max)return false;continue;}
        const u=(min-a[j])/delta,v=(max-a[j])/delta;
        lo=Math.max(lo,Math.min(u,v));hi=Math.min(hi,Math.max(u,v));
      }
      return hi>=lo;
    });
  }
  return {ring,overlaps};
}

export function withYard(base:Base, yard:Yard):Floor {
  const chosen=exits(base).find(e=>e.door.id===yard.door);
  if(!chosen)throw Error("열려 있는 실외 출입문을 선택해 주세요.");
  if(![yard.width,yard.depth].every(v=>Number.isFinite(v)&&v>=1.2&&v<=40))throw Error("야외 폭과 깊이는 1.2~40m로 입력해 주세요.");
  const {ring,overlaps}=yardBoundary(chosen.frame,yard);
  if(base.floor.spaces.some(s=>overlaps(s.boundary)))throw Error("야외 바닥이 다른 공간과 겹칩니다. 폭이나 깊이를 줄이거나 다른 문을 선택해 주세요.");
  return {...base.floor,spaces:[...base.floor.spaces,{
    id:"walk-yard",name:yard.kind?({yard:"마당",parking:"주차장",terrace:"테라스",roof:"옥상"})[yard.kind]:"야외",
    kind:"outdoor",boundary:ring,ceiling_m:0,clear_height_m:0,source:"estimated",
  }]};
}

export function minimumRise(floor:Floor){
  return Math.max(2,Math.ceil((Math.max(...floor.spaces.map(s=>s.ceiling_m))+.16)*100-1e-7)/100);
}
export function firstLevel(base:Base):Level {
  return {floor:base.floor,doc:base.doc,name:"1층",offset:[0,0],elevation:0};
}
export function upperLevel(upper:Pick<Upper,"name"|"floor"|"doc"|"rise">,lower:Level):Level{
  return {name:upper.name,floor:upper.floor,doc:upper.doc,offset:[0,0],elevation:lower.elevation+upper.rise};
}

// Revalidate saved anchors against the latest furniture instead of silently moving the stairs.
export function assemble(base:Base,links:Links) {
  const building:Connection={levels:[firstLevel(base)],flights:[]};
  const errors:string[]=[];
  function extend(level:Level, yard?:Yard|null){
    if(!yard)return level;
    try{
      const result={...level, floor:withYard(level,yard), yard};
      attachYardItems(result,yard);
      return result;
    }catch(e){
      const message=(e as Error).message;
      errors.push(message.startsWith(level.name+" ")?message:level.name+" "+message);
      return level;
    }
  }
  building.levels[0]=extend(building.levels[0],links.yard);
  for(const [i,item] of links.levels.entries()){
    const lower=building.levels[i];
    if(!item.name.trim() || links.levels.slice(0,i).some(prev=>prev.name.trim()===item.name.trim()) || item.name.trim()==="1층"){
      errors.push("각 층의 이름은 서로 다르게 입력해 주세요.");
    }
    const min=minimumRise(lower.floor);
    if(!Number.isFinite(item.rise)||item.rise<min || item.rise>12){
      errors.push(lower.name+" 층고는 천장과 바닥 두께를 포함해 "+min+"~12m로 입력해 주세요.");
    }
    const upper=extend(upperLevel(item,lower),item.yard);
    const minRun=minimumRun(item.kind??"straight",item.width);
    if(Number.isFinite(minRun) && (item.run<minRun || item.run>15)){
      errors.push(item.name+" 연결 길이는 이 폭에서 "+minRun+"~15m로 입력해 주세요.");
      break;
    }
    const solved=suggestStair(lower,upper,building.flights,i,item);
    if(!solved){
      const type=item.kind==="lift"?"엘리베이터":item.kind==="ramp"?"경사로":"계단";
      errors.push(lower.name+"과 "+item.name+"의 "+type+" 및 양쪽 진입 구간을 비워 주세요. 위치를 다시 추천받거나 도면에서 조정할 수 있어요.");
      break;
    }
    building.flights.push(solved.flight);
    building.levels.push({...upper,offset:solved.offset});
  }
  if(building.levels.some(level=>level.yard) && !errors.length){
    const {spots}=connectedWalk(building);
    for(const [index,level] of building.levels.entries()){
      if(!level.yard || spots.some(s=>s.label.endsWith("출입구") && s.point.level===index))continue;
      errors.push(level.name+" 출입구 앞 통로가 막혀 있습니다. 가구를 옮기거나 다른 출입문을 선택해 주세요.");
    }
  }
  return {building,errors};
}
