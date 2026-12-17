import { useEffect, useMemo } from "react";
import type { DataTexture } from "three";
import { Mesh } from "three";
import type { Floor, LayoutDoc } from "@/lib/api";
import { itemDesigns, type ItemDesigns } from "./roomDesign";
import { createWatercolorStandardMaterial } from "@/lib/watercolorMaterial";
import { coveGradient, coveWashGeometry, fixtureLights } from "./decorLighting";

let wash: DataTexture | undefined;
export function buildCoveWash(doc: LayoutDoc, bases?: Record<string,number>, cutFrontY?: number, designs?:ItemDesigns) {
  const geometry=coveWashGeometry(doc,bases,cutFrontY,designs);
  if (!geometry) return null;
  const material=createWatercolorStandardMaterial({
    vertexColors:true, emissive:designs?.size ? "#ffffff" : "#ffdbab",
    emissiveIntensity:designs?.size ? .32 : 1.05, map:wash ??= coveGradient(),
    transparent:true, opacity:.88, depthWrite:false,
  }, {poolStrength:0,inkRim:0,washNoise:0});
  const mesh=new Mesh(geometry,material);
  mesh.userData.skipInkEdges=true;
  mesh.raycast=()=>{};
  return mesh;
}

// Keep the light budget independent of the number of repeated fixtures.
// Every fixture still has an emissive diffuser. These bulbs cast no shadows.
export function DecorLights({ floor, doc, bases, cutFrontY, active=true }: {
  floor?: Floor;
  doc: LayoutDoc; bases?: Record<string, number>; cutFrontY?: number; active?: boolean;
}) {
  const designs=useMemo(()=>itemDesigns(floor,doc),[floor,doc]);
  const fixtures=useMemo(()=>fixtureLights(doc,bases,cutFrontY,designs),[doc,bases,cutFrontY,designs]);
  const glow=useMemo(()=>buildCoveWash(doc,bases,cutFrontY,designs),[doc,bases,cutFrontY,designs]);
  useEffect(()=>()=>{glow?.geometry.dispose();glow?.material.dispose();},[glow]);
  return <>
    {glow && <primitive object={glow} dispose={null}/>}
    {active && fixtures.map(o => <pointLight key={o.id} color={o.color} decay={2} distance={o.distance}
      intensity={o.intensity} position={o.position} />)}
  </>;
}
