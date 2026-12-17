import assert from "node:assert/strict";
import test from "node:test";
import { PerspectiveCamera, Vector3 } from "three";
import { buildup, chapters, direct, DURATION, house } from "./direction.ts";

test("40초 동안 평면, 입체, 실내, 회전, 전체 순서로 진행한다",()=>{
  assert.equal(DURATION,40);
  assert.deepEqual(chapters.map(c=>c.start*DURATION),[0,6,14,26,34]);
  assert.deepEqual(buildup(.15).scale,[0,0,0,0,0,0]);
  assert.equal(buildup(.15).ink,1);
  assert.deepEqual(buildup(.35).scale,[1,1,1,1,1,1]);
  assert.equal(buildup(.35).ink,0);
  assert.equal(buildup(.5).cut,1);
  assert.equal(buildup(.65).cut,0);
  for(let i=0;i<=400;i++){
    const a=buildup(i/400).scale;
    assert.ok(a.every((n,k)=>!k || n<=a[k-1]));
  }
});

test("카메라가 역방향 탐색에도 같은 위치를 사용하며 구간 경계에서 점프하지 않는다",()=>{
  const track=direct(house,1.8);
  const snap=track(.441);
  for(let i=400;i>=0;i--){
    const pose=track(i/400);
    assert.ok(pose.eye.distanceTo(pose.focus)>.1);
    assert.ok(pose.eye.y>0);
  }
  assert.deepEqual(track(.441),snap);
  for(const p of [.15,.35,.427,.602,.65,.85,1]) {
    const a=track(p-.000001),b=track(p);
    assert.ok(a.eye.distanceTo(b.eye)<.01);
    assert.ok(a.focus.distanceTo(b.focus)<.01);
    assert.ok(Math.abs(a.fov-b.fov)<.01);
  }
});

test("실내 입구와 출구가 다르고 외부 궤도는 한 바퀴로 닫힌다",()=>{
  const track=direct(house,1.6);
  assert.ok(track(.427).eye.x < 0 && track(.602).eye.x > 0);
  const start=track(.65);
  assert.ok(start.eye.distanceTo(track(.85).eye)<1e-6);
  const vectors=Array.from({length:201},(_,i)=>track(.65+i*.001).eye.setY(0));
  let total=0;
  for(let i=1;i<vectors.length;i++)total+=vectors[i].angleTo(vectors[i-1]);
  assert.ok(Math.abs(total-2*Math.PI)<1e-5);
});

test("가로·세로 화면에서 평면과 정원 부지 모서리가 프레임 안에 들어온다",()=>{
  for(const aspect of [.6,1.35,16/9,2.25]){
    const track=direct(house,aspect);
    for(const t of [0,.15,.35,...Array.from({length:41},(_,i)=>.65+i*.005),1]) {
      const {eye,focus,fov}=track(t);
      const camera=new PerspectiveCamera(fov,aspect,.035,1600);
      camera.position.copy(eye);camera.lookAt(focus);camera.updateMatrixWorld();
      for(const x of [-1,1])for(const z of [-1,1]){
        const point=(t<=.15?new Vector3(7.7*x,0,5.3*z):new Vector3(10*x,-.55,8.5*z)).project(camera);
        assert.ok(Math.abs(point.x)<=1 && Math.abs(point.y)<=1,`ratio ${aspect}, t=${t}, ${point.toArray()}`);
      }
    }
  }
});
