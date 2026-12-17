"use client";
import FurnitureHandles, {ProjectHandles,type Binding,type HandleEdit} from "./FurnitureHandles";

import { Edges, OrbitControls } from "@react-three/drei";
import { Canvas, useLoader, useThree, type ThreeEvent } from "@react-three/fiber";
import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { HDRLoader } from "three/examples/jsm/loaders/HDRLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { WatercolorBakedRoom } from "@/components/VenueCanvas";
import { CatalogGlbProp } from "@/components/three/CatalogGlbProp";
import { loadBundleBySlug, type ResolvedVenueBundle } from "@/components/walkthrough/source";
import { STATIC_LAYER } from "@/components/walkthrough/types";
import { createMergedInkEdges, createWatercolorStandardMaterial, patchWatercolorMaterial, WC_PALETTE } from "@/lib/watercolorMaterial";
import { humanGeometry } from "@/components/three/humanGeometry";
import { humanKinds, humanProfiles } from "@/components/three/humanProfiles";
import { guestKind, heightScale } from "@/components/three/peopleGeometry";
import { EventVisitors } from "@/components/three/ArticulatedAvatars";
import type { SceneView, Visitor } from "./eventPreview";
import { walkColor, textureGain } from "@/lib/walkSurface";
import { configureScans, scanFiles, type WalkScans, type ScanManifest } from "@/lib/walkScans";
import { bindLocalProbes, zones } from "@/lib/walkReflections";
import { makeContactMap, paintContacts, shadowExtent } from "./walkShadows";
import WalkDetails, { vaseX } from "./WalkDetails";
import { detailFurniture } from "./walkFurniture";
import { catalog } from "./catalog";
import { colors, type Look } from "./look";
import type { Furniture as Item, Pose } from "./studioLayout";

type Props = { scans?:WalkScans; contact?:THREE.CanvasTexture; walk?:boolean; items: Item[]; selected: string; onSelect: (id: string) => void; finishes: Look["furniture"] };

// Preserve metal, felt, foliage, soil and controls using the same GLB
// pigment palette as render_furniture.py and render_joinus.py.
const protectedPigments = new Set([
  "79624d","987752","66766e","62716b","ac9370","aa8b65","47564f",
  "846b45","b99e75","47745f","b2ab95","3d423a",
]);
function paintCatalog(model: string, finish: keyof typeof colors) {
  const paint = new THREE.Color(colors[finish]);
  const source = new THREE.Color();
  return (geometry: THREE.BufferGeometry) => {
    const pigment = geometry.getAttribute("color");
    if (!pigment) return;
    for (let i=0; i<pigment.count; i++) {
      source.setRGB(pigment.getX(i), pigment.getY(i), pigment.getZ(i));
      const hex = source.getHexString();
      if (model === "terrace_planter" && hex !== "bb785f" && hex !== "d19273") continue;
      if (model === "dj_console_booth" && hex !== "47575b" && hex !== "657579") continue;
      if (protectedPigments.has(hex)) continue;
      source.lerp(paint, .9);
      pigment.setXYZ(i,source.r,source.g,source.b);
    }
  };
}

// GLTFLoader splits multi-material props into child meshes. Keep the Blender
// node as their shared pivot and store the owner of every triangle for picking.
function furniture(gltf: GLTF, entries: [string,string][], walk:boolean, scans?:WalkScans) {
  const ids = entries.map(([,source])=>source);
  const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const ink = new THREE.LineBasicMaterial({ color: WC_PALETTE.inkLine, transparent: true, opacity: walk ? .08 : .5, depthWrite: false });
  const group = new THREE.Group();
  const bounds: THREE.Box3[] = [];
  const details=new Map<string,THREE.BufferGeometry>();
  function collect(material: THREE.Material, geometry: THREE.BufferGeometry, index: number) {
    const bucket = buckets.get(material) ?? [];
    const owner = new Uint16Array(geometry.getAttribute("position").count).fill(index);
    geometry.setAttribute("owner", new THREE.BufferAttribute(owner, 1));
    if(walk && material.name==="prop_oak"){
      // Keep the vase and lamp contact points in tabletop space during edits.
      const match=/^prop_table_([1-4])$/.exec(ids[index]);
      const center=match?vaseX[Number(match[1])-1]:10;
      const p=geometry.getAttribute("position");
      const top=new THREE.BufferAttribute(new Float32Array(p.count*3),3);
      for(let i=0;i<p.count;i++)top.setXYZ(i,p.getX(i),p.getZ(i),center);
      geometry.setAttribute("walkTop",top);
    }
    bucket.push(geometry);
    buckets.set(material, bucket);
  }
  ids.forEach((id, i) => {
    const original = gltf.scene.getObjectByName(id);
    if (!original) throw new Error(`가구 모델을 찾을 수 없습니다. ${id}`);
    const pivot = original.clone(true);
    pivot.position.set(0, original.position.y, 0);
    pivot.rotation.set(0, 0, 0);
    pivot.updateMatrixWorld(true);
    bounds.push(new THREE.Box3().setFromObject(pivot));
    if(walk)detailFurniture(pivot,id,details);
    pivot.traverse(node => {
      if (node instanceof THREE.Mesh) collect(node.material, node.geometry.clone().applyMatrix4(node.matrixWorld), i);
    });
    const lines = createMergedInkEdges(pivot, { thresholdDeg: 30 });
    if (lines) {
      collect(ink, lines.geometry.applyMatrix4(pivot.matrixWorld), i);
      (lines.material as THREE.Material).dispose();
    }
  });

  for(const geometry of details.values())geometry.dispose();
  // Merge once per material. Edits only rewrite vertex positions and normals,
  // so moving a set never rebuilds its crease lines or any shader.
  const batches = Array.from(buckets, ([source, parts]) => {
    const geometry = mergeGeometries(parts);
    for (const part of parts) part.dispose();
    let material: THREE.Material = ink;
    let base: THREE.Color | undefined;
    const oak=source.name==="prop_oak"?scans?.oak:undefined;
    const gain=oak?.gain??(walk?textureGain(source.name):new THREE.Color(1,1,1));
    if (source !== ink) {
      const paint = (source as THREE.MeshStandardMaterial).clone();
      if(walk){
        paint.color.copy(walkColor(source.name,paint.color));
        if(oak){
          paint.map=oak.map;
          paint.normalMap=oak.normalMap;
          paint.roughnessMap=oak.roughnessMap;
          paint.metalnessMap=null;
          paint.metalness=0;
          paint.normalScale.set(.52,.52);
          // Long grain along the tabletop. Preserve UV1 and stool profiles.
          const uv=geometry.getAttribute("uv"),p=geometry.getAttribute("position");
          const owners=geometry.getAttribute("owner");
          const tables=ids.map(id=>/^prop_table_[1-4]$/.test(id));
          for(let i=0;i<p.count;i++){
            const owner=owners.getX(i);
            if(tables[owner])uv.setXY(i,uv.getY(i)+owner*.37,-uv.getX(i));
            else uv.setXY(i,p.getZ(i),-p.getX(i));
          }
        }
        if(paint.map)paint.color.multiply(gain);
        // Roughness factors multiply the green channel of the original ORM map.
        if(source.name==="prop_oak"){
          paint.roughness=oak ? .33/oak.roughMean : .65;
          paint.defines={...paint.defines,WALK_TOP:1};
        }
        if(source.name==="prop_walnut")paint.roughness=.78;
        if(source.name==="prop_bentwood")paint.roughness=.39;
        if(source.name==="prop_steel_black"){paint.roughness=.32;paint.metalness=.56;}
        if(source.name==="prop_leather_black"){
          paint.roughness=.41;
          paint.defines={...paint.defines,WALK_LEATHER:1};
        }
        if(paint.normalMap)paint.normalScale.multiplyScalar(.45);
        if(source.name==="prop_billiard_cloth" || source.name==="prop_felt"){
          // Keep the rail shadow attached to the table when it moves or turns.
          geometry.setAttribute("walkLocal",geometry.getAttribute("position").clone());
          paint.defines={...paint.defines,WALK_CLOTH:source.name==="prop_felt"?1:2};
          paint.roughness=.96;
        }
      }else paint.color.lerp(new THREE.Color(WC_PALETTE.paperCream), .14);
      if (!/^prop_(steel|screen|neon|dart_face|billiard_cloth|felt)/.test(source.name)) {
        base = paint.color.clone();
        paint.color.set(0xffffff);
        paint.vertexColors = true;
        geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(geometry.getAttribute("position").count*3), 3));
      }
      // Keep dark upholstery legible at the scale of the full room.
      if (!walk && paint.emissive.getHex() === 0) paint.emissive.set("#272420");
      material = patchWatercolorMaterial(paint,{walk});
    }
    const object = source === ink ? new THREE.LineSegments(geometry, ink) : new THREE.Mesh(geometry, material);
    if (source === ink) object.raycast = () => {};
    group.add(object);
    const position = geometry.getAttribute("position");
    const normal = geometry.getAttribute("normal");
    const owner = geometry.getAttribute("owner");
    const local = position.clone(), localNormal = normal?.clone();
    return { gain, geometry, material, position, normal, local, localNormal, owner, base };
  });
  return {
    group, bounds,
    paint(finishes: Look["furniture"]) {
      const custom = entries.map(([id]) => finishes[id] ? new THREE.Color(colors[finishes[id]]) : null);
      for (const { geometry, owner, base, gain } of batches) {
        if (!base) continue;
        const pigment = geometry.getAttribute("color");
        const adjusted=custom.map(c=>c?.clone().multiply(gain));
        for (let i=0; i<owner.count; i++) {
          const color = adjusted[owner.getX(i)] ?? base;
          pigment.setXYZ(i,color.r,color.g,color.b);
        }
        pigment.needsUpdate = true;
      }
    },
    update(items: Pose[]) {
      const matrices = items.map(({ x, y, angle }) =>
        new THREE.Matrix4().makeRotationY(THREE.MathUtils.degToRad(angle)).setPosition(x, 0, -y));
      const v = new THREE.Vector3();
      for (const { geometry, position, normal, local, localNormal, owner } of batches) {
        for (let i = 0; i < position.count; i++) {
          const matrix = matrices[owner.getX(i)];
          v.fromBufferAttribute(local, i).applyMatrix4(matrix);
          position.setXYZ(i, v.x, v.y, v.z);
          if (localNormal) {
            v.fromBufferAttribute(localNormal, i).transformDirection(matrix);
            normal.setXYZ(i, v.x, v.y, v.z);
          }
        }
        position.needsUpdate = true;
        if (normal) normal.needsUpdate = true;
        geometry.computeBoundingSphere();
      }
    },
    dispose() {
      for (const { geometry, material } of batches) { geometry.dispose(); material.dispose(); }
    },
  };
}

function NativeFurniture({ url, items, selected, onSelect, finishes, walk=false, contact, layout, scans }: Props & { url: string; layout:Item[] }) {
  const gltf = useLoader(GLTFLoader, url);
  const invalidate = useThree(state => state.invalidate);
  // The chandelier is fixed to the ceiling, never part of an editable layout.
  const poses = useMemo(() => {
    const lamp=walk && gltf.scene.getObjectByName("prop_chandelier");
    return lamp ? [...items,{id:lamp.name,x:lamp.position.x,y:-lamp.position.z,angle:0}] : items;
  },[gltf,walk,items]);
  const key = JSON.stringify(poses.map(item => [item.id,("sourceId" in item && item.sourceId) || item.id]));
  const model = useMemo(() => furniture(gltf, JSON.parse(key),walk,scans), [gltf, key,walk,scans]);
  useEffect(() => () => model.dispose(), [model]);
  useLayoutEffect(() => {
    model.update(poses);
    if (contact) paintContacts(contact,layout,model.group);
    invalidate();
  }, [model, poses, contact, layout, invalidate]);
  useLayoutEffect(() => { model.paint(finishes); invalidate(); }, [model, finishes, invalidate]);
  const index = items.findIndex(item => item.id === selected);
  const item = items[index];
  const box = model.bounds[index];
  const size = box?.getSize(new THREE.Vector3());
  const center = box?.getCenter(new THREE.Vector3());
  return <>
    <primitive object={model.group} onClick={(e: ThreeEvent<MouseEvent>) => {
      if (walk || e.delta > 4 || !e.face || !(e.object instanceof THREE.Mesh)) return;
      e.stopPropagation();
      onSelect(items[e.object.geometry.getAttribute("owner").getX(e.face.a)].id);
    }}/>
    {item && size && center && <Selection item={item} center={center} size={size}/>}
  </>;
}

function Selection({item, center, size}: {item: Item; center: THREE.Vector3; size: THREE.Vector3}) {
  return <group position={[item.x, 0, -item.y]} rotation-y={THREE.MathUtils.degToRad(item.angle)}>
    <mesh position={center}>
      <boxGeometry args={[size.x + .10, size.y + .08, size.z + .10]}/>
      <meshBasicMaterial color="#0A84FE" transparent opacity={.035} depthWrite={false}/>
      <Edges color="#0A84FE" threshold={30}/>
    </mesh>
  </group>;
}

export function Furniture({ url, items, selected, onSelect, finishes, walk=false, contact, scans }: Props & { url: string }) {
  const native = useMemo(() => items.filter(item => !item.catalogId), [items]);
  const batches = useMemo(() => catalog.flatMap(entry => {
      const copies = items.filter(item => item.catalogId === entry.id);
      if (!copies.length) return [];
      const [w, d, h] = entry.targetSizeM;
      const placements = copies.map(({ id, x, y, angle }) => ({
        x, z: -y, yaw: THREE.MathUtils.degToRad(angle),
        paint: finishes[id] ? paintCatalog(entry.id,finishes[id]) : undefined,
      }));
      return [{ entry: {...entry, targetSizeM: [w, d, h] as [number, number, number]}, copies, placements }];
    }), [items, finishes]);
  return <>
    <NativeFurniture scans={scans} contact={contact} layout={items} walk={walk} url={url} items={native} selected={selected} onSelect={onSelect} finishes={finishes}/>
    {batches.map(({ entry, copies, placements }) => {
      const [w, d, h] = entry.targetSizeM;
      const current = copies.find(p => p.id === selected);
      // The shared loader merges copies by material. Match the actual hit to
      // its rotated footprint, preferring the nearer centre for overlapping copies.
      function pick(e: ThreeEvent<MouseEvent>) {
        if (e.delta > 4) return;
        e.stopPropagation();
        let best = Infinity, index = -1;
        placements.forEach(({x, z, yaw}, i) => {
          const dx = e.point.x - x, dz = e.point.z - z, c = Math.cos(yaw), s = Math.sin(yaw);
          if (Math.abs(dx*c - dz*s) > w/2 + .001 || Math.abs(dx*s + dz*c) > d/2 + .001) return;
          const distance = dx*dx + dz*dz;
          if (distance < best) { best = distance; index = i; }
        });
        if (index >= 0) onSelect(copies[index].id);
      }
      return <group key={entry.id}>
        <group onClick={pick}>
          <CatalogGlbProp walk={walk} entry={entry} size={[w,d]} height={h} placements={placements}
            fallback={<>{placements.map(({x,z,yaw}, i) =>
              <mesh key={copies[i].id} position={[x,h/2,z]} rotation-y={yaw}>
                <boxGeometry args={[w,h,d]}/><meshBasicMaterial wireframe color="#9A5626"/>
              </mesh>)}</>}/>
        </group>
        {current && <Selection item={current} center={new THREE.Vector3(0,h/2,0)} size={new THREE.Vector3(w,h,d)}/>}
      </group>;
    })}
  </>;
}

// Midpoint of the projected Joinus floor at a 40° azimuth and 50° elevation.
// The floor has a long entrance wing. Its axis-aligned centre leaves the
// model low and left in the viewport when seen from this angle.
const target: [number, number, number] = [13.4, .4, -6.6];
const cameraSettings = { position: [34, 38.7, 18] as [number, number, number], near: .1, far: 200 };

function FitCamera({shot}:{shot?:SceneView}) {
  const { camera, size, invalidate } = useThree();
  const fit = Math.min(size.width / 30.5, size.height / 23);
  const center=useMemo<[number,number,number]>(()=>shot?[shot.x,.85,-shot.y]:target,[shot]);
  const wasClose=useRef(false);
  useLayoutEffect(() => {
    camera.layers.enable(STATIC_LAYER);
    // Only a scene jump reframes the shot. Orbit and zoom stay user-controlled during playback.
    if (shot) {
      camera.position.set(shot.x+shot.sideX*40,24,-shot.y-shot.sideY*40);
      camera.lookAt(...center);
    } else if (wasClose.current) {
      camera.position.set(...cameraSettings.position);
      camera.lookAt(...center);
    }
    wasClose.current=!!shot;
    camera.zoom = fit*(shot?shot.zoom??7.4:1);
    camera.updateProjectionMatrix();
    invalidate();
  }, [camera, fit, invalidate, shot, center]);
  return <OrbitControls makeDefault target={center} minPolarAngle={.05} minZoom={fit * .35} maxZoom={fit * 9}
    maxPolarAngle={Math.PI / 2.12} enableDamping dampingFactor={.12} />;
}

function ScannedMaterials({base,manifest,children}:{base:string;manifest?:ScanManifest;children:(scans?:WalkScans)=>React.ReactNode}){
  const [compact]=useState(()=>window.matchMedia("(max-width: 820px)").matches);
  const files=useMemo(()=>manifest?scanFiles(manifest,compact).map(url=>base+url):[],[base,manifest,compact]);
  const textures=useLoader(THREE.TextureLoader,files);
  const scans=useMemo(()=>manifest?configureScans(manifest,textures):undefined,[manifest,textures]);
  return children(scans);
}

// Filter the captures once for this WebGL context. Moving never rebakes a probe.
// Create GPU resources only after mount and release them when leaving walk mode.
function WalkEnvironment({urls,apply,intensity}:{urls:string[];apply:(texture:THREE.CubeTexture|undefined)=>void;intensity:number}){
  const {gl,scene,invalidate}=useThree();
  const sources=useLoader(HDRLoader,urls);
  useLayoutEffect(()=>{
    const previous=scene.environmentIntensity;
    scene.environmentIntensity=intensity;
    invalidate();
    return ()=>{scene.environmentIntensity=previous;};
  },[scene,invalidate,intensity]);
  useLayoutEffect(()=>{
    const generator=new THREE.PMREMGenerator(gl);
    const targets:THREE.WebGLCubeRenderTarget[]=[];
    try {
      for(const source of sources)targets.push(generator.fromEquirectangular(source));
    } catch(error) {
      targets.forEach(target=>target.dispose());
      throw error;
    } finally {generator.dispose();}
    const target=targets[0];
    bindLocalProbes(gl,targets.slice(1).map(t=>t.texture));
    const previous=scene.environment;
    scene.environment=target.texture;
    apply(target.texture);
    invalidate();
    return ()=>{
      scene.environment=previous;
      apply(undefined);
      bindLocalProbes(gl,[]);
      targets.forEach(t=>t.dispose());
    };
  },[gl,scene,invalidate,sources,apply]);
  return null;
}

type Visitors={x:number;y:number;visitor:number;yaw:number}[];
function VisitorsLayer({people}:{people:Visitors}) {
  const invalidate=useThree(s=>s.invalidate);
  const layer=useMemo(()=>{
    const material=createWatercolorStandardMaterial({vertexColors:true,roughness:.92});
    const meshes=new Map(humanKinds.map(kind=>{
      const profile=humanProfiles[kind], body=humanGeometry("distance",kind);
      function tinted(part:THREE.BufferGeometry,tone:string){
        const c=new THREE.Color(tone), attr=part.attributes.color;
        for(let i=0;i<attr.count;i++)attr.setXYZ(i,c.r*attr.getX(i),c.g*attr.getY(i),c.b*attr.getZ(i));
        return part;
      }
      const parts=[
        tinted(body.torso,profile.top).translate(0,.785,0),
        tinted(body.head,profile.skin).translate(0,1.325,0),
        tinted(body.hair,profile.hair).translate(0,1.325,0),
        ...[-1,1].flatMap(side=>[
          tinted(body.arm.clone(),profile.top).translate(side*.195,1.255,0),
          tinted(body.hand.clone(),profile.skin).translate(side*.195,.83,0),
          tinted(body.thigh.clone(),profile.trousers).translate(side*.078,.785,0),
          tinted(body.shin.clone(),profile.trousers).translate(side*.078,.425,0),
        ]),
      ];
      const geometry=mergeGeometries(parts);
      for(const part of new Set([...parts,...Object.values(body)]))part.dispose();
      const scale=heightScale(kind);
      geometry.scale(scale,scale,scale);
      return [kind,new THREE.InstancedMesh(geometry,material,Math.ceil(200/humanKinds.length))] as const;
    }));
    return {meshes,material};
  },[]);
  useLayoutEffect(()=>{
    for(const mesh of layer.meshes.values())mesh.count=0;
    const m=new THREE.Matrix4();
    for(const p of people){
      const mesh=layer.meshes.get(guestKind(p.visitor))!;
      mesh.setMatrixAt(mesh.count++,m.makeRotationY(p.yaw).setPosition(p.x,0,-p.y));
    }
    for(const mesh of layer.meshes.values()){
      mesh.instanceMatrix.needsUpdate=true;
      mesh.computeBoundingSphere();
    }
    invalidate();
  },[people,layer,invalidate]);
  useEffect(()=>()=>{
    for(const mesh of layer.meshes.values()){mesh.geometry.dispose();mesh.dispose();}
    layer.material.dispose();
  },[layer]);
  return <>{Array.from(layer.meshes,([kind,mesh])=><primitive key={kind} object={mesh}/>)}</>;
}

export default function StudioModel({ edit, visitors, eventPeople, seconds=0, shot, look, highWalls, children, onUnavailable, walkMaps, ...props }: Omit<Props, "finishes"> & import("./Render").WalkLighting & { edit?:HandleEdit; visitors?:Visitors; eventPeople?:Visitor[]; seconds?:number; shot?:SceneView; look: Look; highWalls: boolean; children?:React.ReactNode; onUnavailable?:()=>void }) {
  const [bundle, setBundle] = useState<ResolvedVenueBundle | null>();
  const {floor,wall,brightness,warmth,accent}=look;
  const walk=!!children;
  const [probe,setProbe]=useState<THREE.CubeTexture>();
  const urls=useMemo(()=>{
    if(!walk || !bundle || !walkMaps?.reflection)return [];
    const local=walkMaps.zones;
    const files=local && zones.every(id=>local[id]) ? zones.map(id=>local[id]) : [];
    return [walkMaps.reflection,...files].map(file=>bundle.assetBase+file);
  },[walk,bundle,walkMaps]);
  const contact=useMemo(()=>walk && typeof document!=="undefined" ? makeContactMap() : undefined,[walk]);
  useEffect(()=>()=>contact?.dispose(),[contact]);
  const preview = useMemo(() => {
    // An art-directed white balance on the baked room. The photo render
    // computes actual fixture lighting separately in Blender.
    const white = new THREE.Color(1,1,1);
    if (warmth < 4000) white.lerp(new THREE.Color(1.16,.79,.49),(4000-warmth)/1300);
    else white.lerp(new THREE.Color(.73,.91,1.24),(warmth-4000)/2500);
    return {
      walk, probe, tourBake:!!walkMaps, contact, shadowExtent, floor: floor === "original" ? undefined : colors[floor],
      wall: wall === "original" ? undefined : colors[wall],
      stone: floor === "stone", highWalls, accent: accent/100,
      light: white.multiplyScalar(brightness/100),
    };
  },[floor,wall,brightness,warmth,accent,highWalls,walk,contact,walkMaps,probe]);
  useEffect(() => {
    let active = true;
    loadBundleBySlug("joinus").then(result => {
      if (!active) return;
      setBundle(result && walk && walkMaps
        ? {...result,manifest:{...result.manifest,lightmaps:walkMaps.lightmaps}}
        : result);
    });
    return () => { active = false; };
  }, [walk,walkMaps]);
  useEffect(()=>{
    if(bundle!==undefined && !bundle?.glb.props)onUnavailable?.();
  },[bundle,onUnavailable]);
  const link=useRef<Binding>({element:null});
  const anchor=!children && edit && props.items.find(p=>p.id===props.selected);
  if (bundle === undefined) return children ? null : <p role="status">조인어스 모델을 여는 중…</p>;
  if (!bundle?.glb.props) return <p role="alert">조인어스 3D 모델을 불러오지 못했습니다.</p>;
  return <><Canvas orthographic={!children} frameloop="demand" dpr={[1, children ? 1.5 : 2]} gl={{ antialias: false }}
    role="group" aria-label={children?"조인어스 실내 자유 보행":"조인어스 3D 배치도. 드래그로 회전하고 휠로 확대합니다."}
    camera={children ? {near:.055,far:100,fov:66} : cameraSettings}
    onCreated={({ gl }) => { gl.toneMapping = THREE.NeutralToneMapping; gl.toneMappingExposure = 1.02; }}>
    <color attach="background" args={[walk?"#0F172A":"#ffffff"]}/>
    <hemisphereLight color={new THREE.Color("#FAF5EA").multiply(preview.light)}
      groundColor={new THREE.Color("#94A6BF").multiply(preview.light)} intensity={probe?1.02:walk?1.46:1.15}/>
    <directionalLight position={walk?[-10, 22, 9]:[30, 28, 0]} intensity={(walk?1.2:1.55) * preview.accent} color={new THREE.Color("#FFF5E4").multiply(preview.light)}/>
    <directionalLight position={[-2, 15, -24]} intensity={walk?1.05:.45} color={new THREE.Color("#C3D3E6").multiply(preview.light)}/>
    {!children && <FitCamera shot={shot}/>}
    {anchor && <ProjectHandles link={link} item={anchor}/>}
    <Suspense fallback={null}>
      {urls.length>0 && <WalkEnvironment urls={urls}
        intensity={brightness/100*(.45+.55*preview.accent)} apply={setProbe}/>}
      <ScannedMaterials base={bundle.assetBase} manifest={walk?walkMaps?.surfaces:undefined}>
        {scans=><>
          <WatercolorBakedRoom urls={{ static: bundle.glb.static }} assetBase={bundle.assetBase}
            manifest={bundle.manifest} dollhouse={!children} showProps={false} preview={preview} scans={scans}/>
          <Furniture {...props} scans={scans} contact={contact} walk={walk} url={bundle.glb.props!} finishes={look.furniture}/>
        </>}
      </ScannedMaterials>
      {walk && <WalkDetails items={props.items} light={preview.light} accent={preview.accent}/>}
      {visitors && <VisitorsLayer people={visitors}/>}
      {eventPeople && <EventVisitors people={eventPeople} seconds={seconds} capacity={200}/>}
      {children}
    </Suspense>
  </Canvas>{anchor && edit && <FurnitureHandles key={anchor.id} link={link} item={anchor} edit={edit}/>}</>;
}
