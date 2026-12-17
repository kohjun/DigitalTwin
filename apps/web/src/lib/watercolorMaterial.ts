"use client";
import { walkColor, walkUniforms, walkFragment, walkFurnitureFragment } from "./walkSurface";
import { localUniforms, reflectionGLSL } from "./walkReflections";

/**
 * 60 FPS 건축 수채화(Architectural Ink & Wash) 셰이더 및 펜화 윤곽선 유틸리티.
 *
 * - 후처리(N8AO/Bloom/MSAA) 없이 단일 포워드 패스만으로 유럽 카페 건축 투시도 미학을 구현합니다.
 * - 팔레트: 크림 수채화지(#F6EFE4 / #F4F0E8), 원목·테라코타·올리브 워시, 맑은 슬레이트 블루(#7C8EA8)·따뜻한 세피아 그림자,
 *   절제된 먹색/세피아 건축 펜 선(#2F3540).
 * - 세 가지 메시에 일관되게 적용됩니다:
 *   1) `createBakedWatercolorMaterial`: `room_static.glb`의 기존 Cycles 라이트맵(UV1)을 수채화 농담으로 리매핑
 *   2) `patchWatercolorMaterial`: 프로시저럴 가구, 아바타(`InstancedMesh`), 외부 TurboSquid/Blender GLB 재질 패치
 *   3) `createMergedInkEdges`: 벽·기둥·가구 크리즈 모서리(28~32°)를 단일 드로우콜 `LineSegments`로 병합
 */

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export const WC_PALETTE = {
  paperBg: "#F4F0E8",
  paperCream: "#F6EFE4",
  paperHighlight: "#FBF7EF",
  shadowSlate: "#7C8EA8",
  shadowSepia: "#8E7A66",
  inkLine: "#2F3540",
  inkSoft: "#4B4742",
  woodOak: "#C9A173",
  woodWalnut: "#9F744F",
  terracotta: "#C77554",
  olive: "#7E8E6E",
  sage: "#93A387",
  plaster: "#EDE5D6",
  brass: "#C99F5E",
  slateBlue: "#5D7A99",
} as const;

export interface WatercolorPatchOptions {
  /** 외곽 물감 고임(Fresnel pigment pooling) 세기 (0 ~ 0.6) */
  poolStrength?: number;
  /** 인물·오브젝트 실루엣 미세 펜 윤곽 세기 (0 ~ 0.65, InstancedMesh 아바타에 효과적) */
  inkRim?: number;
  /** 수채화 번짐/과립 노이즈 세기 (0 ~ 0.25) */
  washNoise?: number;
  /** 그림자 색감의 슬레이트 블루/세피아 혼합 비율 */
  shadowTintMix?: number;
  /** 발광 포인트를 수채화 마커처럼 부드럽게 유지할지 여부 */
  preserveEmissive?: boolean;
  /** Keep the generated room's direct lighting and surface relief under the wash. */
  architectural?: boolean;
  walk?: boolean;
}

// Non-serializable shader callbacks stay in the application. An issued GLB
// stores just the numeric parameters needed by the versioned paint recipe.
export const issuedPaint = new WeakMap<THREE.Material, WatercolorPatchOptions>();

const NOISE_GLSL = /* glsl */ `
float wcHash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float wcValueNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = wcHash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = wcHash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = wcHash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = wcHash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = wcHash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = wcHash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = wcHash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = wcHash31(i + vec3(1.0, 1.0, 1.0));
  return mix(
    mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
    mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
    f.z
  );
}

float wcWashNoise(vec3 p) {
  float a = wcValueNoise(p * 1.45);
  float b = wcValueNoise(p * 3.8 + vec3(7.1, 3.3, 5.7));
  float c = wcValueNoise(p * 11.5 + vec3(1.9, 8.4, 2.2));
  return a * 0.56 + b * 0.30 + c * 0.14;
}
`;

/**
 * `MeshStandardMaterial`에 건축 수채화 워시·프레넬 물감 고임·슬레이트/세피아 그림자·미세 번짐 노이즈를
 * `onBeforeCompile`로 일괄 패치합니다.
 * - `InstancedMesh`(아바타), 프로시저럴 가구, 외부 TurboSquid/Blender GLB 모두 100% 호환됩니다.
 */
export function patchWatercolorMaterial<T extends THREE.MeshStandardMaterial>(
  material: T, options: WatercolorPatchOptions = {},
): T {
  return patchWatercolorV1(material,options);
}

// Keep this recipe readable for existing editions if the editor style changes.
export function patchWatercolorV1<T extends THREE.MeshStandardMaterial>(
  material: T,
  options: WatercolorPatchOptions = {},
): T {
  const walk=!!options.walk;
  const poolStrength = options.poolStrength ?? 0.24;
  const inkRim = options.inkRim ?? 0.0;
  const washNoise = options.washNoise ?? 0.12;
  const shadowTintMix = options.shadowTintMix ?? 0.44;
  const preserveEmissive = options.preserveEmissive ?? true;
  issuedPaint.set(material,{walk,poolStrength,inkRim,washNoise,shadowTintMix,preserveEmissive,
    architectural:!!options.architectural});

  // 플라스틱 광택 제거 — 무광 수채화지 질감으로 정규화
  if(!walk) material.roughness = Math.max(0.84, material.roughness ?? 0.9);
  if(!walk) material.metalness = Math.min(0.08, material.metalness ?? 0.04);

  const cacheKey = `wc-std-v1-${walk}-${poolStrength.toFixed(2)}-${inkRim.toFixed(2)}-${washNoise.toFixed(2)}-${shadowTintMix.toFixed(2)}-${preserveEmissive ? 1 : 0}`;
  material.customProgramCacheKey = () => options.architectural ? cacheKey+"-room" : cacheKey;

  material.onBeforeCompile = (shader,renderer) => {
    if(walk){
      Object.assign(shader.uniforms,localUniforms(renderer));
      const ibl=THREE.ShaderChunk.envmap_physical_pars_fragment.replaceAll(
        "textureLod( envMap,", "walkRadiance( vWcWorldPos, envMap,");
      shader.fragmentShader=shader.fragmentShader.replace("#include <envmap_physical_pars_fragment>",ibl);
    }
    shader.uniforms.uWcPaper = { value: new THREE.Color(WC_PALETTE.paperCream) };
    shader.uniforms.uWcShadowCool = { value: new THREE.Color(WC_PALETTE.shadowSlate) };
    shader.uniforms.uWcShadowWarm = { value: new THREE.Color(WC_PALETTE.shadowSepia) };
    shader.uniforms.uWcInk = { value: new THREE.Color(WC_PALETTE.inkLine) };
    shader.uniforms.uWcPool = { value: poolStrength };
    shader.uniforms.uWcInkRim = { value: inkRim };
    shader.uniforms.uWcNoise = { value: washNoise };
    shader.uniforms.uWcShadowMix = { value: shadowTintMix };

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
#ifdef WALK_CLOTH
attribute vec3 walkLocal;
varying vec2 vCloth;
#endif
#ifdef WALK_TOP
attribute vec3 walkTop;
varying vec3 vTop;
#endif
#ifdef WALK_PAPER
varying vec2 vPrint;
#endif
varying vec3 vWcWorldPos;
varying vec3 vWcWorldNormal;
varying vec3 vWcViewDir;`,
      )
      .replace(
        "#include <project_vertex>",
        `#include <project_vertex>
#ifdef WALK_CLOTH
  vCloth = walkLocal.xz;
#endif
#ifdef WALK_TOP
  vTop = walkTop;
#endif
#ifdef WALK_PAPER
  vPrint = uv;
#endif
vec4 wcWp = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  wcWp = instanceMatrix * wcWp;
#endif
wcWp = modelMatrix * wcWp;
vWcWorldPos = wcWp.xyz;
vec3 wcWn = objectNormal;
#ifdef USE_INSTANCING
  wcWn = mat3( instanceMatrix ) * wcWn;
#endif
vWcWorldNormal = normalize( mat3( modelMatrix ) * wcWn );
vWcViewDir = normalize( cameraPosition - wcWp.xyz );`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform vec3 uWcPaper;
uniform vec3 uWcShadowCool;
uniform vec3 uWcShadowWarm;
uniform vec3 uWcInk;
uniform float uWcPool;
uniform float uWcInkRim;
uniform float uWcNoise;
uniform float uWcShadowMix;
#ifdef WALK_PAPER
varying vec2 vPrint;
#endif
#ifdef WALK_TOP
varying vec3 vTop;
#endif
#ifdef WALK_CLOTH
varying vec2 vCloth;
#endif
varying vec3 vWcWorldPos;
varying vec3 vWcWorldNormal;
varying vec3 vWcViewDir;
${walk ? reflectionGLSL : ""}
${NOISE_GLSL}`,
      )
      .replace(
        "#include <tonemapping_fragment>",
        walk ? walkFurnitureFragment : `{
  vec3 wcN = normalize( vWcWorldNormal );
  vec3 wcV = normalize( vWcViewDir );
  float wcNoise = wcWashNoise( vWcWorldPos );
  float wcNdV = clamp( abs( dot( wcN, wcV ) ), 0.0, 1.0 );
  float wcFresnel = pow( 1.0 - wcNdV, 2.0 );

  // 수신 조도를 부드러운 수채화 명암 단계로 리매핑
  vec3 wcBase = diffuseColor.rgb;
  float wcBaseLuma = max( dot( wcBase, vec3( 0.299, 0.587, 0.114 ) ), 0.05 );
  float wcLitLuma = dot( gl_FragColor.rgb, vec3( 0.299, 0.587, 0.114 ) );
  float wcShade = clamp( wcLitLuma / wcBaseLuma, 0.0, 1.65 );
  float wcWash = smoothstep( 0.14, 1.08, wcShade + ( wcNoise - 0.5 ) * uWcNoise * 1.6 );

  // 유럽 카페 건축 투시도: 밝은 면은 크림 수채화지, 그림자는 슬레이트 블루 + 따뜻한 세피아
  vec3 wcShadowTone = mix( uWcShadowCool, uWcShadowWarm, 0.34 );
  vec3 wcDarkWash = mix( wcBase * 0.72, wcBase * wcShadowTone * 1.18, uWcShadowMix );
  vec3 wcLightWash = mix( wcBase * 1.06, uWcPaper, 0.24 );
  vec3 wcColor = mix( wcDarkWash, wcLightWash, wcWash );
  ${options.architectural ? "wcColor = mix(wcColor, gl_FragColor.rgb, 0.54);" : ""}

  // 미세 수채화 물감 번짐·종이 과립
  wcColor *= 1.0 + ( wcNoise - 0.5 ) * uWcNoise;

  // Fresnel 물감 고임(Pigment Pooling): 가장자리로 갈수록 안료가 살짝 진해짐
  float wcPool = wcFresnel * uWcPool * ( 0.75 + 0.5 * wcNoise );
  wcColor = mix( wcColor, wcColor * 0.68, clamp( wcPool, 0.0, 0.45 ) );

  // 아바타·소품용 미세 펜 윤곽 실루엣(드로우콜 0 추가!)
  if ( uWcInkRim > 0.001 ) {
    float wcContour = smoothstep( 0.54, 0.84, wcFresnel ) * uWcInkRim;
    wcColor = mix( wcColor, uWcInk, wcContour );
  }

  ${
    preserveEmissive
      ? `float wcEmit = clamp( dot( totalEmissiveRadiance, vec3( 0.333 ) ), 0.0, 1.0 );
  gl_FragColor.rgb = mix( wcColor, gl_FragColor.rgb, wcEmit * 0.65 );`
      : `gl_FragColor.rgb = wcColor;`
  }
}
#include <tonemapping_fragment>`,
      );
  };

  material.needsUpdate = true;
  return material;
}

export function createWatercolorStandardMaterial(
  params: THREE.MeshStandardMaterialParameters,
  wcOptions?: WatercolorPatchOptions,
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    roughness: 0.9,
    metalness: 0.04,
    ...params,
  });
  return patchWatercolorMaterial(mat, wcOptions);
}

/**
 * `room_static.glb` 정적 건축 공간 전용 수채화 셰이더 머티리얼.
 * - 기존 Blender Cycles 라이트맵(UV1)의 빛 번짐·구석 음영을 그대로 읽되,
 *   어두운 펍 톤 대신 [밝은 크림 수채화지(#F6EFE4) → 연한 원목/플라스터 웜 워시 → 맑은 슬레이트 블루(#7C8EA8)·세피아 그림자]로
 *   실시간 리매핑합니다.
 */
export function createBakedWatercolorMaterial(options: {
  scans?:import("./walkScans").WalkScans;
  editable?: boolean;
  walkSource?: THREE.MeshStandardMaterial;
  category: "floor" | "shell" | "fixture" | "lamp";
  lightMap: THREE.Texture | null;
  lightMapIntensity?: number;
  baseColor?: THREE.Color;
}): THREE.ShaderMaterial {
  const { category, lightMap, lightMapIntensity = 1.0 } = options;

  // 유럽 카페 건축 투시도 카테고리별 수채화 기본 안료
  const tintHex =
    category === "floor"
      ? "#DFCBB0" // 따뜻한 연오크 우드·테라조 워시 바닥
      : category === "shell"
        ? "#EDE5D7" // 크림 라임 플라스터 벽면
        : category === "fixture"
          ? "#C89D72" // 원목 기둥·바 셸·테라코타 건축 구조
          : "#E8C382"; // 브라스 조명 기구

  const baseTint = new THREE.Color(tintHex);
  if (options.baseColor) {
    // 원본 재질의 색감 성격을 15%만 은은히 보존하되 밝고 맑은 수채화 톤 유지
    const lifted = options.baseColor.clone().lerp(new THREE.Color(WC_PALETTE.paperCream), 0.72);
    baseTint.lerp(lifted, 0.2);
  }

  const source=options.walkSource;
  if(source)baseTint.copy(walkColor(source.name,source.color));
  return new THREE.ShaderMaterial({
    name: `wc_baked_${category}`,
    defines: options.editable ? { WC_EDITABLE: 1 } : {},
    uniforms: {
      ...(source ? walkUniforms(source,options.scans) : {}),
      ...(options.editable ? {
        uStudioLight: { value: new THREE.Color(1,1,1) },
        uStudioAccent: { value: 1 },
        uFinish: { value: 0 },
      } : {}),
      uBaseColor: { value: baseTint },
      uPaperColor: { value: new THREE.Color(WC_PALETTE.paperCream) },
      uWarmWash: { value: new THREE.Color(category === "floor" ? "#D6B58E" : "#DFC5A6") },
      uShadowCool: { value: new THREE.Color(WC_PALETTE.shadowSlate) },
      uShadowSepia: { value: new THREE.Color(WC_PALETTE.shadowSepia) },
      uInkColor: { value: new THREE.Color(WC_PALETTE.inkLine) },
      uLightMap: { value: lightMap },
      uHasLightMap: { value: lightMap ? 1.0 : 0.0 },
      uLmScale: { value: lightMapIntensity },
      uSunDir: { value: new THREE.Vector3(0.52, 0.78, 0.36).normalize() },
      uPoolStrength: { value: category === "shell" ? 0.22 : 0.28 },
      uNoiseStrength: { value: category === "floor" ? 0.14 : 0.11 },
      uIsFloor: { value: category === "floor" ? 1.0 : 0.0 },
    },
    vertexShader: /* glsl */ `
      attribute vec2 uv1;
      varying vec2 vStoneUv;
      varying vec2 vUv1;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vViewDir;

      void main() {
        vUv1 = uv1;
        vStoneUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uBaseColor;
      uniform vec3 uPaperColor;
      uniform vec3 uWarmWash;
      uniform vec3 uShadowCool;
      uniform vec3 uShadowSepia;
      uniform vec3 uInkColor;
      uniform sampler2D uLightMap;
      uniform float uHasLightMap;
      uniform float uLmScale;
      uniform vec3 uSunDir;
      uniform float uPoolStrength;
      uniform float uNoiseStrength;
      uniform float uIsFloor;
      #ifdef WC_EDITABLE
        uniform vec3 uStudioLight;
        uniform float uStudioAccent;
        uniform float uFinish;
      #endif

      varying vec2 vUv1;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vViewDir;

      ${NOISE_GLSL}
      ${source ? reflectionGLSL+walkFragment : ""}

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(vViewDir);
        float n = wcWashNoise(vWorldPos);
        float ndl = clamp(dot(N, uSunDir) * 0.5 + 0.5, 0.0, 1.0);

        // 기존 Cycles 라이트맵의 공간 간접광·조명 웅덩이·구석 그림자 추출
        float lmLuma = ndl;
        float lmWarmth = 0.5;
        if (uHasLightMap > 0.5) {
          vec3 lm = texture2D(uLightMap, vUv1).rgb * uLmScale;
          float raw = dot(lm, vec3(0.299, 0.587, 0.114));
          // 어두운 펍 라이트맵을 맑고 밝은 수채화 감마 곡선으로 리매핑
          float lifted = pow(clamp(raw * 1.65, 0.0, 1.0), 0.54);
          lmLuma = mix(ndl, lifted, 0.68);
          lmWarmth = clamp((lm.r - lm.b) * 2.2 + 0.5, 0.0, 1.0);
        }

        // 수채화 번짐 경계 흔들림
        float tone = clamp(lmLuma + (n - 0.5) * 0.13, 0.0, 1.0);

        // 3단 수채화 농담: 슬레이트 블루·세피아 그림자 → 연한 웜 워시 → 크림 수채화지
        vec3 shadowCol = mix(uShadowCool, uShadowSepia, 0.36);
        vec3 darkWash = mix(uBaseColor * 0.78, uBaseColor * shadowCol * 1.15, 0.62);
        vec3 midWash = mix(uBaseColor, uWarmWash, 0.35 + lmWarmth * 0.2);
        vec3 lightWash = mix(uBaseColor, uPaperColor, 0.52);

        vec3 col = mix(darkWash, midWash, smoothstep(0.12, 0.52, tone));
        col = mix(col, lightWash, smoothstep(0.52, 0.90, tone));

        // 바닥에 아주 은은한 유럽 카페 우드 플랭크/타일 수채 붓터치 결
        if (uIsFloor > 0.5) {
          float plank = sin(vWorldPos.x * 7.5 + n * 1.4) * 0.5 + 0.5;
          float joint = smoothstep(0.94, 0.995, plank) * 0.045;
          col *= 1.0 - joint;
        }

        // 수채화 안료 과립 & 종이 요철
        col *= 1.0 + (n - 0.5) * uNoiseStrength;

        // Fresnel 물감 고임 (외곽·벽 모서리 근처 안료가 자연스럽게 모임)
        float fresnel = pow(1.0 - clamp(abs(dot(N, V)), 0.0, 1.0), 2.1);
        float pool = fresnel * uPoolStrength * (0.75 + 0.5 * n);
        col = mix(col, mix(col * 0.74, uInkColor, 0.16), clamp(pool, 0.0, 0.42));

        // NeutralToneMapping과의 일관성을 위해 감마 안전 출력
        #ifdef WC_EDITABLE
          // Only the design preview has material overrides. Keep the baked
          // shadows and edge pigment instead of painting a flat colour overlay.
          if (uFinish > 0.5) {
            col = mix(col, uBaseColor * (0.54 + 0.58 * tone), 0.68);
            if (uFinish > 1.5) {
              vec2 uv = vWorldPos.xz;
              if (uFinish < 2.5) {
                float board = floor(uv.x * 4.0);
                float streak = wcValueNoise(vec3(uv.x * 65.0, board, uv.y * 2.0));
                col *= 0.91 + 0.13 * streak + 0.08 * fract(board * 0.618);
              } else {
                col *= 0.88 + 0.22 * wcValueNoise(vWorldPos * 3.5) + 0.08 * n;
              }
            }
          }
          col *= uStudioLight * (1.0 + (uStudioAccent - 1.0) * tone * tone * 0.35);
        #endif
        ${source ? "col = walkSurface(vWorldPos,N,V);" : ""}
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side: THREE.FrontSide,
  });
}

/**
 * 한 오브젝트 트리(정적 룸 / 가구 / 외부 GLB)의 모든 메시 크리즈 모서리(`thresholdDeg = 30°`)를
 * **단일 `LineSegments` 드로우콜**로 병합해 건축 펜화 윤곽선을 생성합니다.
 */
export function createMergedInkEdges(
  root: THREE.Object3D,
  options: {
    thresholdDeg?: number;
    color?: string;
    opacity?: number;
    exclude?: Set<THREE.Object3D>;
    layer?: number;
  } = {},
): THREE.LineSegments | null {
  const {
    thresholdDeg = 30,
    color = WC_PALETTE.inkLine,
    opacity = 0.52,
    exclude,
    layer,
  } = options;

  root.updateMatrixWorld(true);
  const invRoot = root.matrixWorld.clone().invert();
  const relMatrix = new THREE.Matrix4();
  const edgeGeoms: THREE.BufferGeometry[] = [];

  root.traverse((obj) => {
    if (exclude?.has(obj)) return;
    // 숨김 조상 아래의 천장 등은 제외
    for (let p: THREE.Object3D | null = obj; p && p !== root; p = p.parent) {
      if (!p.visible || exclude?.has(p)) return;
    }
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    if (mesh.userData?.skipInkEdges) return;
    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    if (mat && mat.transparent && mat.opacity < 0.2) return;

    const edges = new THREE.EdgesGeometry(mesh.geometry, thresholdDeg);
    if (edges.attributes.position && edges.attributes.position.count > 0) {
      relMatrix.multiplyMatrices(invRoot, mesh.matrixWorld);
      edges.applyMatrix4(relMatrix);
      edgeGeoms.push(edges);
    } else {
      edges.dispose();
    }
  });

  if (edgeGeoms.length === 0) return null;
  const merged = edgeGeoms.length === 1 ? edgeGeoms[0] : mergeGeometries(edgeGeoms, false);
  for (const g of edgeGeoms) if (g !== merged) g.dispose();
  if (!merged) return null;

  const lineMat = new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
  });
  const segs = new THREE.LineSegments(merged, lineMat);
  segs.name = "wc_ink_edges";
  segs.raycast = () => {};
  segs.renderOrder = 2;
  if (layer !== undefined) segs.layers.set(layer);
  return segs;
}

/**
 * 임의의 3D 오브젝트(외부 TurboSquid/Blender GLB 포함)에
 * 건축 수채화 셰이더 오버라이드 + 30° 펜 윤곽선을 일괄 적용합니다.
 */
export function applyWatercolorToObject(
  root: THREE.Object3D,
  options: {
    tint?: string | null;
    opacity?: number;
    edgeThresholdDeg?: number;
    edgeOpacity?: number;
    wcOptions?: WatercolorPatchOptions;
    layer?: number;
  } = {},
): { dispose: () => void } {
  const {
    tint,
    opacity = 1,
    edgeThresholdDeg = 30,
    edgeOpacity = 0.55,
    wcOptions,
    layer,
  } = options;

  const createdMaterials: THREE.Material[] = [];
  const originals = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (layer !== undefined) mesh.layers.set(layer);
    mesh.castShadow = opacity > 0.85;
    mesh.receiveShadow = true;

    const convert = (m: THREE.Material): THREE.Material => {
      const src = m as THREE.MeshStandardMaterial;
      const cloned = src.isMeshStandardMaterial
        ? src.clone()
        : new THREE.MeshStandardMaterial({
            color: (m as THREE.MeshBasicMaterial).color ?? new THREE.Color(WC_PALETTE.woodOak),
          });
      if (tint) cloned.color.lerp(new THREE.Color(tint), 0.35);
      // 어두운 외부 모델 텍스처도 수채화지에 잘 녹도록 살짝 명도 리프트
      if(!wcOptions?.walk) cloned.color.lerp(new THREE.Color(WC_PALETTE.paperCream), 0.14);
      if (opacity < 1) {
        cloned.transparent = true;
        cloned.opacity = opacity;
      }
      patchWatercolorMaterial(cloned, wcOptions);
      createdMaterials.push(cloned);
      return cloned;
    };

    originals.set(mesh, mesh.material);
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(convert) : convert(mesh.material);
  });

  const inkEdges = createMergedInkEdges(root, {
    thresholdDeg: edgeThresholdDeg,
    opacity: edgeOpacity * opacity,
    layer,
  });
  if (inkEdges) root.add(inkEdges);

  return {
    dispose: () => {
      if (inkEdges) {
        root.remove(inkEdges);
        inkEdges.geometry.dispose();
        (inkEdges.material as THREE.Material).dispose();
      }
      for (const [mesh, original] of originals) mesh.material = original;
      for (const m of createdMaterials) m.dispose();
    },
  };
}
