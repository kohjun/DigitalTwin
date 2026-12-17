// GLB 2.0, a single embedded buffer. The panorama atlas for each floor is an
// ordinary JPEG image referenced by scene extras, never an external texture.
const MAGIC=0x46546c67, JSON_CHUNK=0x4e4f534a, BIN=0x004e4942;
export const modelLimit=60*1024*1024;
const padded=(n:number)=>Math.ceil(n/4)*4;
function check(value:unknown):asserts value{
  if(!value)throw Error("보관된 3D 파일의 형식이 올바르지 않아요.");
}
export async function verifyArchive(bytes:ArrayBuffer,meta:{sha256:string;size:number;format:string}){
  if(meta.format!=="glb-v1" || bytes.byteLength>modelLimit || bytes.byteLength!==meta.size)
    throw Error("발행본의 3D 파일 크기나 버전이 일치하지 않아요.");
  const hash=await crypto.subtle.digest("SHA-256",bytes);
  const hex=Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,"0")).join("");
  if(hex!==meta.sha256)throw Error("3D 파일이 발행 당시와 달라 열 수 없어요. 다시 받아 주세요.");
}

function unpack(file:ArrayBuffer){
  const data=new DataView(file);
  const at=(i:number)=>data.getUint32(i,true);
  check(file.byteLength>=28 && file.byteLength<=modelLimit && at(0)===MAGIC && at(4)===2
    && at(8)===file.byteLength && at(16)===JSON_CHUNK);
  const start=28+at(12);
  check(start<=file.byteLength && at(start-4)===BIN && start+at(start-8)===file.byteLength);
  const doc=JSON.parse(new TextDecoder().decode(new Uint8Array(file,20,at(12))));
  check(doc.buffers?.length===1 && doc.buffers[0].uri===undefined &&
    (doc.images??[]).every((i:{uri?:string})=>i.uri===undefined));
  const info=doc.scenes[doc.scene??0].extras.dreyfuss;
  check(info.version===1 && info.engine==="three-187");
  return {doc,start,info};
}

export function embedViews(file:ArrayBuffer,views:Uint8Array[]){
  const {doc,start,info}=unpack(file);
  check(views.length===info.floors);
  let offset=file.byteLength-start;
  doc.images??=[];
  info.views=views.map(bytes=>{
    const bufferView=doc.bufferViews.push({buffer:0,byteOffset:offset,byteLength:bytes.byteLength})-1;
    offset+=padded(bytes.byteLength);
    return doc.images.push({bufferView,mimeType:"image/jpeg"})-1;
  });
  doc.buffers[0].byteLength=offset;
  const json=new TextEncoder().encode(JSON.stringify(doc));
  const length=padded(json.byteLength),total=28+length+offset;
  if(total>modelLimit)throw Error("3D 원본이 60MB를 넘어요. 모델을 줄인 후 다시 발행하세요.");
  const out=new Uint8Array(total), header=new DataView(out.buffer);
  const set=(i:number,n:number)=>header.setUint32(i,n,true);
  set(0,MAGIC);set(4,2);set(8,total);set(12,length);set(16,JSON_CHUNK);
  out.fill(32,20,20+length);out.set(json,20);
  set(20+length,offset);set(24+length,BIN);
  let pos=28+length;
  out.set(new Uint8Array(file,start),pos);
  pos+=file.byteLength-start;
  for(const view of views){out.set(view,pos);pos+=padded(view.byteLength);}
  return out.buffer;
}

export function floorView(file:ArrayBuffer,index:number){
  const {doc,start,info}=unpack(file);
  const image=doc.images[info.views[index]];
  check(image?.mimeType==="image/jpeg");
  const {byteOffset=0,byteLength,buffer}=doc.bufferViews[image.bufferView];
  check(buffer===0 && Number.isInteger(byteOffset) && byteOffset>=0 && Number.isInteger(byteLength)
    && byteLength>0 && start+byteOffset+byteLength<=file.byteLength);
  return new Blob([new Uint8Array(file,start+byteOffset,byteLength)],{type:"image/jpeg"});
}
