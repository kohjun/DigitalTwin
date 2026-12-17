import { isInside, type CollisionWorld } from "../../../../components/walkthrough/collision.ts";
import { catalog, maxAdditions, type Product } from "./catalog.ts";

export type Pose = { id: string; x: number; y: number; angle: number };
export type Furniture = Pose & { catalogId?: string; sourceId?: string; name: string; width: number; depth: number; set?: string };
type Gltf = {
  nodes: {name: string; mesh?: number; translation: number[]; rotation?: number[]}[];
  meshes: {primitives: {attributes: {POSITION: number}}[]}[];
  accessors: {min: number[]; max: number[]}[];
};
const round = (x: number) => Math.round(x * 1000) / 1000;
export const angleOf = (a: number) => round(((a % 360) + 360) % 360) % 360;
const names: Record<string,string> = {
  chair: "의자", round_table: "원형 테이블", table: "메인 테이블", poker_table: "포커 테이블",
  billiard_table: "당구대", arcade_machine: "게임기", dart_board: "다트 기기",
};
export function readFurniture(data: Gltf): Furniture[] {
  const items: Furniture[] = [];
  for (const n of data.nodes) {
    if (n.mesh === undefined || n.name === "prop_chandelier") continue;
    const bounds = data.meshes[n.mesh].primitives.map(p => data.accessors[p.attributes.POSITION]);
    const size = (axis: number) => round(Math.max(...bounds.map(b => b.max[axis])) - Math.min(...bounds.map(b => b.min[axis])));
    const [x,,z] = n.translation;
    const [,ry,,rw] = n.rotation ?? [0,0,0,1];
    const key = n.name.slice(5).replace(/_\d+$/, "");
    const num = Number(n.name.match(/\d+$/)?.[0] ?? 0);
    // The exported model numbers four chairs per side along each table row.
    let set: string | undefined;
    if (key === "chair" && num <= 10) set = "prop_poker_table";
    if (key === "chair" && num >= 11 && num <= 18) set = "prop_round_table_" + (1 + Math.floor((num-11)/2));
    if (key === "chair" && num >= 19 && num <= 50) set = "prop_table_" + (1 + Math.floor(((num-19)%16)/4));
    if (["round_table","table","poker_table"].includes(key)) set = n.name;
    items.push({ id:n.name, name:(names[key] ?? key) + (num ? " " + num : ""), set,
      x:round(x), y:round(-z), angle:angleOf(360*Math.atan2(ry,rw)/Math.PI), width:size(0), depth:size(2) });
  }
  return items.sort((a,b) => Number(a.id.startsWith("prop_chair")) - Number(b.id.startsWith("prop_chair")) ||
    a.name.localeCompare(b.name, "ko", { numeric:true }));
}

export function transform(items: Furniture[], id: string, change: Partial<Omit<Pose,"id">>, together: boolean) {
  const pivot = items.find(p => p.id === id)!;
  const target = {...pivot, ...change};
  const turn = target.angle - pivot.angle;
  const c = Math.cos(turn*Math.PI/180), s = Math.sin(turn*Math.PI/180);
  return items.map(p => {
    if (p.id !== id && !(together && pivot.set && p.set === pivot.set)) return p;
    const dx = p.x-pivot.x, dy = p.y-pivot.y;
    return {...p, x:round(target.x+dx*c-dy*s), y:round(target.y+dx*s+dy*c), angle:angleOf(p.angle+turn)};
  });
}

type Change = (Pose & {catalogId?:string;sourceId?:string}) | {id:string; deleted:true};
const newId = /^new_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function changes(items: Furniture[], original: Furniture[]): Change[] {
  const current = new Map(items.map(p=>[p.id,p]));
  const result: Change[] = [];
  for (const old of original) {
    const p = current.get(old.id);
    if (!p) result.push({id:old.id,deleted:true});
    else if (p.catalogId || p.x!==old.x || p.y!==old.y || p.angle!==old.angle) {
      result.push({id:p.id,x:p.x,y:p.y,angle:p.angle,...(p.catalogId && {catalogId:p.catalogId})});
    }
    current.delete(old.id);
  }
  for (const {id,x,y,angle,catalogId,sourceId} of current.values()) result.push({id,x,y,angle,...(sourceId?{sourceId}:{catalogId})});
  return result;
}

export function modelAt(product:Product, {id,x,y,angle}:Pose, base?:Furniture):Furniture {
  const [width,depth] = product.targetSizeM;
  // Only replacements with the same role stay linked to the original seating group.
  const seat = base?.id.startsWith("prop_chair");
  const compatible = seat ? product.id.includes("chair") : ["tables","game"].includes(product.category);
  return {id,x,y,angle,catalogId:product.id,name:product.label,width,depth,set:compatible?base?.set:undefined};
}

export function restore(original: Furniture[], raw: unknown) {
  if (!Array.isArray(raw) || raw.length > original.length+maxAdditions) throw Error("잘못된 가구 목록");
  const current=new Map(original.map(p=>[p.id,p]));
  const seen=new Set<string>();
  let added=0;
  for (const p of raw) {
    if (!p || typeof p.id!=="string" || seen.has(p.id)) throw Error("잘못된 가구 ID");
    seen.add(p.id);
    const old=current.get(p.id);
    if (p.deleted===true && old && Object.keys(p).length===2) {current.delete(p.id);continue;}
    if (Object.keys(p).some(key=>!["id","x","y","angle","catalogId","sourceId"].includes(key)) ||
        ![p.x,p.y,p.angle].every(Number.isFinite) || p.x < .21 || p.x > 25.204 || p.y < .187 || p.y > 22.399) {
      throw Error("가구 위치를 확인해 주세요.");
    }
    if (!old && (!newId.test(p.id) || ++added>maxAdditions)) throw Error("추가 가구를 확인해 주세요.");
    const pose={id:p.id,x:p.x,y:p.y,angle:angleOf(p.angle)};
    const product=catalog.find(c=>c.id===p.catalogId);
    if ("sourceId" in p) {
      const source=original.find(i=>i.id===p.sourceId);
      if (old || !source || "catalogId" in p) throw Error("잘못된 복제 원본입니다.");
      current.set(p.id,{...source,...pose,sourceId:source.id,set:undefined});
    } else if (product) current.set(p.id,modelAt(product,pose,old));
    else if (old && !("catalogId" in p)) current.set(p.id,{...old,...pose});
    else throw Error("등록되지 않은 가구입니다.");
  }
  return [...current.values()];
}

// Plan footprint of the native mesh, expressed in venue metres.
export function corners(p: Furniture) {
  const a = p.angle*Math.PI/180, c = Math.cos(a), s = Math.sin(a);
  return [[-1,-1],[1,-1],[1,1],[-1,1]].map(([u,v]) => ({
    x:p.x+(u*p.width*c-v*p.depth*s)/2, y:p.y+(u*p.width*s+v*p.depth*c)/2,
  }));
}

export function overlapDepth(a: Furniture, b: Furniture) {
  if (Math.hypot(a.x-b.x,a.y-b.y) > (Math.hypot(a.width,a.depth)+Math.hypot(b.width,b.depth))/2) return 0;
  const one = corners(a), two = corners(b);
  const depths = [a.angle,b.angle].flatMap(angle => [angle,angle+90].map(d => {
    const t = d*Math.PI/180;
    const project = (p: {x:number;y:number}) => p.x*Math.cos(t)+p.y*Math.sin(t);
    const x = one.map(project), y = two.map(project);
    return Math.min(Math.max(...x)-Math.min(...y),Math.max(...y)-Math.min(...x));
  }));
  return Math.max(0, Math.min(...depths));
}

// Reject walls crossing the footprint, including columns entirely inside it.
function fits(p:Furniture,world:CollisionWorld) {
  if (!isInside(world,p)) return false;
  const a=p.angle*Math.PI/180, c=Math.cos(a), s=Math.sin(a);
  return !world.segments.some(({ax,ay,bx,by})=>{
    const x=ax-p.x, y=ay-p.y, dx=bx-ax, dy=by-ay;
    let lo=0, hi=1;
    function clip(origin:number,step:number,r:number) {
      if (Math.abs(step)<1e-10) return Math.abs(origin)<r;
      const start=(-r-origin)/step,end=(r-origin)/step;
      lo=Math.max(lo,Math.min(start,end));
      hi=Math.min(hi,Math.max(start,end));
      return lo<hi;
    }
    return clip(x*c+y*s,dx*c+dy*s,p.width/2) && clip(y*c-x*s,dy*c-dx*s,p.depth/2);
  });
}

export function validateLayout(items:Furniture[],original:Furniture[],world:CollisionWorld) {
  const baseline=new Map(original.map(p=>[p.id,p]));
  const invalid=new Set<string>();
  let warning="";
  for (const p of items) {
    const old=baseline.get(p.id);
    if (old && !p.catalogId && p.x===old.x && p.y===old.y && p.angle===old.angle) continue;
    const other=items.find(i=>{
      if (i===p) return false;
      const prev=baseline.get(i.id);
      const a=p.sourceId && i.sourceId && p.sourceId!==i.sourceId ? baseline.get(p.sourceId) : old;
      const b=p.sourceId && i.sourceId && p.sourceId!==i.sourceId ? baseline.get(i.sourceId) : prev;
      const allowance=a && b && !i.catalogId && !p.catalogId ? overlapDepth(a,b)+.01 : .0001;
      return overlapDepth(p,i)>allowance;
    });
    if (other || !fits(p,world)) {
      invalid.add(p.id);
      if(other) invalid.add(other.id);
      warning ||= other ? p.name+" · "+other.name+" 외곽이 겹쳐요." : p.name+" 외곽이 벽을 벗어나요.";
    }
  }
  return {invalid,warning};
}

export function findSpace(product:Product,id:string,items:Furniture[],world:CollisionWorld,anchor?:Furniture) {
  const x=Math.round((anchor?.x??12)*5), y=Math.round((anchor?.y??12)*5);
  const p=modelAt(product,{id,x:0,y:0,angle:0});
  // Search outward on a 20 cm grid with a small clearance on every side.
  const padded={...p,width:p.width+.1,depth:p.depth+.1};
  for(let r=0;r<=127;r++) {
    for(let i=-r;i<=r;i++) for(let j=-r;j<=r;j+=Math.abs(i)===r?1:2*r) {
      padded.x=(x+i)/5; padded.y=(y+j)/5;
      if(padded.x<.21 || padded.x>25.204 || padded.y<.187 || padded.y>22.399) continue;
      if(fits(padded,world) && items.every(item=>!overlapDepth(padded,item)))
        return {...p,x:padded.x,y:padded.y};
    }
  }
}

/** Rotate an explicit selection about its centre. A linked dining set uses its table as the pivot. */
export function moveSelection(items:Furniture[],ids:ReadonlySet<string>,dx:number,dy:number,turn=0,pivot?:Pose) {
  const selected=items.filter(p=>ids.has(p.id));
  if(!selected.length) return items;
  const x=pivot?.x??selected.reduce((sum,p)=>sum+p.x,0)/selected.length;
  const y=pivot?.y??selected.reduce((sum,p)=>sum+p.y,0)/selected.length;
  const c=Math.cos(turn*Math.PI/180),s=Math.sin(turn*Math.PI/180);
  return items.map(p=>ids.has(p.id)?{...p,
    x:round(x+dx+(p.x-x)*c-(p.y-y)*s),y:round(y+dy+(p.x-x)*s+(p.y-y)*c),
    angle:angleOf(p.angle+turn)}:p);
}

export function copySelection(items:Furniture[], ids:ReadonlySet<string>, world:CollisionWorld, original:Furniture[]) {
  const chosen=items.filter(p=>ids.has(p.id));
  if(!chosen.length || items.filter(p=>p.id.startsWith("new_")).length+chosen.length>maxAdditions) return;
  const copies=chosen.map(p=>({...p,id:"new_"+crypto.randomUUID(),set:undefined,
    sourceId:p.catalogId?undefined:p.sourceId??p.id}));
  // Test each translation as one rigid arrangement, closest positions first.
  const minX=.21-Math.min(...copies.map(p=>p.x)),maxX=25.204-Math.max(...copies.map(p=>p.x));
  const minY=.187-Math.min(...copies.map(p=>p.y)),maxY=22.399-Math.max(...copies.map(p=>p.y));
  const offsets:[number,number][]=[];
  for(let i=Math.ceil(minX*5);i<=maxX*5;i++)for(let j=Math.ceil(minY*5);j<=maxY*5;j++)
    offsets.push([i/5,j/5]);
  offsets.sort(([x,y],[a,b])=>x*x+y*y-a*a-b*b);
  for(const [dx,dy] of offsets) {
    const next:Furniture[]=[];
    for(const p of copies) {
      const moved={...p,x:round(p.x+dx),y:round(p.y+dy)};
      const pad={...moved,width:p.width+.06,depth:p.depth+.06};
      if(!fits(pad,world)||items.some(other=>overlapDepth(pad,other)>0)) break;
      next.push(moved);
    }
    if(next.length===copies.length) {
      if(validateLayout(next,original,world).warning) return;
      return next;
    }
  }
}
