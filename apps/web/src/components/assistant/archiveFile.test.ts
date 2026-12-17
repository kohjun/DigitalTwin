import assert from "node:assert/strict";
import test from "node:test";
import {createHash} from "node:crypto";
import {embedViews,floorView,verifyArchive} from "./archiveFile.ts";

// Tiny layout-only fixture. PNG/JPEG payload validation runs at the API boundary.
function sample(){
  const doc={asset:{version:"2.0"},scenes:[{extras:{dreyfuss:{version:1,engine:"three-187",floors:2}}}],
    buffers:[{byteLength:4}],bufferViews:[{buffer:0,byteOffset:0,byteLength:4}],
    images:[{mimeType:"image/png",bufferView:0}]};
  const json=new TextEncoder().encode(JSON.stringify(doc));
  const length=Math.ceil(json.length/4)*4;
  const bytes=new Uint8Array(32+length);
  new Uint32Array(bytes.buffer,0,5).set([0x46546c67,2,bytes.length,length,0x4e4f534a]);
  bytes.fill(32,20,20+length);bytes.set(json,20);
  new Uint32Array(bytes.buffer,20+length,2).set([4,0x004e4942]);
  bytes.set([5,4,3,2],28+length);
  return bytes.buffer;
}
test("층별 화면을 붙여도 원래 모델과 텍스처의 바이너리 오프셋을 보존한다",async()=>{
  const views=[new Uint8Array([1,2,3,4,5]),new Uint8Array([9,8,7])];
  const frozen=embedViews(sample(),views);
  const header=new DataView(frozen);
  assert.equal(header.getUint32(8,true),frozen.byteLength);
  const start=28+header.getUint32(12,true);
  assert.equal(header.getUint32(start-8,true),frozen.byteLength-start);
  assert.deepEqual([...new Uint8Array(frozen,start,4)],[5,4,3,2]);
  for(const [index,view] of views.entries()){
    const image=floorView(frozen,index);
    assert.equal(image.type,"image/jpeg");
    assert.deepEqual(new Uint8Array(await image.arrayBuffer()),view);
  }
  assert.throws(()=>embedViews(sample(),views.slice(0,1)));
  assert.throws(()=>floorView(frozen,2));
});
test("잘린 원본, 동일 크기의 모델 교체, 잘못된 형식은 열기와 다운로드 전에 차단한다",async()=>{
  const file=sample();
  const sha256=createHash("sha256").update(new Uint8Array(file)).digest("hex");
  const meta={format:"glb-v1",size:file.byteLength,sha256};
  await verifyArchive(file,meta);
  await assert.rejects(verifyArchive(file.slice(0,-1),meta),/크기/);
  await assert.rejects(verifyArchive(file,{...meta,format:"unknown"}),/버전/);
  new Uint8Array(file)[file.byteLength-1]^=1;
  await assert.rejects(verifyArchive(file,meta),/발행 당시/);
});
