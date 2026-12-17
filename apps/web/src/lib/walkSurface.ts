import * as THREE from "three";
import { roomScan, type WalkScans } from "./walkScans";

// Mean albedo of the embedded GLB maps, and the paint used by Blender style_room.
// Divide out the old pigment in linear space so a new finish retains the texture.
const mean:Record<string,string>={
  floor_lvt:"36322f",wall_charcoal:"3c3e40",column_wood:"693e24",bar_base:"2a2422",
  shelf_wood:"6a482a",prop_oak:"875830",prop_walnut:"492917",
};
const pigment:Record<string,string>={
  floor_lvt:"706d66",wall_charcoal:"595652",column_wood:"a27a5c",bar_base:"625955",
  shelf_wood:"b48a63",bar_top:"594e44",prop_oak:"ab704e",prop_walnut:"976045",
  prop_leather_black:"36302c",prop_bentwood:"433b37",prop_steel_black:"343434",lamp_globe:"c7a67c",
};
export function walkColor(name:string,original:THREE.Color){
  return pigment[name]?new THREE.Color("#"+pigment[name]):original.clone();
}
export function textureGain(name:string){
  const gain=new THREE.Color(1,1,1);
  if(mean[name]){
    const c=new THREE.Color("#"+mean[name]);
    gain.setRGB(1/c.r,1/c.g,1/c.b);
  }
  return gain;
}

// Match the projection in render_joinus.py in the screen's own 3.004 x 1.7 m frame.
export function projectionMask(){
  const canvas=document.createElement("canvas");
  canvas.width=1024;
  canvas.height=580;
  const ctx=canvas.getContext("2d")!;
  ctx.textAlign="center";
  ctx.textBaseline="middle";
  ctx.font="82px Arial, sans-serif";
  ctx.fillText("J O I N U S",512,276);
  ctx.font="19px Arial, sans-serif";
  ctx.fillText("P A R T Y    R O O M",512,362);
  return new THREE.CanvasTexture(canvas);
}

export function walkUniforms(source:THREE.MeshStandardMaterial,scans?:WalkScans){
  const {name}=source;
  const scan=roomScan(scans,name);
  const map=scan?.map??source.map;
  const relief=scan?.normalMap??source.normalMap,orm=scan?.roughnessMap??source.roughnessMap;
  const rough=name==="wall_charcoal"?.74:name==="bar_top" || name==="counter_top"?.24:.39;
  if(map?.matrixAutoUpdate)map.updateMatrix();
  const glow=source.emissive.clone().multiplyScalar(source.emissiveIntensity);
  if(name==="led_warm")glow.setRGB(3,2.25,1.36);
  if(name==="lamp_edison")glow.setRGB(7,4.25,1.8);
  return {
    uWalkProbe:{value:null},uProbeLod:{value:-1},
    uScanned:{value:Number(!!scan)},
    uRelief:{value:relief},uHasRelief:{value:Number(!!relief)},
    uOrm:{value:orm},uHasOrm:{value:Number(!!orm)},
    uRough:{value:scan?rough/scan.roughMean:name==="bar_top"?.24:source.roughness},
    uMetal:{value:name==="lamp_globe"?.88:source.metalness},
    uDuct:{value:Number(name==="duct_black")},
    uContact:{value:null},uShadowExtent:{value:0},uTourBake:{value:0},
    uScreen:{value:Number(name==="screen_emissive")},
    uBarFront:{value:Number(name==="bar_base")},
    uWall:{value:Number(name==="wall_charcoal")},
    uOverhead:{value:Number(/^(ceiling_|duct_|ac_)/.test(name))},
    uCounter:{value:Number(name==="bar_top" || name==="counter_top")},
    uShade:{value:Number(name==="lamp_globe")},
    uAlbedo:{value:map},uUvTransform:{value:map?.matrix??new THREE.Matrix3()},
    uGain:{value:scan?.gain??textureGain(name)},uMapped:{value:Number(!!map)},
    uGlow:{value:glow},uAccentLamp:{value:Number(name==="led_warm" || name==="lamp_edison")},
    uTimber:{value:Number(name==="column_wood" || name==="bar_base")},
    uTile:{value:Number(name==="floor_lvt")},
  };
}

export const walkFragment=/* glsl */`
  uniform samplerCube uWalkProbe;
  uniform sampler2D uRelief;
  uniform sampler2D uOrm;
  uniform float uProbeLod, uHasRelief, uHasOrm, uRough, uMetal, uDuct;
  uniform sampler2D uAlbedo;
  uniform mat3 uUvTransform;
  uniform vec3 uGain;
  uniform float uMapped;
  uniform float uScanned;
  uniform sampler2D uContact;
  uniform float uShadowExtent;
  uniform float uTourBake;
  uniform float uScreen;
  uniform float uBarFront;
  uniform float uWall;
  uniform float uOverhead;
  uniform float uCounter;
  uniform float uShade;
  uniform float uTile;
  uniform float uTimber;
  uniform vec3 uGlow;
  uniform float uAccentLamp;
  varying vec2 vStoneUv;

  // Room geometry is merged by material and may have no tangent attribute.
  // Reconstruct the tangent frame in world space, retaining mirrored islands.
  vec3 walkSpecular(vec3 p,vec3 n,vec3 view,vec3 pigment){
    vec2 uv=(uUvTransform*vec3(vStoneUv,1.)).xy;
    vec3 orm=uHasOrm>.5?texture2D(uOrm,uv).rgb:vec3(1.);
    float rough=clamp(uRough*orm.g,.12,1.);
    float metal=clamp(uMetal*orm.b,0.,1.);
    if(uTile>.5)rough=clamp(rough*(uFinish==2.?.98:.87),.23,.58);
    if(uHasRelief>.5){
      vec3 a=cross(dFdy(p),n), b=cross(n,dFdx(p));
      vec2 dx=dFdx(uv),dy=dFdy(uv);
      vec3 t=a*dx.x+b*dy.x, bit=a*dx.y+b*dy.y;
      float inv=inversesqrt(max(1.e-12,max(dot(t,t),dot(bit,bit))));
      vec3 bump=texture2D(uRelief,uv).xyz*2.-1.;
      float relief=uTile>.5?.14:uTimber>.5?.36:.55;
      n=normalize(n+relief*inv*(t*bump.x+bit*bump.y));
    }
    vec3 ray=reflect(-view,n);
    float bias=rough*rough;
    ray=normalize(mix(ray,n,bias*bias));
    float lod=rough*(2.-rough)*uProbeLod;
    vec3 radiance=walkRadiance(p,uWalkProbe,ray,lod).rgb;
    float grazing=pow(1.-clamp(dot(n,view),0.,1.),5.);
    vec3 f0=mix(vec3(.04),pigment,metal);
    vec3 fresnel=mix(f0,max(f0,vec3(1.-rough)),grazing);
    float visibility=(1.-.72*bias)*mix(.45,1.,uStudioAccent);
    return min(radiance,vec3(8.))*fresnel*visibility*orm.r;
  }

  vec3 walkFinish(vec3 p){
    vec3 albedo=uBaseColor;
    if(uMapped>0.5){
      vec3 grain=texture2D(uAlbedo,(uUvTransform*vec3(vStoneUv,1.)).xy).rgb*uGain;
      float amount=uTile>.5?.055:uTimber>.5?.12:uFinish>.5?.34:.74;
      if(uScanned>.5){
        amount=uTile>.5?(uFinish==2.?.57:.25):uTimber>.5?.62:uWall>.5?.42:.74;
        grain=clamp(grain,vec3(.32),vec3(1.95));
      }
      albedo*=mix(vec3(1.),grain,amount);
    }
    if(uTimber>.5){
      float wood=wcValueNoise(vec3(p.x*19.,p.z*19.,p.y*.78));
      albedo*=.4+.19*wood;
      albedo=mix(albedo,vec3(dot(albedo,vec3(.3,.6,.1))),.27);
    }
    if(uTile>0.5){
      vec2 size=uFinish==2.0?vec2(.185,1.65):vec2(.90);
      vec2 uv=p.xz/size;
      if(uFinish==2.0)uv.y+=fract(floor(uv.x)*.38197);
      vec2 edge=abs(fract(uv+.5)-.5)*size;
      float blur=max(.001,max(fwidth(p.x),fwidth(p.z))*.5);
      float joint=1.-smoothstep(.001,.001+blur,min(edge.x,edge.y));
      albedo*=1.-.24*joint*min(1.,.003/blur);
      if(uFinish==2.0)albedo*=.87+.26*wcValueNoise(vec3(p.x*80.,floor(uv.x),p.z*2.));
      else albedo*=.95+.1*wcValueNoise(p*4.);
    }
    return albedo;
  }
  // Reflect the nearest luminaire in each row. Roughness spreads the footprint
  // at grazing angles, without a second camera or screen-space render pass.
  float rowLight(vec2 hit,vec2 start,float pitch,float last,float spread){
    float i=clamp(floor((hit.y-start.y)/pitch+.5),0.,last);
    vec2 delta=(hit-start-vec2(0.,i*pitch))/spread;
    return exp2(-dot(delta,delta));
  }
  vec3 walkSurface(vec3 p,vec3 n,vec3 view){
    vec3 light=vec3(.6);
    if(uHasLightMap>.5)light=texture2D(uLightMap,vUv1).rgb*uLmScale/3.141593;
    // The tour bake already includes warm fixture light and reflected colour.
    light*=mix(vec3(.82,1.04,1.36),vec3(.82,.93,1.02),uTourBake);
    light=mix(light,vec3(dot(light,vec3(.24,.68,.08))),mix(.48,.29,uTourBake));
    vec2 xy=vec2(p.x,-p.z);
    float bar=smoothstep(6.75,7.55,xy.y)*(1.-smoothstep(14.68,15.55,xy.y));
    float shelf=bar*smoothstep(16.66,17.12,xy.x)*(1.-smoothstep(17.5,17.85,xy.x));
    vec3 amber=vec3(1.,.67,.39);
    vec3 finish=walkFinish(p);
    vec3 lit=finish*(mix(.15,.094,uTourBake)+light*mix(1.53,1.35,uTourBake));
    if(uWall>.5){
      float plaster=.78+.26*wcValueNoise(p*4.)+.18*wcValueNoise(p*23.);
      float poker=1.-smoothstep(2.75,4.35,length(xy-vec2(5.655,6.152)));
      float games=smoothstep(16.8,18.3,xy.y);
      float pool=smoothstep(.055,.59,light.g);
      lit*=plaster*mix(vec3(.72,.78,.85),vec3(.98,.61,.52),poker);
      lit*=.62+.69*smoothstep(.29,.96,light.g);
      lit*=1.-.36*poker;
      lit*=mix(vec3(1.),vec3(.91,.86,.84),games);
      lit*=1.-.35*poker*smoothstep(1.85,2.8,p.y);
      lit+=finish*vec3(1.,.82,.66)*pool*pool*(.38+.49*games+.55*poker)*uStudioAccent*(1.-.56*uTourBake);
      lit+=vec3(.05,.012,.002)*poker*uStudioAccent*exp2(-3.8*abs(p.y-2.3));
      lit+=vec3(.011,.008,.005)*games*exp2(-2.*abs(p.y-1.35))*(1.-uTourBake);
      lit*=mix(vec3(1.),vec3(1.06,.87,.8),poker*uTourBake);
      lit+=poker*pool*pool*vec3(.034,.025,.014)*uStudioAccent;
    }
    if(uOverhead>.5)lit=lit*mix(.025,.17,uDuct)+vec3(.006,.005,.006);
    if(uTimber>.5)lit*=vec3(1.,.78,.72);
    if(uBarFront>.5)lit=mix(lit,vec3(dot(lit,vec3(.24,.68,.08))),.69)*(.58+.48*smoothstep(.0,.74,p.y));
    if(uCounter>.5)lit+=vec3(.025,.023,.022);
    if(shelf>0. && uOverhead<.5){
      float wash=exp2(-7.*pow(abs(p.y-2.13),2.));
      float shade=smoothstep(1.41,1.5,p.y)*(1.-smoothstep(1.77,1.87,p.y));
      lit*=mix(vec3(1.),vec3(1.12,.58,.34),shelf);
      lit+=amber*finish*shelf*(.32+wash*3.9)*uStudioAccent;
      lit*=1.-shelf*(.48*shade+.63*smoothstep(2.33,2.69,p.y));
      lit+=shelf*amber*.29*exp2(-5.2*abs(p.y-1.4))*uStudioAccent;
    }
    if(uShade>.5){
      float sheen=pow(max(0.,dot(reflect(-normalize(view),n),normalize(vec3(-.6,.48,.6)))),12.);
      lit=amber*(.065+sheen*2.4+3.6*smoothstep(.1,.8,-n.y))*uStudioAccent;
    }
    if((uTile+uCounter)>.5 && n.y>.8){
      vec3 ray=reflect(-normalize(view),n);
      float rough=mix(.29,.14,uCounter);
      float travel=(2.4-p.y)/max(.08,ray.y);
      vec2 hit=xy+vec2(ray.x,-ray.z)*travel;
      float spread=.14+rough*travel;
      float glint=rowLight(hit,vec2(13.46,4.),2.5,5.,spread)
        +rowLight(hit,vec2(15.59,7.37),.868,9.,spread);
      float graze=pow(1.-clamp(ray.y,0.,1.),3.);
      float mottling=.82+.36*wcValueNoise(p*28.);
      float strip=bar*exp2(-.72*pow(abs(hit.x-17.2),2.));
      lit+=mottling*uStudioAccent*(.12+graze)*(
        vec3(1.,.87,.72)*glint*(.32+uCounter*.64)+amber*strip*(.06+1.48*uCounter));
      if(uCounter>.5){
        lit+=bar*amber*(.32+.17*wcValueNoise(p*8.))*uStudioAccent*
          mix(vec3(1.),clamp(finish/max(uBaseColor,vec3(.001)),.56,1.45),uScanned);
        float tray=min(abs(xy.y-8.47),min(abs(xy.y-11.12),abs(xy.y-13.12)));
        float radius=length(vec2(xy.x-15.42,tray));
        lit*=.32+.68*smoothstep(.15,.275,radius);
      }
    }
    if(uProbeLod>0. && uScreen<.5){
      vec3 shine=walkSpecular(p,n,normalize(view),finish);
      lit+=shine*(uShade>.5?2.25:uCounter>.5?1.65:uWall>.5?.22:uTile>.5?.82:.68);
    }
    if(uTile>.5 && uShadowExtent>0.){
      float contact=texture2D(uContact,xy/uShadowExtent).a;
      lit*=1.-.94*contact;
    }
    lit+=uGlow*mix(1.,uStudioAccent,uAccentLamp);
    if(uScreen>.5){
      vec2 uv=vec2((12.961-p.x)/3.004,(p.y-.9)/1.7);
      float ink=texture2D(uAlbedo,uv).a;
      vec2 offset=uv-.5;
      lit=mix(vec3(.76,.69,.62)*(1.-.64*dot(offset,offset)),vec3(.033),ink);
    }
    return lit*uStudioLight;
  }
`;

// World-space fixture pools stay in the room. Rail shading uses table-local coordinates.
export const walkFurnitureFragment=/* glsl */`{
  // A broad reflection of the lit room on curved wood, brass and glass.
  vec3 wn = normalize(vWcWorldNormal);
  vec3 wv = normalize(vWcViewDir);
  float grazing = pow(1. - min(abs(dot(wn,wv)),1.), 3.);
  float band = smoothstep(.15,.65,reflect(-wv,wn).y);
  #ifdef WALK_PAPER
    // The three foiled paper designs have different line widths and borders.
    vec2 blur=max(fwidth(vPrint),vec2(.001));
    if(vPrint.x>1.5){
      float style=floor(vPrint.x*.5)-1.;
      vec2 q=vec2(abs(mod(vPrint.x,2.)-.5),vPrint.y);
      float stripe=1.-smoothstep(.042,.042+blur.y,abs(q.y-(style==1.?.61:.38)));
      float margin=1.-smoothstep(.145,.145+blur.x,q.x);
      float line=1.-smoothstep(.014,.014+blur.y,abs(q.y-.245));
      float seal=1.-smoothstep(.052,.052+blur.x,length(vec2(q.x,(q.y-.61)*.65)));
      gl_FragColor.rgb*=1.-min(.64,margin*(stripe*.54+line*.45)+seal*.31*float(style==1.));
    }
  #endif
  #if defined(USE_ENVMAP) && (defined(WALK_GLASS) || defined(WALK_BOTTLE))
    // Tall highlights from the row of pendants in front of the back bar.
    vec3 ray=reflect(-wv,wn);
    float along=round((abs(vWcWorldPos.z)-7.369)/.868);
    vec2 lamp=vec2(15.593,-7.369-clamp(along,0.,9.)*.868)-vWcWorldPos.xz;
    float alignment=clamp(dot(ray.xz,lamp)*inversesqrt(max(.0001,dot(ray.xz,ray.xz)*dot(lamp,lamp))),0.,1.);
    float glint=pow(alignment,92.)*(1.-abs(wn.y))*envMapIntensity;
  #endif
  #if defined(WALK_BOTTLE) && defined(USE_ENVMAP)
    float base=vWcWorldPos.y-(vWcWorldPos.y>1.82?1.835:1.485);
    gl_FragColor.rgb*=.53+.47*smoothstep(0.,.065,base);
    gl_FragColor.rgb+=vec3(1.,.77,.47)*(.34*glint+.07*grazing*envMapIntensity);
  #endif
  #if defined(WALK_GLASS) && defined(USE_ENVMAP)
    // Fresnel and the actual room reflection without a screen-space refraction pass.
    float f=.04+.96*pow(1.-min(abs(dot(wn,wv)),1.),5.);
    vec3 spec=walkRadiance(vWcWorldPos,envMap,envMapRotation*reflect(-wv,wn),.85).rgb*envMapIntensity;
    gl_FragColor.rgb=gl_FragColor.rgb*.24+spec*(1.15+2.5*f);
    gl_FragColor.a=clamp(.2+f*.76+.65*max(spec.r,max(spec.g,spec.b)),.2,.96);
    float rim=smoothstep(.48,.96,abs(wn.y));
    gl_FragColor.rgb+=vec3(1.,.88,.69)*(.52*glint+(.16*rim+.22*f)*envMapIntensity);
    gl_FragColor.a=min(.96,gl_FragColor.a+.24*glint+.2*rim);
  #endif
  vec3 bounce = min(vec3(1.),sqrt(max(vec3(0.),reflectedLight.indirectDiffuse + reflectedLight.directDiffuse))*4.);
  // Let the local environment provide the highlights instead of doubling
  // them with the old generic rim on every chair and tabletop.
  gl_FragColor.rgb += bounce * vec3(1.,.89,.8) * (.009 + .105*grazing + .03*band)*(uLocalReflections?.54:1.);
  #if defined(USE_ENVMAP) && !defined(WALK_GLASS)
    if(uLocalReflections)gl_FragColor.rgb+=reflectedLight.indirectSpecular*1.35;
  #endif
  float poker = 1.-smoothstep(1.7,2.75,length(vWcWorldPos.xz-vec2(5.655,-6.152)));
  float billiards = 1.-smoothstep(1.7,2.45,length(vWcWorldPos.xz-vec2(16.088,-18.962)));
  gl_FragColor.rgb *= mix(vec3(1.),vec3(.39,.25,.24),poker);
  gl_FragColor.rgb *= mix(vec3(1.),vec3(.44,.62,.76),billiards);
  #if defined(WALK_LEATHER) && defined(USE_ENVMAP)
    // Broaden the chandelier reflection vertically on the rolled leather.
    // The horizontal direction follows the fixture, even after a layout edit.
    vec2 toLight=vec2(5.655,-6.152)-vWcWorldPos.xz;
    vec2 ray=reflect(-wv,wn).xz;
    float align=dot(ray,toLight)*inversesqrt(max(.0001,dot(ray,ray)*dot(toLight,toLight)));
    float sheen=pow(clamp(align,0.,1.),8.)*(1.-abs(wn.y));
    gl_FragColor.rgb+=poker*envMapIntensity*(vec3(.115,.049,.013)*sheen
      +vec3(.013,.009,.007)*(.4+grazing));
  #endif
  #ifdef WALK_TOP
    if(vTop.z<2. && wn.y>.8){
      vec2 offset=vTop.xy-vec2(vTop.z,0.);
      float vase=length(offset);
      float lamp=length(offset-vec2(.239,-.125));
      float coaster=length(abs(vTop.xy-vec2(.01,0.))-vec2(.74,.28));
      float contact=.5*(1.-smoothstep(.043,.093,vase))
        +.39*(1.-smoothstep(.05,.087,lamp))+.19*(1.-smoothstep(.04,.097,coaster));
      gl_FragColor.rgb*=1.-contact-.1*(1.-smoothstep(.05,.21,vase));
    }
  #endif
  #ifdef WALK_CLOTH
    #if WALK_CLOTH == 2
      vec2 rail=abs(vCloth)/vec2(1.23,.63);
      float edge=max(rail.x,rail.y);
      gl_FragColor.rgb*=vec3(.38,.82,.87)*(1.06-.62*pow(min(edge,1.),3.));
    #else
      float edge=length(vCloth/vec2(.98,.43));
      float felt=dot(gl_FragColor.rgb,vec3(.32,.46,.22));
      vec3 feltTint=mix(vec3(1.32,.85,.56),vec3(.82,.86,1.08),smoothstep(-.65,.65,vCloth.x));
      gl_FragColor.rgb=(felt+.018)*feltTint*(1.16-.38*smoothstep(.38,1.,edge));
    #endif
    gl_FragColor.rgb*=.95+.1*wcValueNoise(vec3(vCloth*120.,0.));
  #else
    gl_FragColor.rgb*=mix(vec3(1.),vec3(.32,.16,.17),billiards);
    vec3 reflected=reflect(-wv,wn);
    float streak=pow(max(0.,dot(reflected,normalize(vec3(-.55,.39,.74)))),14.);
    gl_FragColor.rgb+=poker*vec3(.24,.093,.017)*(pow(band,4.)*grazing+.72*streak);
  #endif
}
#include <tonemapping_fragment>`;
