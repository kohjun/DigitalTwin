import * as THREE from "three";
import {ramp} from "./direction";

// A local high-dynamic-range dusk environment. Only one shadow map, no external textures.
export function skyV1() {
  const w=512,h=256, pixels=new Float32Array(w*h*4);
  const stops = [[-1,"#fcf8f2"],[-.45,"#f6eee3"],[-.12,"#e7d3c4"],[-.015,"#d7b6aa"],
    [0,"#ffc593"],[.07,"#deb29a"],[.21,"#98879b"],[.43,"#5b6782"],[1,"#314261"]] as const;
  const c=new THREE.Color();
  for(let y=0;y<h;y++){
    const v=2*y/h-1;
    const i=stops.findIndex(([limit],i)=>i>0 && limit>=v);
    c.set(stops[i-1][1]).lerp(new THREE.Color(stops[i][1]),ramp(stops[i-1][0],stops[i][0],v));
    for(let x=0;x<w;x++){
      const r=(x/w-.64)**2*3+(v-.10)**2;
      const light=9*Math.exp(-r*540)+1.4*Math.exp(-r*29);
      const k=4*(x+w*y);
      pixels[k]=c.r+light;pixels[k+1]=c.g+.66*light;pixels[k+2]=c.b+.31*light;pixels[k+3]=1;
    }
  }
  const map=new THREE.DataTexture(pixels,w,h,THREE.RGBAFormat,THREE.FloatType);
  map.mapping=THREE.EquirectangularReflectionMapping;
  map.needsUpdate=true;
  return map;
}
