import * as THREE from "three";
import type { Point } from "@/lib/api";
import { plantGeometry } from "../three/plantGeometry";
import { batch, buildLevel, type LevelCuts } from "./project";
import type { Connection, Level } from "./connected-types";
import type { WalkPoint } from "./walk-map";
import { connector, finishes, frame, guard, type Parts, type Finishes } from "./connector-mesh";

/** Only decorate the explicitly added terrace, preserving uploaded outdoor surfaces. */
export function terrace(boundary:Point[], level:Level, parts:Parts, paint:Finishes) {
  const [a,b,c,d]=boundary;
  const at=(p:Point):Point=>[p[0]+level.offset[0],p[1]+level.offset[1]];
  const {length:width,place}=frame(at(a),at(b));
  const depth=Math.hypot(c[0]-b[0],c[1]-b[1]);
  const kind=level.yard?.kind;
  if(kind==="parking"){
    // Painted bays do not affect the editable objects or the walk mesh.
    const count=Math.max(1,Math.floor(width/2.55)), gap=(width-.3)/count;
    const length=Math.min(depth-.55,5);
    for(let i=0;i<=count;i++)parts.add(paint.white,
      place(new THREE.BoxGeometry(.075,.005,length),.15+i*gap,.004,depth-.18-length/2));
    parts.add(paint.white,place(new THREE.BoxGeometry(width-.24,.005,.065),width/2,.004,depth-.18));
    return;
  }
  const decking=kind==="terrace";
  const cols=Math.ceil(width/(decking?3.6:1.1)),rows=Math.ceil(depth/(decking?.17:.75));
  for(let i=1;i<cols;i++)parts.add(paint.joints,
    place(new THREE.BoxGeometry(.009,.002,depth),width*i/cols,.001,depth/2));
  for(let i=1;i<rows;i++)parts.add(paint.joints,
    place(new THREE.BoxGeometry(width,.002,.009),width/2,.001,depth*i/rows));
  if(level.elevation>0 || decking || kind==="roof"){
    guard(parts,paint,at(b),at(c));
    guard(parts,paint,at(c),at(d));
    guard(parts,paint,at(d),at(a));
  }
  // A courtyard may end against another wing. Leave its far edge bare if
  // the planting strip could extend into a room behind it.
  const ux=(b[0]-a[0])/width, uy=(b[1]-a[1])/width;
  for(const other of level.floor.spaces){
    if(other.boundary===boundary)continue;
    const along=other.boundary.map(([x,y])=>(x-d[0])*ux+(y-d[1])*uy);
    const away=other.boundary.map(([x,y])=>(y-d[1])*ux-(x-d[0])*uy);
    if(Math.max(...along)>0 && Math.min(...along)<width &&
      Math.max(...away)>0 && Math.min(...away)<.55)return;
  }
  parts.add(paint.plaster,place(new THREE.BoxGeometry(width,.16,.52),width/2,-.08,depth+.26));
  for(const x of [.14,width-.14]){
    parts.add(paint.bronze,place(new THREE.BoxGeometry(.1,.56,.1),x,.28,depth+.19));
    parts.add(paint.glow,place(new THREE.BoxGeometry(.085,.1,.085),x,.61,depth+.19));
    parts.add(paint.bronze,place(new THREE.BoxGeometry(.12,.03,.12),x,.675,depth+.19));
  }
  const pots=Math.min(10,Math.max(0,Math.floor((width-.4)/.7)));
  for(let i=0;i<pots;i++){
    const x=.2+(i+.5)*(width-.4)/pots;
    const {pot,foliage}=plantGeometry(.53,.48,.65+.27*(i%3));
    parts.add(paint.plaster,place(pot,x,0,depth+.27));
    parts.add(paint.leaves,place(foliage.rotateY(i*2.4),x,0,depth+.27));
  }
}

export function buildConnectedScene({levels,flights}:Connection,cutaway=false,forArchive=false) {
  const group=new THREE.Group(),paint=finishes();
  const stories=levels.map(({name,elevation})=>{
    const story=new THREE.Group(),details=new THREE.Group();
    story.name=name;
    story.position.y=elevation;
    story.add(details);
    group.add(story);
    return {story,details,parts:batch(details)};
  });
  const cuts=levels.map(({yard},index):LevelCuts=>({slab:[],ceiling:[],cutaway,yard,
    capturedFurniture:forArchive,includePlan:forArchive && index===0}));
  const lifts:((p:WalkPoint)=>void)[]=[];
  for(const flight of flights){
    const {from,to}=flight;
    const base=levels[from].elevation, rise=levels[to].elevation-base;
    const {ring,move}=connector(flight,base,rise,stories[from].parts,stories[to].parts,stories[from].details,paint);
    if(move)lifts.push(move);
    const local=(index:number):Point[]=>ring.map(([x,y])=>[x-levels[index].offset[0],y-levels[index].offset[1]]);
    cuts[from].ceiling.push(local(from));
    cuts[from].rise=rise;
    cuts[to].slab.push(local(to));
  }
  const models=levels.map((level,i)=>{
    const {floor,doc,offset}=level;
    const model=buildLevel(floor,doc,cuts[i]);
    const {story,parts}=stories[i];
    const shell=new THREE.Group();
    shell.position.set(offset[0],0,-offset[1]);
    shell.add(...model.layers);
    story.add(shell);
    const yard=floor.spaces.find(s=>s.id==="walk-yard" && s.kind==="outdoor");
    if(yard && yard.boundary.length===4)terrace(yard.boundary,level,parts,paint);
    parts.finish();
    return model;
  });
  return {group,plan:models[0].plan,stories:stories.map(({story},i)=>({story,walls:models[i].layers[1],layers:models[i].layers})),
    update(point:WalkPoint){for(const move of lifts)move(point);},
    dispose(){
      for(const model of models)model.dispose();
      for(const {details} of stories)details.traverse(mesh=>{
        if(mesh instanceof THREE.Mesh)mesh.geometry.dispose();
      });
      for(const material of Object.values(paint))material.dispose();
    },
  };
}
