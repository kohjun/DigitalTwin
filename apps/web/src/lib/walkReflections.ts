import type * as THREE from "three";

export const zones=["entrance","lounge","poker","hall","billiards"] as const;
type Zone=typeof zones[number];
type Cubes=Record<Zone,{value:THREE.CubeTexture|null}>;
const byRenderer=new WeakMap<THREE.WebGLRenderer,Cubes & {enabled:{value:boolean}}>();

// The same material may be compiled before the environment has mounted. Keep
// the uniform objects stable for the renderer's lifetime, including StrictMode.
function state(gl:THREE.WebGLRenderer){
  let current=byRenderer.get(gl);
  if(!current){
    const cubes=Object.fromEntries(zones.map(zone=>[zone,{value:null}])) as Cubes;
    current={...cubes,enabled:{value:false}};
    byRenderer.set(gl,current);
  }
  return current;
}

export function localUniforms(gl:THREE.WebGLRenderer){
  const s=state(gl);
  return {
    uLocalReflections:s.enabled,uEntranceProbe:s.entrance,uLoungeProbe:s.lounge,
    uPokerProbe:s.poker,uHallProbe:s.hall,uBilliardsProbe:s.billiards,
  };
}

export function bindLocalProbes(gl:THREE.WebGLRenderer,textures:THREE.CubeTexture[]){
  const s=state(gl);
  s.enabled.value=textures.length===zones.length;
  zones.forEach((key,i)=>{s[key].value=textures[i]??null;});
}

// Blend across the open aisles in venue metres. Sampling the surface position
// keeps highlights anchored to furniture even when the viewer changes rooms.
export const reflectionGLSL=/* glsl */`
  uniform bool uLocalReflections;
  uniform samplerCube uEntranceProbe,uLoungeProbe,uPokerProbe,uHallProbe,uBilliardsProbe;
  vec4 walkRadiance(vec3 p,samplerCube mainProbe,vec3 ray,float lod){
    vec2 q=vec2(p.x,-p.z);
    float localWeight=uLocalReflections?1.:0.;
    float hall=localWeight*smoothstep(12.7,16.35,q.y);
    float games=smoothstep(13.1,15.45,q.x)*smoothstep(16.35,18.4,q.y);
    float west=localWeight*(1.-smoothstep(11.35,14.6,q.x));
    float poker=(1.-smoothstep(7.5,9.65,q.x))*(1.-smoothstep(7.,8.8,q.y));
    float entrance=localWeight*smoothstep(13.1,16.6,q.x)*(1.-smoothstep(3.3,6.7,q.y));
    vec4 light=vec4(0.);
    if(hall>0.){
      if(games<1.)light+=textureLod(uHallProbe,ray,lod)*(hall*(1.-games));
      if(games>0.)light+=textureLod(uBilliardsProbe,ray,lod)*(hall*games);
    }
    float room=1.-hall;
    if(entrance>0.)light+=textureLod(uEntranceProbe,ray,lod)*(room*entrance);
    room*=1.-entrance;
    if(room>0. && west<1.)light+=textureLod(mainProbe,ray,lod)*(room*(1.-west));
    if(room*west>0.){
      if(poker<1.)light+=textureLod(uLoungeProbe,ray,lod)*(room*west*(1.-poker));
      if(poker>0.)light+=textureLod(uPokerProbe,ray,lod)*(room*west*poker);
    }
    return light;
  }
`;
