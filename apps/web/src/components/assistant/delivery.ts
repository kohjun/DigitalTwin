import type {LayoutOut} from "@/lib/api";
import type {Choice} from "./conversation.ts";
import {csvCell,type Handoff} from "./designFiles.ts";
import {designLevels,type DesignItem} from "./designReport.ts";
import type {SurveyEntry,SurveyFloor} from "./designSurvey.ts";

export type Worksheet = Record<string,string>;
export type Mode="실측"|"견적"|"설치";
export const steps=["미설치","설치 완료","누락","대체"] as const;
export const verifications=["반입 경로","문 열림","통로 폭"] as const;

export function decodeWorksheet(raw:string|null):Worksheet{
  if(!raw)return {};
  const data:unknown=JSON.parse(raw);
  if(!data || typeof data!=="object" || Array.isArray(data) ||
    Object.values(data).some(v=>typeof v!=="string" || v.length>500))throw Error("현장 기록을 읽을 수 없어요.");
  return data as Worksheet;
}

export type Product={code:string;item:DesignItem;stockKey?:string;positions:string[];required:number};

export function products(choice:Choice,data:Handoff,survey:SurveyFloor[]){
  const result=new Map<string,Product>();
  const levels=designLevels(choice);
  survey.forEach((f,i)=>{
    const objects=new Map(levels[i].level.doc.objects.map(o=>[o.id,o]));
    for(const e of f.entries){
      if(e.room==null || e.item==null)continue;
      const item=data.floors[i].rooms[e.room].items[e.item];
      const obj=objects.get(item.id);
      const stockKey=obj?.model_asset_id?"asset:"+obj.model_asset_id.toLowerCase():
        obj?.model_preset?"preset:"+obj.model_preset:undefined;
      const key=JSON.stringify([stockKey??item.name,item.size,item.material,item.color,item.style]);
      const product:Product=result.get(key)??{code:"P"+(result.size+1),stockKey,item,positions:[],required:0};
      product.positions.push(e.code);
      product.required+=item.quantity;
      result.set(key,product);
    }
  });
  return Array.from(result.values());
}

// A shared stock record cannot tell which colour or finish is available.
// Never allocate the same units to more than one product or replace a manual count.
export function fillStock(list:Product[],values:Worksheet,stock:LayoutOut["stock"]){
  const quantities=new Map(stock?.map(s=>[s.model_key,s.quantity]));
  const variants=new Map<string,number>();
  for(const {stockKey} of list)if(stockKey)variants.set(stockKey,(variants.get(stockKey)??0)+1);
  const changes:Worksheet={};
  for(const {stockKey,code} of list){
    if(!stockKey || variants.get(stockKey)!==1 || values[code+"-stock"])continue;
    const n=quantities.get(stockKey);
    if(n!=null)changes[code+"-stock"]=String(n);
  }
  return changes;
}

function integer(value:string){
  return /^\d{1,12}$/.test(value)?Number(value):null;
}

export function quote(product:Product,values:Worksheet){
  const val=(part:string)=>values[product.code+"-"+part]??"";
  const stock=integer(val("stock")),price=integer(val("price"));
  const shortage=stock==null?null:Math.max(0,product.required-stock);
  const source=val("source").trim(),date=val("date");
  const mode=val("mode")==="대여"?"대여":"구매";
  const amount=shortage===0?0:shortage!=null && price!=null && source && date?shortage*price:null;
  return {stock,price,shortage,source,date,mode,amount};
}

export function measurement(e:SurveyEntry,key:string,values:Worksheet){
  const value=values[e.code+"-"+key];
  const actual=/^-?\d{1,8}$/.test(value)?Number(value):null;
  const allowed=actual!=null && (key.startsWith("중심 ") || actual>0 ||
    (actual===0 && (key==="벽 시작점 거리" || key==="설치면에서 띄운 높이")));
  return {actual:allowed?actual:null,delta:allowed?actual-e.values[key]:null};
}

export function roomName(data:Handoff,f:number,e:SurveyEntry){
  return e.room==null?"공용":data.floors[f].rooms[e.room]?.name??"공간 미지정";
}

export function fieldCsv(mode:Mode,data:Handoff,survey:SurveyFloor[],list:Product[],values:Worksheet){
  type Cell = string|number|null|undefined;
  const rows:Cell[][]=[];
  if(mode==="견적"){
    rows.push(["품목","이름","디자인","재질","색상","규격","설치 번호","필요","사용 가능","부족","조달","단가 (원)","출처","기준일","확인 금액 (원)"]);
    for(const product of list){
      const {code,item:p,positions,required}=product;
      const q=quote(product,values);
      rows.push([code,p.name,p.style,p.material,p.color,p.size,positions.join(" "),required,q.stock??"미확인",
        q.shortage??"미확정",q.mode,q.price??"미확정",q.source,q.date,q.amount??"미확정"]);
    }
  }else{
    rows.push(mode==="실측"?["층","공간","번호","대상","근거","항목","설계 (mm)","실측 (mm)","실측 − 설계 (mm)","메모","사진 확인 범위"]:
      ["층","공간","설치 번호","이름","규격","색상","중심 X (mm)","중심 Y (mm)","설치면에서 띄운 높이 (mm)","각도 (°)","설치 상태","메모",...verifications]);
    survey.forEach((f,i)=>{
      for(const e of f.entries){
        const common=[data.floors[i].name,roomName(data,i,e),e.code,e.name];
        if(mode==="실측"){
          for(const [key,planned] of Object.entries(e.values)){
            const {actual,delta}=measurement(e,key,values);
            rows.push([...common,e.source,key,planned,actual??"미확인",delta,values[e.code+"-note"],f.coverage]);
          }
        }else if(e.room!=null && e.item!=null){
          const item=data.floors[i].rooms[e.room].items[e.item];
          rows.push([...common,item.size,item.color,e.values["중심 X"],e.values["중심 Y"],e.values["설치면에서 띄운 높이"],
            item.rotation,values[e.code+"-status"]||steps[0],values[e.code+"-install"],
            ...verifications.map(key=>values["floor-"+i+key]?"확인":"미확인")]);
        }
      }
    });
  }
  return "\uFEFF"+rows.map((row,i)=>[...(i?[data.title,"v"+data.version]:["시안명","발행 버전"]),...row].map(csvCell).join(","))
    .join("\r\n")+"\r\n";
}
