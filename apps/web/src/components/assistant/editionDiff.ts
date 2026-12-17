import type {DesignFloor,DesignRoom,DesignItem} from "./designReport.ts";

const finishes={name:"공간명",style:"스타일",floor:"바닥",wall:"벽",ceiling:"천장",brightness:"밝기 (%)",temperature:"색온도 (K)"};
const attributes={name:"이름",style:"디자인",color:"색상",material:"재질",size:"크기",quantity:"수량"};
const pos=(room:string,o:DesignItem)=>room+" · "+Number(o.x.toFixed(3))+", "+Number(o.y.toFixed(3))+" m · "+Number(o.rotation.toFixed(2))+"°";
export function editionChanges(before:DesignFloor[],after:DesignFloor[]){
  const result:{location:string;field:string;old:string;now:string}[]=[];
  const push=(location:string,field:string,a?:string|number|null,b?:string|number|null)=>{
    if(a!==b)result.push({location,field,old:a===undefined?"—":String(a??"기본"),now:b===undefined?"—":String(b??"기본")});
  };
  for(let i=0;i<Math.max(before.length,after.length);i++){
    const a=before[i],b=after[i],floor=b?.name??a.name;
    push(floor,"층",a?.name,b?.name);
    const rooms=(f:DesignFloor|undefined)=>new Map((f?.rooms??[]).map(r=>[r.id,r]));
    const left=rooms(a),right=rooms(b);
    for(const id of new Set([...left.keys(),...right.keys()])){
      const old=left.get(id),now=right.get(id);
      if(!old || !now){push(floor,"공간",old?.name,now?.name);continue;}
      for(const k of Object.keys(finishes) as (keyof typeof finishes)[])
        push(floor+" / "+now.name,finishes[k],old[k],now[k]);
    }
    // Use the durable item ID across rooms on the same floor. Never infer
    // identity from similar labels when automated props were regenerated.
    const items=(rooms:Map<string,DesignRoom>)=>new Map([...rooms.values()].flatMap(room=>
      room.items.map(item=>[item.id,{room:room.name,item}] as const)));
    const p=items(left),q=items(right);
    for(const id of new Set([...p.keys(),...q.keys()])){
      const x=p.get(id),y=q.get(id);
      const label=floor+" / "+(y??x)!.room+" / "+(y??x)!.item.name;
      if(!x || !y){push(label,x?"삭제":"추가",x&&pos(x.room,x.item),y&&pos(y.room,y.item));continue;}
      push(label,"이동·회전",pos(x.room,x.item),pos(y.room,y.item));
      for(const key of Object.keys(attributes) as (keyof typeof attributes)[])
        push(label,attributes[key],x.item[key],y.item[key]);
    }
  }
  return result;
}
