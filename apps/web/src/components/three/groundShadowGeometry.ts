import * as THREE from "three";
import type { Floor, LayoutDoc, LayoutObject, Point } from "../../lib/api.ts";
import { modelBounds } from "../../lib/plan-geometry.ts";
import { surveyedSurface } from "../../lib/survey-terrain.ts";
import { insideRing, surfacePlane } from "../walkthrough/collision.ts";

// One small atlas shared by every level. Inset UVs leave the borders fully
// transparent and stop adjacent blots from bleeding into each other.
const side = 64;
const ellipse = 0, wash = 1, contact = 2, plinth = 3;
const strength = [.18, .19, .42, .29];
export function shadowAtlas() {
  const pixels = new Uint8Array(side*side*strength.length*4);
  for (const [row, opacity] of strength.entries()) {
    const n = row===plinth ? 6 : row===wash ? 3 : 2;
    for (let j=0; j<side; j++) for (let i=0; i<side; i++) {
      const x = Math.abs(2*i/(side-1)-1), y = Math.abs(2*j/(side-1)-1);
      const d = (x**n + y**n)**(1/n);
      const t = Math.min(1,Math.max(0,row===plinth ? (1-d)*2 : 1-d));
      const alpha = Math.round(255*opacity*t*t*(3-2*t));
      pixels.set([255,255,255,alpha],((row*side+j)*side+i)*4);
    }
  }
  const map = new THREE.DataTexture(pixels,side,side*strength.length,THREE.RGBAFormat);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

type Facet = {boundary:number[][]; a:number; b:number; c:number};
function facets(ring:Point[], holes:Point[][], plane={a:0,b:0,c:0}):Facet[] {
  const vectors = (points:Point[])=>points.map(([x,y])=>new THREE.Vector2(x,y));
  const shape = new THREE.Shape(vectors(ring));
  for (const hole of holes) {
    if (hole.every(([x,y])=>insideRing(ring,{x,y},true))) shape.holes.push(new THREE.Path(vectors(hole)));
  }
  const geo = new THREE.ShapeGeometry(shape);
  const positions = geo.attributes.position, indices = geo.index!;
  const triangles:Facet[] = [];
  for (let i=0;i<indices.count;i+=3) {
    const boundary = [0,1,2].map(j=>{
      const id=indices.getX(i+j);
      return [positions.getX(id),positions.getY(id)];
    });
    triangles.push({...plane,boundary});
  }
  geo.dispose();
  return triangles;
}

// Clip a receiver triangle in local blot coordinates, preserving interpolation
// across room seams, non-convex boundaries and cut-outs for inter-storey flights.
function clip(points:Point[], axis:0|1, sign:number) {
  const out:Point[]=[];
  let a = points[points.length-1];
  for (const b of points) {
    const da=1-sign*a[axis], db=1-sign*b[axis];
    if ((da<0)!==(db<0)) {
      const f=da/(da-db);
      out.push([a[0]+f*(b[0]-a[0]),a[1]+f*(b[1]-a[1])]);
    }
    if (db>=0) out.push(b);
    a=b;
  }
  return out;
}

export function groundShadowGeometry(floor:Floor, doc:Pick<LayoutDoc,"objects">, shafts:Point[][]=[]) {
  const surfaces=new Map<object,Facet[]>();
  const positions:number[]=[], uv:number[]=[], indices:number[]=[];
  function under(fp:LayoutObject["footprint"], preset:string, support?:string|null) {
    if (fp.shape==="polygon") return;
    const {center:[x,y],size:[w,d],rotation_deg}=modelBounds(fp);
    if (!(w>0 && d>0)) return;
    const zone = support ? floor.floor_zones?.find(z=>z.id===support) : undefined;
    const area = zone ?? floor.spaces.find(s=>insideRing(s.boundary,{x,y},true));
    if (!area || (support && !zone)) return;
    const receiver=surfaces.get(area) ?? (zone?.survey ?
      surveyedSurface(zone.survey).facets : facets(area.boundary,shafts,zone ? surfacePlane(zone) : undefined));
    surfaces.set(area,receiver);
    const angle=(rotation_deg??0)*Math.PI/180, cos=Math.cos(angle), sin=Math.sin(angle);
    function blot(row:number, width:number, depth:number, ox=0, oy=0) {
      const cx=x+ox*cos-oy*sin, cy=y+ox*sin+oy*cos;
      const hw=width/2, hd=depth/2;
      const ex=Math.abs(hw*cos)+Math.abs(hd*sin), ey=Math.abs(hw*sin)+Math.abs(hd*cos);
      for (const {boundary,a,b,c} of receiver) {
        if (boundary.every(p=>p[0]<cx-ex) || boundary.every(p=>p[0]>cx+ex) ||
            boundary.every(p=>p[1]<cy-ey) || boundary.every(p=>p[1]>cy+ey)) continue;
        let polygon=boundary.map(([px,py]):Point=>[
          ((px-cx)*cos+(py-cy)*sin)/hw, (-(px-cx)*sin+(py-cy)*cos)/hd,
        ]);
        polygon=clip(clip(clip(clip(polygon,0,1),0,-1),1,1),1,-1);
        if (polygon.length<3) continue;
        const base=positions.length/3;
        for (const [u,v] of polygon) {
          const px=cx+u*hw*cos-v*hd*sin, py=cy+u*hw*sin+v*hd*cos;
          positions.push(px, a*px+b*py+c+.005, -py);
          uv.push((.5+(u+1)*(side-1)/2)/side, (row+(.5+(v+1)*(side-1)/2)/side)/strength.length);
        }
        for(let i=1;i<polygon.length-1;i++) indices.push(base,base+i,base+i+1);
      }
    }

    // Broader occlusion from the raised seat or tabletop, then darker
    // footprints directly under the feet, trestles or centre pedestal.
    if (preset==="chair_wood" || preset==="banquet_chair") {
      blot(ellipse,w+.34,d+.34);
      for (const i of [-1,1]) for(const j of [-1,1]) blot(contact,.17,.17,i*.43*w,j*.39*d);
    } else if (preset==="table_party" || preset==="table") {
      blot(wash,w+.52,d+.52);
      for (const i of [-1,1]) blot(plinth,.08*w+.2,.75*d+.16,i*.30*w);
    } else if (preset==="table_round" || preset==="table_high_round" || preset==="banquet_round") {
      const size=Math.min(w,d);
      blot(ellipse,size+.55,size+.55);
      blot(contact,.61*size+.42,.61*size+.42);
    } else if (fp.shape==="circle" || preset.startsWith("plant_")) {
      blot(contact,w+.32,d+.32);
    } else {
      blot(plinth,w+.34,d+.34);
    }
  }
  for (const obj of doc.objects??[]) {
    if ((obj.mount_offset_m??0)>.01 || obj.height_m<.05 || obj.model_preset==="woven_rug") continue;
    under(obj.footprint,obj.model_asset_id ? "asset" : obj.model_preset??obj.type,obj.support_zone_id);
  }
  for (const obj of [...floor.columns??[],...floor.fixed_objects??[]]) under(obj.footprint,"fixed");
  if (!indices.length) return null;
  const geo=new THREE.BufferGeometry();
  geo.setAttribute("position",new THREE.Float32BufferAttribute(positions,3));
  geo.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}
