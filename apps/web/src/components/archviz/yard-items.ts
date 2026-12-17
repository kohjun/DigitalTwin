import type { DraftAction, LayoutObject, Point } from "@/lib/api";
import type { Level, Yard, YardItem } from "./connected-types.ts";

// Local coordinates start on the left end of the terrace's shared edge.
// This keeps outdoor furniture attached to its door even on rotated plans.
const specs:Record<YardItem["kind"],[string,string,string,number,number,number,number]>={
  chair:["chair_wood","의자","chair_row",.46,.48,.82,1],
  table:["table_party","테이블","table",1.6,.8,.75,0],
  sofa:["sofa_3seat","소파","chair_row",2.1,.88,.78,3],
  plant:["plant_tall","화분","prop",.55,.55,1.55,0],
  bench:["terrace_bench","벤치","chair_row",1.65,.57,.8,3],
};
function frame(level:Level){
  const room=level.floor.spaces.find(s=>s.id==="walk-yard")!;
  const [[x,y],[u,v]]=room.boundary;
  const length=Math.hypot(u-x,v-y),c=(u-x)/length,s=(v-y)/length;
  return {angle:Math.atan2(s,c)*180/Math.PI,
    world:([a,b]:Point):Point=>[x+c*a-s*b,y+s*a+c*b],
    delta:(dx:number,dy:number):Point=>[dx*c+dy*s,dy*c-dx*s]};
}

type Rect={x:number;y:number;w:number;d:number};
function rectangle({kind,center:[x,y],angle}:YardItem):Rect{
  const [,,,w,d]=specs[kind];
  const cos=Math.abs(Math.cos(angle*Math.PI/180)),sin=Math.abs(Math.sin(angle*Math.PI/180));
  return {x,y,w:(cos*w+sin*d)/2,d:(cos*d+sin*w)/2};
}
function occupied(level:Level,yard:Yard):Rect[]{
  const door=level.floor.openings!.find(d=>d.id===yard.door)!;
  return [{x:yard.width/2,y:.62,w:door.width_m/2+.1,d:.62}];
}
function fits(yard:Yard,used:Rect[],r:Rect){
  return r.x-r.w>=.04 && r.y-r.d>=.04 && r.x+r.w<=yard.width-.04 && r.y+r.d<=yard.depth-.04 &&
    used.every(other=>Math.abs(r.x-other.x)>r.w+other.w+.04 || Math.abs(r.y-other.y)>r.d+other.d+.04);
}

export function attachYardItems(level:Level,yard:Yard){
  if(!yard.items?.length)return;
  const used=occupied(level,yard);
  const {world,angle}=frame(level);
  const items=yard.items.map((item):LayoutObject=>{
    const r=rectangle(item);
    if(!fits(yard,used,r))throw Error("야외 가구가 경계나 출입구, 다른 가구와 겹칩니다. 야외 크기나 배치를 조정해 주세요.");
    used.push(r);
    const [model_preset,label,type,w,d,height_m,seat_count]=specs[item.kind];
    return {id:item.id,model_preset,label:"야외 "+label,type,height_m,seat_count,blocks_walking:true,mount_offset_m:0,tags:[],
      footprint:{shape:"rect",center:world(item.center),size:[w,d],rotation_deg:angle+item.angle}};
  });
  level.doc={...level.doc,objects:[...level.doc.objects??[],...items]};
}

export function editYard(level:Level,yard:Yard,action:DraftAction):Yard{
  const items=[...yard.items??[]];
  const count=action.count??1;
  if(action.op==="add"){
    if(!action.kind || !(action.kind in specs))throw Error("야외에는 의자, 테이블, 소파, 벤치, 화분을 놓을 수 있어요.");
    if(items.length+count>150)throw Error("한 야외 구역에 가구를 150개까지 놓을 수 있어요.");
    const used=occupied(level,yard).concat(items.map(rectangle));
    for(let n=0;n<count;n++){
      const item:YardItem={id:"yard-"+crypto.randomUUID(),kind:action.kind as YardItem["kind"],center:[0,0],angle:0};
      let position:Rect|undefined;
      find: for(const angle of [0,90]){
        item.angle=angle;
        const {w,d}=rectangle(item);
        for(let y=yard.depth-d-.12;y>=d+.04;y-=.12)for(let x=w+.12;x<=yard.width-w-.04;x+=.12){
          const r={x,y,w,d};
          if(fits(yard,used,r)){position=r;break find;}
        }
      }
      if(!position)throw Error("야외에 가구를 놓을 자리가 부족합니다. 수량을 줄여 주세요.");
      item.center=[position.x,position.y];used.push(position);items.push(item);
    }
  }else{
    if(!["rotate","move","remove"].includes(action.op))throw Error("야외 가구를 선택해 이동, 회전 또는 삭제해 주세요.");
    const targets=items.filter(i=>action.object_id?i.id===action.object_id:i.kind===action.kind).slice(-count);
    if(targets.length!==count)throw Error("해당 야외 가구를 찾을 수 없어요.");
    const [dx,dy]=frame(level).delta(action.dx_m??0,action.dy_m??0);
    for(const item of targets){
      const i=items.indexOf(item);
      if(action.op==="remove")items.splice(i,1);
      else if(action.op==="rotate")items[i]={...item,angle:(item.angle+action.rotation_deg)%360};
      else items[i]={...item,center:[item.center[0]+dx,item.center[1]+dy]};
    }
  }
  return {...yard,items};
}
