import assert from "node:assert/strict";
import test from "node:test";
import { eventPreview } from "./eventPreview.ts";
import type { CollisionDoc } from "../../../../components/walkthrough/collision.ts";
import type { Furniture } from "./studioLayout.ts";

const floor: CollisionDoc={polygons:[{outer:[[0,0],[24,0],[24,21],[0,21]]}]};
const chairs: Furniture[]=[0,1,2].map(i=>({
  id:"prop_chair_"+(i+10), name:"의자", x:10+i, y:8, width:.4, depth:.4, angle:90,
}));

function preview(guests:number,items=chairs,room=floor) {
  const run=eventPreview(room,items,{guests,seats:guests,interval:2});
  if ("error" in run) assert.fail(run.error);
  return {...run,atMarker:(label:string)=>run.at(run.markers.find(m=>m.label===label)!.time)};
}

test("입장과 접수를 마친 사람이 실제 좌석으로 이동하고 휴식 후 같은 자리에서 퇴장한다",()=>{
  const run=preview(4);
  assert.equal(run.at(0).length,1);
  const first=run.at(0)[0];
  assert.equal(first.state,"walking");
  const checkIn=(Math.abs(first.x-run.desk.x)+Math.abs(first.y-run.desk.y))/first.speed;
  assert.equal(run.at(checkIn+.1)[0].state,"in_service");
  const row=run.atMarker("착석");
  assert.equal(row.length,4);
  assert.equal(row[3].state,"standing");
  for (const [i,chair] of chairs.entries()) {
    assert.equal(row[i].state,"seated");
    assert.equal(row[i].x,chair.x);
    assert.equal(row[i].y,chair.y);
    assert.equal(row[i].yaw,Math.PI);
    assert.equal(row[i].seatHeight,i===0 ? .47 : .775);
  }
  assert.ok(run.atMarker("이동").some(p=>p.state==="circulating"));
  assert.ok(run.atMarker("복귀").some(p=>p.state==="to_seat"));
  const beforeExit=run.at(run.markers.at(-1)!.time-4);
  assert.deepEqual(beforeExit.map(p=>[p.visitor,p.x,p.y,p.state]),row.map(p=>[p.visitor,p.x,p.y,p.state]));
  assert.ok(run.atMarker("퇴장").some(p=>p.state==="exiting"));
  assert.equal(run.at(run.duration).length,0);
  assert.ok(run.trips.every(t=>t.end<=run.duration));
  assert.deepEqual(run.atMarker("착석"),row);
});

test("복제된 낮은 스툴과 카탈로그 의자의 좌판 높이 및 방향을 구분한다",()=>{
  const row=preview(2,[
    {...chairs[0],id:"new_1",sourceId:"prop_chair_58"},
    {...chairs[1],id:"new_2",catalogId:"hotel_upholstered_chair"},
  ]).atMarker("착석");
  assert.deepEqual(row.map(p=>[p.seatHeight,p.yaw]),[[.525,Math.PI],[.494,Math.PI/2]]);
});

test("착석 대화, 서서 모인 그룹, 개인 산책과 조용히 앉은 사람이 공존한다",()=>{
  const rows=Array.from({length:24},(_,i)=>({...chairs[0],id:"chair_"+i,x:7+i%6,y:7+Math.floor(i/6)*2}));
  const run=preview(32,rows);
  const settled=run.atMarker("착석");
  const quiet=new Set(settled.filter(p=>p.state==="seated").map(p=>p.visitor));
  const departures=new Map<number,number>(), paused=new Set<number>(), walks=new Set<number>();
  let overlap=false;
  for(let time=run.markers[1].time;time<run.markers.at(-1)!.time-2;time+=.5) {
    const crowd=run.at(time);
    let seated=false,standing=false,walking=false;
    for(const p of crowd) {
      if(p.chat || p.state!=="seated")quiet.delete(p.visitor);
      if(p.state==="circulating" && !departures.has(p.visitor)) departures.set(p.visitor,time);
      if(p.solo){
        assert.equal(p.chat,undefined);
        if(p.speed>0){walks.add(p.visitor);walking=true;}
        else paused.add(p.visitor);
      }
      if(!p.chat)continue;
      const {members,start_s,end_s}=p.chat;
      assert.ok(members.includes(p.visitor));
      assert.ok(members.length>=2 && members.length<=5);
      assert.ok(start_s<=time && time<end_s);
      for(const i of members)assert.equal(crowd[i].chat,p.chat);
      if(p.chat.seated){
        seated=true;
        assert.equal(p.state,"seated");
        const seat=settled[p.visitor];
        assert.deepEqual([p.x,p.y,p.yaw,p.seatHeight,p.start_s,p.end_s],[seat.x,seat.y,seat.yaw,seat.seatHeight,seat.start_s,seat.end_s]);
        assert.ok(p.start_s<start_s && end_s<p.end_s);
      }else{
        assert.equal(p.state,"talking");
        if(members.length>=3)standing=true;
        const x=members.reduce((sum,i)=>sum+crowd[i].x,0)/members.length;
        const y=members.reduce((sum,i)=>sum+crowd[i].y,0)/members.length;
        assert.equal(p.yaw,Math.atan2(x-p.x,p.y-y));
      }
    }
    if(seated && standing && walking)overlap=true;
  }
  assert.ok(overlap);
  assert.ok(quiet.size>0);
  assert.equal(walks.size,run.solo);
  assert.deepEqual(walks,paused);
  assert.ok(Math.max(...departures.values())-Math.min(...departures.values())>10);
  for(const label of ["착석 대화","그룹 대화"]) {
    const {time,view}=run.markers.find(m=>m.label===label)!;
    assert.ok(view && time>=view.start && time<view.end);
    const group=run.at(time).filter(p=>p.chat?.start_s===view.start);
    assert.ok(group.length>=(label==="착석 대화"?2:3));
    assert.deepEqual(preview(32,rows).at(time),run.atMarker(label));
  }
  const walk=run.markers.find(m=>m.label==="혼자 걷기")!.view!;
  assert.ok(run.atMarker("혼자 걷기").some(p=>p.solo && p.speed>0 && p.x===walk.x && p.y===walk.y));
});

test("한 명은 혼자 산책하고, 가까운 두 사람도 칸막이 너머로 대화하지 않는다",()=>{
  const solo=preview(1,[]);
  assert.equal(solo.conversations,0);
  assert.ok(solo.atMarker("혼자 걷기")[0].solo);
  const pair=chairs.slice(0,2);
  assert.equal(preview(2,pair).seatedChats,1);
  const divided: CollisionDoc={polygons:[{...floor.polygons[0],holes:[[[10.45,2],[10.55,2],[10.55,14],[10.45,14]]]}]};
  const run=preview(2,pair,divided);
  assert.equal(run.seats,2);
  assert.equal(run.seatedChats,0);
  assert.equal(preview(2,[{...pair[0],angle:180},{...pair[1],angle:0}]).seatedChats,0);
});

test("얇은 칸막이 반대편 의자를 건너뛰고, 자리 부족이나 진입 불가 시 미리보기를 차단한다",()=>{
  const split: CollisionDoc={polygons:[{outer:[[10.1,0],[24,0],[24,21],[10.1,21]]},
    {outer:[[0,0],[10.05,0],[10.05,21],[0,21]]}]};
  const run=preview(3,chairs,split);
  assert.equal(run.seats,2);
  for(let t=0;t<run.duration;t+=.25) {
    for(const p of run.at(t)) assert.ok(p.x>=10.1);
  }
  const blocked={id:"wall",name:"막힘",x:18.5,y:2,width:3,depth:3,angle:0};
  const c={guests:3,seats:0,interval:1};
  assert.match(eventPreview(floor,[blocked],c).error??"",/입구/);
  assert.match(eventPreview({polygons:[{outer:[[17.5,1],[19.5,1],[19.5,3],[17.5,3]]}]},[],c).error??"",/인원/);
  assert.equal(preview(3).atMarker("착석").length,3);
});

test("최대 인원에서도 입석을 중복 배정하지 않고 마지막 사람까지 퇴장한다",()=>{
  const run=preview(200,[]);
  const row=run.atMarker("입석");
  assert.equal(row.length,200);
  assert.equal(new Set(row.map(p=>[p.x,p.y].join(","))).size,200);
  const group=run.atMarker("그룹 대화").filter(p=>p.state==="talking");
  assert.ok(group.some(p=>p.chat && p.chat.members.length>2));
  assert.ok(new Set(group.map(p=>p.chat?.start_s)).size>1);
  assert.ok(run.solo>1);
  assert.equal(run.at(run.duration).length,0);
});
