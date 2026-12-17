import type {DraftAction,PlacePreview} from "@/lib/api";
import {styleRooms} from "./interiors.ts";
import {customAction,finishesOf,roomFurniture,surfaces,type Piece,type Finishes} from "./individualDesign.ts";

const finishWords:Record<string,NonNullable<Finishes["floor_finish"]>>={
  오크:"oak",월넛:"walnut",석재:"stone",콘크리트:"concrete",회벽:"plaster",모래색:"sand",
};
const materials:Record<string,NonNullable<Piece["material"]>>={
  오크:"oak",리넨:"linen",린넨:"linen",가죽:"leather",석재:"stone",콘크리트:"concrete",금속:"metal",
};
const colors:Record<string,string>={베이지:"#dac4a6",화이트:"#ffffff",흰색:"#ffffff",검정:"#191714",블랙:"#191714"};
const categories:Record<string,RegExp>={
  테이블:/table|round|테이블|탁자/,의자:/chair|stool|의자/,소파:/sofa|소파/,카운터:/counter|카운터/,
};

export function isDetailRequest(text:string){
  return /(?:바닥|천장|벽|의자|테이블|소파|카운터|선택한?\s*가구)/.test(text)
    && /(?:오크|월넛|석재|콘크리트|회벽|모래색|리넨|린넨|가죽|금속|베이지|화이트|흰색|검정|블랙|#[a-f\d]{6})/i.test(text)
    && /(?:바꿔|바꾸|변경|적용|입혀|설정|수정|칠해)/.test(text)
    && !/(?:https?:|지도|장소 검색|카페 만들|공간 생성)/.test(text);
}
function word<T>(words:Record<string,T>,text:string){
  const matches=Object.entries(words).filter(([key])=>text.includes(key));
  if(matches.length>1)throw Error("한 번에 한 가지 마감이나 색상을 지정해 주세요.");
  return matches[0]?.[1];
}
export function detailCommand(model:PlacePreview,text:string,selected?:string|null):DraftAction{
  const rooms=styleRooms(model);
  const named=rooms.filter(({room})=>room.name && text.includes(room.name));
  const matching=selected?rooms.find(({room})=>roomFurniture(model,room.id).some(i=>i.id===selected)):undefined;
  const room=named.length===1?named[0]:named.length?undefined:matching??(rooms.length===1?rooms[0]:undefined);
  if(!room)throw Error("수정할 방 하나를 골라 이름을 적어 주세요. "+rooms.map(r=>r.room.name).join(" · "));
  if(!room.design)throw Error("‘"+room.room.name+"’에 먼저 인테리어 스타일을 적용해 주세요.");
  const finishes=finishesOf(room.design);
  const items=roomFurniture(model,room.room.id);
  const changes:Record<string,Piece>={};
  const targets=surfaces.filter(s=>new RegExp(s.label+(s.label==="벽"?"(?!돌)":"")).test(text.replace(/회벽/g,"")));
  const category=Object.keys(categories).filter(key=>text.includes(key));
  if(targets.length+category.length>1 || /(?:추가|삭제|조명|색온도|밝기|옮겨|이동)/.test(text))
    throw Error("한 번에 한 종류씩 수정해 주세요. 예를 들어 ‘바닥을 월넛으로 바꿔 줘’라고 입력하세요.");
  if(targets.length){
    const finish=word(finishWords,text);
    if(!finish)throw Error("마감재는 오크, 월넛, 석재, 콘크리트, 회벽, 모래색 중에서 골라 주세요.");
    finishes[targets[0].key]=finish;
  }else{
    const material=word(materials,text);
    const color=text.match(/#[a-f\d]{6}(?![a-f\d])/i)?.[0]?.toLowerCase()??word(colors,text);
    if(!material && !color)throw Error("가구 재질이나 색상 코드를 확인해 주세요.");
    const kind=category[0];
    const candidates=items.filter(i=>!kind || categories[kind].test((i.model_preset??i.type)+" "+i.label));
    const ordinal=text.match(/(\d+)\s*번(?:째)?/);
    const picked=ordinal?candidates[+ordinal[1]-1]:candidates.find(i=>i.id===selected);
    const all=kind && /전체|모두|전부/.test(text);
    const targets=all?candidates:picked?[picked]:!ordinal && kind && candidates.length===1?candidates:[];
    if(!targets.length)throw Error(candidates.length?
      "수정할 가구를 화면에서 선택하거나 번호로 지정하세요. "+candidates.map((o,i)=>(i+1)+"번 "+o.label).join(" · "):
      "이 방에 수정 가능한 가구가 없어요.");
    for(const obj of targets)changes[obj.id]={...obj.furniture_design,...(material?{material}:{}),...(color?{color}:{})};
  }
  const action=customAction(room.room.id,room.design,finishes,items,changes);
  if(!action)throw Error("이미 같은 설정이에요.");
  return action;
}
