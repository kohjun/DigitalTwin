import * as THREE from "three";

const names=["oak","stone","floor","wall"] as const;
type Name=typeof names[number];
type Scan={metres:[number,number];gain:[number,number,number];roughMean:number;
  color:string;compact:string;normal:string;rough:string};
export type ScanManifest=Record<Name,Scan>;
export type WalkScans=Record<Name,{
  map:THREE.Texture; normalMap:THREE.Texture; roughnessMap:THREE.Texture;
  gain:THREE.Color; roughMean:number;
}>;

export function scanFiles(manifest:ScanManifest,compact:boolean){
  return names.flatMap(name=>{
    const set=manifest[name];
    return [compact?set.compact:set.color,set.normal,set.rough];
  });
}

// UV0 is in metres. UV1 belongs to the baked lighting and must not change.
export function configureScans(manifest:ScanManifest,textures:THREE.Texture[]){
  const result={} as WalkScans;
  names.forEach((name,i)=>{
    const {metres,gain,roughMean}=manifest[name];
    const [map,normalMap,roughnessMap]=textures.slice(i*3,i*3+3);
    for(const tex of [map,normalMap,roughnessMap]){
      tex.flipY=false;
      tex.wrapS=tex.wrapT=name==="stone"?THREE.MirroredRepeatWrapping:THREE.RepeatWrapping;
      tex.repeat.set(1/metres[0],1/metres[1]);
      tex.colorSpace=tex===map?THREE.SRGBColorSpace:THREE.NoColorSpace;
      tex.anisotropy=4;
      tex.updateMatrix();
    }
    result[name]={map,normalMap,roughnessMap,gain:new THREE.Color(...gain),roughMean};
  });
  return result;
}

export function roomScan(scans:WalkScans|undefined,material:string){
  if(!scans)return;
  switch(material){
    case "wall_charcoal":return scans.wall;
    case "bar_top":case "counter_top":return scans.stone;
    case "floor_lvt":return scans.floor;
    case "shelf_wood":case "column_wood":case "bar_base":return scans.oak;
  }
}
