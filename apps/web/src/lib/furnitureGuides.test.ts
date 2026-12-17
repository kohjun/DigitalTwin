import test from "node:test";
import assert from "node:assert/strict";
import { alignFurniture, rectShape } from "./furnitureGuides.ts";

const chair=rectShape("chair",[1,1],.4,.5,0);
const table=rectShape("table",[3,2.06],1.8,1,0);

test("only the aligned axis overrides grid displacement; a centre line joins both centres",()=>{
  const {delta,guides}=alignFurniture([chair],[table],[.41,1.02],[.4,1],.06);
  assert.deepEqual(delta,[.4,1.06]);
  assert.equal(guides.length,1);
  const {start,...guide}=guides[0];
  assert.ok(Math.abs(start-1.2)<1e-9);
  assert.deepEqual(guide,{axis:1,value:2.06,end:3.9,kind:"center",targetId:"table"});
});
test("rotated edge alignment uses the outer extent, including a circle target",()=>{
  const rotated=rectShape("bench",[0,0],2,1,90);
  const aligned=alignFurniture([rotated],[{id:"circle",points:[[3,1.33]],radius:.5}],[0,.8],[0,.8],.06);
  assert.equal(aligned.guides[0]?.kind,"edge");
  assert.deepEqual(aligned.delta,[0,.83]);
});
test("a group's own members are excluded, and the group moves rigidly",()=>{
  const second={...chair,id:"other",points:rectShape("other",[1,3],.4,.5,0).points};
  const aligned=alignFurniture([chair,second],[chair,second,table],[.41,.08],[.4,.1],.04);
  assert.deepEqual(aligned.delta,[.4,.06]);
  assert.equal(aligned.guides[0].targetId,"table");
});
test("straight drags do not drift and opposing edges do not close a narrow gap",()=>{
  assert.deepEqual(alignFurniture([chair],[rectShape("t",[1.03,3],.4,.5,0)],[0,.42],[0,.4],.1).delta,[0,.4]);
  assert.deepEqual(alignFurniture([chair],[rectShape("t",[2.44,1],.4,.5,0)],[1,0],[1,0],.1).delta,[1,0]);
});
test("distant rows, zoom tolerance and disabled magnets leave the grid intact",()=>{
  for(const [y,tolerance] of [[12,.1],[2,.02],[2,0]]) {
    assert.equal(alignFurniture([chair],[rectShape("target",[2.04,y],.4,.5,0)],[1,0],[1,0],tolerance).guides.length,0);
  }
});
test("two perpendicular guides end at the final group bounds",()=>{
  const {delta,guides}=alignFurniture([chair],[rectShape("x",[2.03,5],.4,.5,0),table],[1,1],[1,1],.07);
  assert.deepEqual(delta,[1.03,1.06]);
  assert.equal(guides.length,2);
  assert.equal(guides[0].start,1.81);
});
