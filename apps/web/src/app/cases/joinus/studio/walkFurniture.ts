import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries, mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";

type Geometry=THREE.BufferGeometry;
const v=(x:number,y:number,z:number)=>new THREE.Vector3(x,y,z);

function combine(parts:Geometry[]){
  const result=mergeGeometries(parts);
  parts.forEach(part=>part.dispose());
  return result;
}

// Preserve the original metre-based UV projection across a rounded edge.
function box(min:THREE.Vector3,max:THREE.Vector3,radius:number,segments=2){
  const size=max.clone().sub(min);
  const center=min.clone().lerp(max,.5);
  const g=new RoundedBoxGeometry(size.x,size.y,size.z,segments,radius);
  g.translate(center.x,center.y,center.z);
  const {position:p,normal:n,uv}=g.attributes;
  for(let i=0;i<p.count;i++){
    const top=Math.abs(n.getY(i))>.6;
    uv.setXY(i,Math.abs(n.getX(i))>.6?p.getZ(i):p.getX(i),top?1+p.getZ(i):1-p.getY(i));
  }
  const result=mergeVertices(g,.00001);
  g.dispose();
  return result;
}

function lathe(profile:number[][],arc=false){
  return new THREE.LatheGeometry(profile.map(([r,y])=>new THREE.Vector2(r,y)),arc?36:40,
    arc?-Math.PI:0,arc?Math.PI:Math.PI*2);
}

function bentwood(source:Geometry){
  const legs=source.clone(), index=legs.index!,p=legs.attributes.position;
  const keep:number[]=[];
  // Only retain the original legs and foot ring. Seat caps and the disconnected
  // upper rods are replaced in chair-local coordinates before material merging.
  for(let i=0;i<index.count;i+=3){
    const face=[index.getX(i),index.getX(i+1),index.getX(i+2)];
    if(face.every(j=>p.getY(j)<.445 && Math.abs(p.getY(j)-.435)>.0001))keep.push(...face);
  }
  legs.setIndex(keep);
  const seat=lathe([[0,.435],[.189,.435],[.197,.437],[.2,.443],[.2,.457],
    [.197,.462],[.19,.465],[.158,.464],[.11,.462],[.055,.461],[0,.461]]);
  // Both rails enter the seat. Match the control points of render_joinus.bentwood_backs.
  function rail(r:number,w:number,h:number,anchor:THREE.Vector3){
    const lower=[anchor,v(-.17,.659,w),v(-.195,h-.062,.77*w)];
    const points=[...lower,v(-.2,h,0),...lower.reverse().map(a=>v(a.x,a.y,-a.z))];
    return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points),32,r,10);
  }
  return combine([legs,seat,rail(.014,.187,.91,v(-.12,.445,.126)),rail(.009,.118,.79,v(-.16,.45,.079))]);
}

function clubChair(){
  const cushion=box(v(-.26,.37,-.26),v(.26,.47,.26),.039,3);
  const back=lathe([[.236,.47],[.244,.459],[.266,.459],[.281,.467],[.285,.48],
    [.285,.829],[.282,.84],[.273,.848],[.26,.85],[.247,.848],[.238,.84],
    [.235,.829],[.235,.49],[.236,.47]],true);
  const parts:Geometry[]=[cushion,back];
  for(const side of [-1,1]){
    parts.push(box(v(-.02,.46,side*.26-.025),v(.07,.85,side*.26+.025),.02));
  }
  // A narrow welt catches the chandelier without adding another material.
  parts.push(new THREE.TorusGeometry(.28,.0026,6,40,Math.PI)
    .rotateX(Math.PI/2).rotateY(-Math.PI/2).translate(0,.841,0));
  return combine(parts);
}

function billiardFrame(source:Geometry){
  const positions=source.attributes.position;
  const parts:Geometry[]=[];
  for(let start=0;start<positions.count;start+=24){
    const bounds=new THREE.Box3();
    for(let j=start;j<start+24;j++)bounds.expandByPoint(v(positions.getX(j),positions.getY(j),positions.getZ(j)));
    const {min,max}=bounds;
    // Butt the short rails against the long ones rather than overlapping their caps.
    if(min.y>.77 && max.x-min.x<.2){min.z+=.12;max.z-=.12;}
    parts.push(box(min,max,min.y>.77?.006:.003));
  }
  return combine(parts);
}

// Only the native Joinus meshes with the known topology are replaced. Catalog
// items, saved footprints and the editor's shared loader cache remain untouched.
export function detailFurniture(pivot:THREE.Object3D,id:string,cache:Map<string,Geometry>){
  pivot.traverse(node=>{
    if(!(node instanceof THREE.Mesh) || !node.geometry.index)return;
    const source:Geometry=node.geometry;
    const count=source.attributes.position.count, name=node.material.name;
    let key=name, build:(()=>Geometry)|undefined;
    if(id.startsWith("prop_chair_")){
      if(name==="prop_bentwood" && count===808)build=()=>bentwood(source);
      if(name==="prop_leather_black" && count===188)build=clubChair;
      if(name==="prop_oak" && count===88)build=()=>lathe([[0,.725],[.162,.725],[.168,.728],
        [.17,.734],[.17,.766],[.167,.772],[.161,.775],[0,.775]]);
    }else if(/^prop_table_[1-4]$/.test(id) && name==="prop_oak" && count===24){
      key=id;
      const {min,max}=new THREE.Box3().setFromBufferAttribute(source.getAttribute("position") as THREE.BufferAttribute);
      build=()=>box(min,max,.005,3);
    }else if(id==="prop_billiard_table_1" && name==="prop_walnut" && count===264){
      build=()=>billiardFrame(source);
    }
    if(!build)return;
    if(!cache.has(key))cache.set(key,build());
    node.geometry=cache.get(key)!;
  });
}
