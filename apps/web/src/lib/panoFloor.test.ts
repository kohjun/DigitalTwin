import { test } from "node:test";
import { strict as assert } from "node:assert";
import { panoFloor } from "./panoFloor.ts";

type Point=[number,number];
function room(points:Point[],rotation=0) {
  const width=1440,height=720,data=new Uint8ClampedArray(width*height*4);
  for(let x=0;x<width;x++){
    const theta=x/width*2*Math.PI-rotation;
    const u=Math.cos(theta),v=Math.sin(theta);
    let distance=Infinity;
    points.forEach(([a,b],i)=>{
      const [c,d]=points[(i+1)%points.length];
      const det=u*(d-b)-v*(c-a);
      const t=(a*d-b*c)/det,s=(a*v-b*u)/det;
      if(t>0&&s>=0&&s<=1)distance=Math.min(distance,t);
    });
    const floor=height*(.5+Math.atan2(1.5,distance)/Math.PI);
    for(let y=0;y<height;y++){
      const k=4*(y*width+x);
      data.fill((y<floor?182:78)+(x+y)%5,k,k+3);
      data[k+3]=255;
    }
  }
  return {width,height,data};
}

function verify(points:Point[],rotation:number) {
  const actual=panoFloor(room(points,rotation),1.5);
  assert.equal(actual.length,points.length,JSON.stringify(actual));
  assert.ok(actual.every(([x],i)=>!i||x>actual[i-1][0]));
  const positions=actual.map(([x,y])=>{
    const theta=x/100*2*Math.PI-rotation;
    const distance=1.5/Math.tan((y-50)*Math.PI/100);
    return [Math.cos(theta)*distance,Math.sin(theta)*distance];
  });
  for(const [a,b] of points)assert.ok(positions.some(([x,y])=>Math.hypot(a-x,b-y)<.17),JSON.stringify(positions));
}

test("360° 영상의 양쪽 경계를 하나로 연결하고 촬영 방향과 관계없이 벽 교차점을 찾는다",()=>{
  const polygon:Point[]=[[-2,-1.5],[2,-1.5],[2,1.5],[-2,1.5]];
  verify(polygon,0);
  verify(polygon,Math.atan2(1.5,2));
});
test("카메라에서 보이는 오목한 모퉁이를 직사각형으로 덮지 않는다",()=>{
  verify([[-3,-2],[3,-2],[3,.8],[.8,.8],[.8,3],[-3,3]],.22);
});
test("벽 경계가 없거나 구면 사진 규격이 아닌 경우에는 추정을 보류한다",()=>{
  const frame=room([]);
  frame.data.fill(55);
  assert.deepEqual(panoFloor(frame,1.5),[]);
  assert.deepEqual(panoFloor({...frame,width:600},1.5),[]);
  assert.deepEqual(panoFloor(frame,NaN),[]);
});
