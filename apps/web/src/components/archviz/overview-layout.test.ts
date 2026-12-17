import assert from "node:assert/strict";
import test from "node:test";
import {overviewLayout, type LevelBox, type View} from "./overview-layout.ts";

const boxes:LevelBox[]=Array.from({length:8},(_,i)=>({
  min:[200+i*.85,i*3.5-.16,-42+i*.3],
  max:[213+i*.2,i*3.5+3,-31+i*.2],
}));

function project(view:View,width:number,height:number){
  const {target,eye,offsets,zoom}=overviewLayout(boxes,view,width,height);
  const [dx,dy,dz]=eye.map((x,i)=>x-target[i]);
  const length=Math.hypot(dx,dy,dz),flat=Math.hypot(dx,dz);
  const result:{low:number;high:number}[]=[];
  for(const [i,{min,max}] of boxes.entries()){
    const shift=offsets[i];
    if(shift===null)continue;
    let low=Infinity,high=-Infinity;
    for(const x of [min[0],max[0]])for(const y of [min[1],max[1]])for(const z of [min[2],max[2]]){
      const u=((x-target[0])*dz-(z-target[2])*dx)/flat;
      const v=((y+shift-target[1])*flat-dy*((x-target[0])*dx+(z-target[2])*dz)/flat)/length;
      assert.ok(Math.abs(u*zoom)<width/2 && Math.abs(v*zoom)<height/2);
      low=Math.min(low,v);high=Math.max(high,v);
    }
    result.push({low,high});
  }
  return result;
}

test("비정렬 8층 건물과 분리 조감도, 한 층 보기가 모바일과 가로 화면에 들어온다",()=>{
  for(const [w,h] of [[1200,660],[375,220],[420,690]]){
    assert.equal(project("building",w,h).length,8);
    const exploded=project("split",w,h);
    assert.equal(exploded.length,8);
    for(let i=1;i<8;i++)assert.ok(exploded[i].low>exploded[i-1].high);
    assert.equal(project(3,w,h).length,1);
  }
});
