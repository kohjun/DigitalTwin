import * as THREE from "three";
import type { Floor, LayoutDoc, LayoutObject, Point } from "@/lib/api";
import { doorFrame, modelBounds } from "@/lib/plan-geometry";
import { createWatercolorStandardMaterial, createMergedInkEdges } from "@/lib/watercolorMaterial";
import { floorLevelAt, insideRing, surfacePlane } from "../walkthrough/collision";
import { designSurface, buildInteriorParts, mergeParts, presetOf, styleOfItem } from "../three/PropModels";
import { decorShape } from "../three/decorGeometry";
import { interiorSurface, projectedSurface, surfaceMaps } from "../three/interiorSurface";
import { roomFinish, type RoomFinish } from "../three/roomSurface";
import { groupRoomFinishes } from "../three/roomFinishGroups";
import { roomDesigns, itemDesigns } from "../three/roomDesign";
import { buildGroundShadows } from "../three/groundShadows";
import { buildCoveWash } from "../three/DecorLights";
import { lampTint, tourWallDecor } from "../three/decorLighting";
import { bounds, outline, projectPath, spansOf, thickness as defaultThickness } from "./project-path";
import type { Yard } from "./connected-types";

type Geometry = THREE.BufferGeometry;
type Surface = ReturnType<typeof interiorSurface>;
export const material = (color: string, params?: THREE.MeshStandardMaterialParameters) =>
  createWatercolorStandardMaterial({ color, ...params }, { inkRim: .08, washNoise: .055, poolStrength: .14 });
const drawing = (color: string) => new THREE.MeshBasicMaterial({ color, toneMapped:false, side:THREE.DoubleSide });
function finishPaint({surface,color,roughness}:RoomFinish, name="") {
  const paint=createWatercolorStandardMaterial({color,...surfaceMaps(surface)},
    {architectural:true,inkRim:.05,washNoise:.048,poolStrength:.13});
  paint.name=name;
  paint.roughness=roughness;
  paint.userData.projection=surface;
  return paint;
}

// Apply the same room ownership rules as the editor after merging wall sections.
// Only named shell batches are eligible. Window frames, trim and yards stay intact.
function styleShell(floor:Floor,doc:LayoutDoc,slab:THREE.Group,walls:THREE.Group) {
  const designs=roomDesigns(floor,doc);
  const styled=new Set(Object.keys(designs));
  if(!styled.size)return;
  for(const mesh of [...slab.children,...walls.children]){
    if(!(mesh instanceof THREE.Mesh) || !(mesh.material instanceof THREE.MeshStandardMaterial))continue;
    const source=mesh.material;
    if(!["floor","walls","ceiling"].includes(source.name))continue;
    if(source.name==="ceiling"){
      const original=mesh.geometry;
      mesh.geometry=projectedSurface(original,"plaster");
      original.dispose();
    }
    const owners=groupRoomFinishes(mesh.geometry,floor,styled,source.name==="walls");
    const paints=owners.map(id=>{
      if(id===undefined)return source;
      const paint=finishPaint(roomFinish(source.name,doc.appearance,designs[id])!,source.name);
      paint.side=source.side;
      paint.emissive.copy(source.emissive);
      return paint;
    });
    mesh.material=paints.length===1 ? paints[0] : paints;
    if(!paints.includes(source))source.dispose();
  }
}
const vectors = (ring: Point[]) => ring.map(([x,y])=>new THREE.Vector2(x,y));
function shape(ring: Point[], shafts?: Point[][]) {
  const polygon = new THREE.Shape(vectors(ring));
  for (const shaft of shafts ?? []) {
    // A flight fits in a single room. Keep every other room's slab intact.
    if (shaft.every(([x,y]) => insideRing(ring,{x,y}))) polygon.holes.push(new THREE.Path(vectors(shaft)));
  }
  return polygon;
}
const flat = (ring: Point[], y: number) => new THREE.ShapeGeometry(shape(ring)).rotateX(-Math.PI/2).translate(0,y,0);
export const prism = (ring: Point[], h: number, y = 0, shafts?: Point[][]) =>
  new THREE.ExtrudeGeometry(shape(ring,shafts),{depth:h,bevelEnabled:false}).rotateX(-Math.PI/2).translate(0,y,0);

export type LevelCuts = { slab: Point[][]; ceiling: Point[][]; rise?: number; cutaway?: boolean; yard?: Yard|null;
  capturedFurniture?: boolean; includePlan?: boolean };
export const yardFinish=(yard?:Yard|null)=>yard?.kind==="terrace" ? "#ba9164" :
  yard?.kind==="parking" ? "#8a7867" : yard?.kind==="roof" ? "#ede0ca" : "#d9c9af";

// Reuse the same material batch for all wall runs, mullions, trims and plan fills.
export function batch(group: THREE.Group) {
  const parts = new Map<THREE.Material,Geometry[]>();
  return {
    add(mat: THREE.Material, geometry: Geometry) {
      if (!parts.has(mat)) parts.set(mat,[]);
      parts.get(mat)!.push(geometry);
    },
    finish() {
      for (const [mat, pieces] of parts) {
        let geometry = mergeParts(pieces);
        if (mat instanceof THREE.MeshStandardMaterial && mat.map) {
          const textured = projectedSurface(geometry, mat.userData.projection ?? "oak");
          geometry.dispose();
          geometry = textured;
        }
        const mesh = new THREE.Mesh(geometry,mat);
        mesh.castShadow = mesh.receiveShadow = mat instanceof THREE.MeshStandardMaterial && !mat.transparent;
        group.add(mesh);
      }
      parts.clear();
    },
  };
}

function floorFinish(group: THREE.Group, floor: Floor, doc: LayoutDoc, cuts?: LevelCuts) {
  let flooring:THREE.MeshStandardMaterial|undefined, outdoor:THREE.MeshStandardMaterial|undefined;
  // Preserve the surveyed boundary and surface slopes instead of flattening raised areas.
  const floorBatch = batch(group);
  for (const room of floor.spaces) {
    const surface = room.kind !== "outdoor" ? (flooring ??= finishPaint(roomFinish("floor",doc.appearance)!,"floor")) :
      cuts && room.id === "walk-yard" ? finishPaint({surface:cuts.yard?.kind==="terrace"?"planks":"concrete",
        color:yardFinish(cuts.yard),roughness:.84}) : (outdoor ??= finishPaint(roomFinish("terrace",doc.appearance)!));
    floorBatch.add(surface, prism(room.boundary,.16,-.16,cuts?.slab));
  }
  for (const zone of floor.floor_zones ?? []) {
    const levels=outdoor && !flooring ? outdoor : (flooring ??= finishPaint(roomFinish("steps",doc.appearance)!,"floor"));
    if (zone.survey) {
      const { points, faces } = zone.survey;
      const vertices: number[] = [];
      for (const triangle of faces) for (const i of triangle) {
        const [x,y,h] = points[i];
        vertices.push(x, h+.003, -y);
      }
      const mesh = new THREE.BufferGeometry();
      mesh.setAttribute("position",new THREE.Float32BufferAttribute(vertices,3));
      mesh.computeVertexNormals();
      floorBatch.add(levels,mesh);
    } else {
      const mesh = prism(zone.boundary,Math.max(zone.level_m,.003));
      if (zone.slope) {
        const {a,b,c} = surfacePlane(zone);
        const pos = mesh.attributes.position;
        for (let i=0;i<pos.count;i++) {
          if (pos.getY(i)>0) pos.setY(i, a*pos.getX(i) - b*pos.getZ(i) + c + .003);
        }
        mesh.computeVertexNormals();
      }
      floorBatch.add(levels,mesh);
    }
  }
  floorBatch.finish();
}

/** Produce the same placement transforms as the editor, batching identical
 * furniture by size, preset and material instead of cloning each chair. */
function furnish(group: THREE.Group, floor: Floor, doc: LayoutDoc) {
  const designs=itemDesigns(floor,doc);
  const models = new Map<string,{ preset:string; item:LayoutObject; w:number; d:number; transforms:THREE.Matrix4[] }>();
  const extras = batch(group);
  const fills = new Map<string,THREE.MeshStandardMaterial>();
  const lift = (item: LayoutObject) => {
    const slab = floor.floor_zones?.find(z=>z.id===item.support_zone_id);
    if (!slab) return item.mount_offset_m ?? 0;
    const {minX,minY,width,depth} = bounds(outline(item.footprint));
    return (item.mount_offset_m ?? 0) + floorLevelAt([slab],{x:minX+width/2,y:minY+depth/2});
  };
  for (const item of doc.objects ?? []) {
    const fp = item.footprint, at = lift(item);
    if (fp.shape === "polygon" || item.model_asset_id) {
      // A private GLB may not be available outside the editor. Keep its real envelope.
      const color = styleOfItem(item).body;
      if (!fills.has(color)) fills.set(color,material(color));
      extras.add(fills.get(color)!,prism(outline(fp),Math.max(.008,item.height_m),at));
      continue;
    }
    const {center:[x,y],size:[w,d],rotation_deg:angle} = modelBounds(fp);
    const name = presetOf(item);
    const design=designs.get(item.id);
    const custom=item.furniture_design;
    const preset = design || custom ? name : name === "banquet_round" ? "table_round" : name === "banquet_chair" ? "chair_wood" : name;
    const key = [decorShape(preset,item.id),w,d,item.height_m,item.color,item.type,lampTint(item.id),
      design?.style,design?.brightness_pct,design?.temperature_k,custom?.style,custom?.material,custom?.color].join("/");
    if (!models.has(key)) models.set(key,{ preset, item, w, d, transforms:[] });
    models.get(key)!.transforms.push(new THREE.Matrix4().makeRotationY(angle*Math.PI/180).setPosition(x,at,-y));
  }
  extras.finish();
  for (const {preset,item,w,d,transforms} of models.values()) {
    const design=designs.get(item.id);
    const style = styleOfItem({...item,model_preset:preset},design);
    const surface = designSurface(preset,style);
    const parts = buildInteriorParts(preset,w,d,item.height_m,item.id,style.theme,surface);
    function draw(geometry: Geometry | null, color: string, map?: Surface, glow = 0) {
      if (!geometry) return;
      const finish = geometry===parts.accent && style.frame ? style.frame : style;
      const mat = material(color,{
        ...(map && surfaceMaps(map)), roughness:finish.roughness, metalness:finish.metalness,
        side:preset === "linen_curtain" ? THREE.DoubleSide : THREE.FrontSide,
        emissive:glow ? color : "#000000", emissiveIntensity:glow,
      });
      const mesh = new THREE.InstancedMesh(geometry,mat,transforms.length);
      transforms.forEach((matrix,i)=>mesh.setMatrixAt(i,matrix));
      mesh.castShadow = mesh.receiveShadow = glow === 0 && item.height_m > .05;
      group.add(mesh);
    }
    draw(parts.body,style.body,surface);
    draw(parts.accent,style.accent,preset==="woven_rug" ? surface : undefined);
    draw(parts.glow,style.glowColor ?? "#ffe3bb",preset==="woven_rug" ? surface : undefined,style.glowIntensity??1);
  }
}

/** Domain coordinates are metres in the XY plane, Three uses (x, height, -y).
 * Nothing from the demo building is added to the user's floor. */
export function buildProject(floor: Floor, doc: LayoutDoc) {
  const spans = spansOf(floor,doc);
  const path = projectPath(floor,doc,spans);
  return { ...buildLevel(floor,doc,undefined,spans), ...path };
}

/** The assembled walk has no per-floor paper plan or cinematic tracking shot. */
export function buildLevel(floor: Floor, doc: LayoutDoc, cuts?: LevelCuts, spans = spansOf(floor,doc)) {
  const thickness = floor.wall_thickness_m ?? defaultThickness;
  const plan = new THREE.Group(), slab = new THREE.Group(), walls = new THREE.Group(), props = new THREE.Group();
  const layers = [slab,walls,props];
  floorFinish(slab,floor,doc,cuts);
  const paper = cuts && !cuts.includePlan ? null : batch(plan), structure = batch(walls);
  const ink = drawing("#473e35"), seat = drawing("#e3cfb3"), fill = drawing("#f0e8db");
  const plain = drawing("#fffcf7"), green = drawing("#d7dfc8"), glassCut = drawing("#9bb7bb");
  const plaster = finishPaint(roomFinish("walls",doc.appearance)!,"walls");
  // The surveyed ceiling is visible from underneath only. It cannot hide the plan
  // during a top-down pass or throw a roof shadow across the cutaway.
  const soffit = material("#f6ebdc",{side:cuts ? THREE.FrontSide : THREE.BackSide,emissive:"#3b2f23",roughness:.98});
  soffit.name="ceiling";
  const ceilings: THREE.BufferGeometry[]=[];
  const trim = finishPaint({surface:"oak",color:"#b18d69",roughness:.66}), mullion = material("#594838",{metalness:.35,roughness:.4});
  const pane = material("#a0ced3",{transparent:true,opacity:.22,depthWrite:false,side:THREE.DoubleSide});
  const line: number[] = [];
  function stroke(points: Point[], loop=true) {
    if (!paper) return;
    for (let i=0; i<points.length-(loop?0:1); i++) {
      const a=points[i], b=points[(i+1)%points.length];
      line.push(a[0],.048,-a[1],b[0],.048,-b[1]);
    }
  }
  for (const room of floor.spaces) {
    paper?.add(room.kind === "outdoor" ? green : plain,flat(room.boundary,0));
    if (room.kind === "outdoor") stroke(room.boundary);
    else if (cuts?.cutaway) continue;
    else if (cuts) {
      // Cap the exterior at the next slab's underside, even for offset plans.
      // A small overlap hides seams where both surfaces meet at the shaft.
      const depth = cuts.rise ? Math.max(.04,cuts.rise-room.ceiling_m-.15) : .14;
      ceilings.push(prism(room.boundary,depth,room.ceiling_m-.005,cuts.ceiling));
    } else ceilings.push(flat(room.boundary,room.ceiling_m));
  }
  for (const zone of floor.floor_zones ?? []) stroke(zone.boundary);
  for (const {a,b,top,opening,passage} of spans) {
    const dx = b[0]-a[0], dy = b[1]-a[1], width = Math.hypot(dx,dy);
    const yaw = Math.atan2(dy,dx);
    function run(w: number, h: number, depth: number, base: number, offset=0) {
      return new THREE.BoxGeometry(w,h,depth).rotateY(yaw)
        .translate((a[0]+b[0])/2 + dx*offset/width, base+h/2, -(a[1]+b[1])/2 - dy*offset/width);
    }
    if (!opening) {
      structure.add(plaster,run(width+.005,top,thickness,0));
      structure.add(trim,run(width,.083,thickness+.016,0));
      paper?.add(ink,run(width+.01,.004,thickness,.024));
      continue;
    }
    const window = opening.kind === "window";
    const sill = Math.max(0,opening.sill_m ?? 0);
    const head = Math.min(top, sill + opening.height_m);
    if (sill>.001) structure.add(plaster,run(width,sill,thickness,0));
    if (head<top) structure.add(plaster,run(width,top-head,thickness,head));
    if (head <= sill) continue;
    for (const sign of [-1,1]) structure.add(mullion,run(.035,head-sill,thickness+.02,sill,sign*(width-.035)/2));
    structure.add(mullion,run(width,.04,thickness+.02,head-.04));
    if (window) {
      structure.add(pane,run(width,head-sill,.012,sill));
      const panels=Math.max(1,Math.ceil(width/1.55));
      for(let i=1;i<panels;i++)structure.add(mullion,run(.03,head-sill,.05,sill,width*(i/panels-.5)));
      structure.add(trim,run(width,.045,thickness+.055,sill));
      if(sill>.13)structure.add(trim,run(width,.083,thickness+.016,0));
      paper?.add(glassCut,run(width,.004,.085,.024));
      stroke([a,b],false);
    } else if (!passage) {
      structure.add(trim,run(width,head-sill,.04,sill));
      paper?.add(ink,run(width,.004,.04,.024));
    }
  }
  if (paper) for (const door of floor.openings ?? []) {
    const room = floor.spaces.find(s=>s.id===door.space_id);
    if (!room || !door.swing) continue;
    const frame = doorFrame(room.boundary,door);
    if (!frame) continue;
    const {hinge,direction,leaves} = door.swing;
    for (const index of leaves===2 ? [1,-1] : [hinge==="start"?1:-1]) {
      const p = index===1 ? frame.start : frame.end;
      const points: Point[] = [p];
      for (let j=0;j<=16;j++) {
        const angle = Math.PI*j/32;
        const t = Math.sin(angle)*index, n = Math.cos(angle)*(direction==="into_space"?-1:1);
        const w = door.width_m / leaves;
        points.push([p[0]+(frame.dir[0]*t + frame.normal[0]*n)*w, p[1]+(frame.dir[1]*t + frame.normal[1]*n)*w]);
      }
      stroke(points,false);
    }
  }
  const solids: { footprint: LayoutObject["footprint"]; kind?: string; bottom_m?: number; height_m?: number }[] =
    [...floor.columns ?? [], ...floor.fixed_objects ?? [], ...floor.overhead_obstructions ?? []];
  for (const piece of solids) {
    const ring = outline(piece.footprint);
    const base = piece.bottom_m ?? 0;
    const { minX,minY,width,depth } = bounds(ring);
    const center = { x: minX+width/2, y:minY+depth/2 };
    const ceiling = floor.spaces.find(room => insideRing(room.boundary,center,true))?.ceiling_m;
    const h = piece.height_m ?? (ceiling || Math.max(1,...floor.spaces.map(room=>room.ceiling_m)))-base;
    const fixed = piece.kind && piece.kind!=="partition";
    if (h>0) structure.add(fixed ? trim : plaster,prism(ring,h,base));
    if (!base) paper?.add(fixed ? seat : ink,flat(ring,.028));
    stroke(ring);
  }
  if (paper) for (const item of doc.objects ?? []) {
    const ring = outline(item.footprint);
    const preset = presetOf(item);
    const tone = preset.includes("plant") ? green : preset.includes("table") ? seat : fill;
    paper.add(tone,flat(ring,item.height_m<=.05 ? .008 : .016));
    stroke(ring);
    if (ring.length === 4 && (preset.includes("chair") || preset.includes("sofa"))) {
      const p = (i:number, f:number): Point => {
        const a=ring[i], b=ring[3-i];
        return [a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f];
      };
      stroke([p(0,.8),p(1,.8)],false);
      if (preset.includes("sofa")) {
        for (const f of [1/3,2/3]) {
          const [a,b] = [p(0,0),p(1,0)], [c,d] = [p(0,.8),p(1,.8)];
          stroke([[a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f],[c[0]+(d[0]-c[0])*f,c[1]+(d[1]-c[1])*f]],false);
        }
      }
    }
  }
  if (paper) {
    paper.finish();
    const outlines = new THREE.BufferGeometry();
    outlines.setAttribute("position",new THREE.Float32BufferAttribute(line,3));
    plan.add(new THREE.LineSegments(outlines,new THREE.LineBasicMaterial({color:"#534739",toneMapped:false})));
  }
  structure.finish();
  const edges = createMergedInkEdges(walls,{thresholdDeg:30,opacity:.27,color:"#534638"});
  if (edges) walls.add(edges);
  if(ceilings.length) walls.add(new THREE.Mesh(mergeParts(ceilings),soffit));
  else soffit.dispose();
  styleShell(floor,doc,slab,walls);
  const dressed=tourWallDecor(floor,doc,thickness);
  if(!cuts?.capturedFurniture)furnish(props,floor,dressed);
  const wash=buildCoveWash(dressed,undefined,undefined,itemDesigns(floor,dressed));
  if(wash)props.add(wash);
  const shadows=buildGroundShadows(floor,doc,cuts?.slab);
  if(shadows)props.add(shadows);
  function dispose() {
    for (const group of [plan,...layers]) group.traverse(obj => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
        if (obj instanceof THREE.InstancedMesh) obj.dispose();
        obj.geometry.dispose();
        for (const surface of Array.isArray(obj.material) ? obj.material : [obj.material]) surface.dispose();
      }
    });
  }
  return { plan, layers, dispose };
}
