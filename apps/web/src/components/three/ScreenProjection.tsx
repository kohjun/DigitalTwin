"use client";

import { Html } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { LayoutObject, RectFootprint } from "@/lib/api";
import { parseScreenVideo } from "@/lib/screenVideo";
import { screenPanel } from "./PropModels";

export type ScreenPlayback = { playingScreenId?: string | null; onStopScreen?: () => void };

type Media = NonNullable<ReturnType<typeof parseScreenVideo>>;

function Player({ media, title, stop }: { media: Media; title: string; stop?: () => void }) {
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    // Html이 캔버스에 붙기 전에 iframe을 만들면 재부착 시 외부 요청이 중복된다.
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  const video = useRef<HTMLVideoElement>(null);
  useLayoutEffect(() => {
    const player = video.current;
    if (!player) return;
    player.src = media.src;
    return () => {
      // 분리된 DOM 노드가 화면 밖에서 소리나 다운로드를 계속하지 않게 한다.
      player.pause();
      player.removeAttribute("src");
      player.load();
    };
  }, [media.src, failed, ready]);
  if (!ready) return null;
  if (failed) return (
    <div role="alert" style={{ color: "white", textAlign: "center", fontSize: 24 }}>
      <p>영상을 재생할 수 없습니다. 링크와 파일 형식을 확인하세요.</p>
      <button type="button" onClick={() => setFailed(false)}>다시 시도</button>
      {stop && <button type="button" onClick={stop}>닫기</button>}
    </div>
  );
  const common = { width: 640, height: 360, style: { display: "block", border: 0 } };
  return media.kind === "youtube"
    ? <iframe {...common} src={media.src} title={title} allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
        allowFullScreen referrerPolicy="strict-origin-when-cross-origin" />
    : <video {...common} ref={video} aria-label={title} controls muted autoPlay playsInline onError={() => setFailed(true)} />;
}

/** 스크린의 로컬 +Z가 앞면이다. 부모가 도면 좌표와 바닥 높이, 회전을 적용한다. */
export function ScreenProjection({ item, footprint, focus = false, onStopScreen }: {
  item: LayoutObject; footprint: RectFootprint; focus?: boolean; onStopScreen?: () => void;
}) {
  const media = item.video_url && parseScreenVideo(item.video_url);
  if (!media || (item.type !== "screen" && item.model_preset !== "screen")) return null;
  const panel = screenPanel(footprint.size[0], footprint.size[1], item.height_m);
  return <Projection panel={panel} focus={focus}>
    <Player key={media.src} media={media} title={item.label + " 영상"} stop={onStopScreen} />
  </Projection>;
}

function Projection({ panel, focus, children }: {
  panel: ReturnType<typeof screenPanel>; focus: boolean; children: React.ReactNode;
}) {
  const anchor = useRef<THREE.Group>(null);
  const surface = useRef<HTMLDivElement>(null);
  const camera = useThree(s => s.camera);
  const controls = useThree(s => s.controls) as unknown as { target: THREE.Vector3; update: () => void } | null;
  const { width, height } = panel;
  const unitsPerPixel = Math.min(width / 640, height / 360);
  const probe = useMemo(() => ({
    ray: new THREE.Raycaster(), center: new THREE.Vector3(), normal: new THREE.Vector3(),
    matrix: new THREE.Matrix4(), local: new THREE.Matrix4(),
    direction: new THREE.Vector3(), meshes: [] as THREE.Mesh[], next: 0,
  }), []);

  useLayoutEffect(() => {
    if (!focus || !controls?.target || !anchor.current || !(camera instanceof THREE.PerspectiveCamera)) return;
    const previous = camera.position.clone();
    const target = controls.target.clone();
    const center = anchor.current.getWorldPosition(new THREE.Vector3());
    const front = anchor.current.getWorldDirection(new THREE.Vector3());
    const halfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const distance = Math.max(width / camera.aspect, height) / (1.42 * halfFov);
    controls.target.copy(center);
    camera.position.copy(center).addScaledVector(front, distance);
    camera.position.y += distance * 0.06;
    controls.update();
    return () => {
      camera.position.copy(previous);
      controls.target.copy(target);
      controls.update();
    };
  }, [camera, controls, focus, width, height]);

  // 편집 가구와 실내 벽은 서로 다른 레이어에 있다. 포인터용 레이캐스터는 건드리지 않는다.
  useFrame(({ scene, size }) => {
    const node = anchor.current;
    if (!node || !surface.current) return;
    // 화면 안의 DOM 픽셀 → 스크린 로컬 좌표 → 클립 좌표 → 캔버스 픽셀.
    // 중첩된 CSS 원근 변환은 일부 Chromium 영상 레이어에서 위치가 어긋난다.
    node.updateWorldMatrix(true, false);
    camera.updateMatrixWorld();
    const { matrix, local } = probe;
    const x = size.width / 2, y = size.height / 2;
    local.set(unitsPerPixel, 0, 0, -width / 2, 0, -unitsPerPixel, 0, height / 2,
      0, 0, 1, 0, 0, 0, 0, 1);
    matrix.set(x, 0, 0, x, 0, -y, 0, y, 0, 0, 1, 0, 0, 0, 0, 1)
      .multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse).multiply(node.matrixWorld).multiply(local);
    const m = matrix.elements;
    m[2] = m[6] = m[14] = 0;
    m[10] = 1;
    surface.current.style.transform = "matrix3d(" + m.join(",") + ")";
    const now = performance.now();
    if (probe.next > now) return;
    probe.next = now + 80;
    const { center, normal, direction, ray, meshes } = probe;
    node.getWorldPosition(center);
    node.getWorldDirection(normal);
    direction.subVectors(center, camera.position);
    let hidden = normal.dot(direction) >= 0;
    if (!hidden) {
      ray.camera = camera;
      ray.far = direction.length() - 0.002;
      ray.set(camera.position, direction.normalize());
      ray.layers.mask = camera.layers.mask;
      meshes.length = 0;
      scene.traverseVisible(object => {
        if (object instanceof THREE.Mesh && !("isLineSegments2" in object)) meshes.push(object);
      });
      hidden = ray.intersectObjects(meshes, false).some(hit => {
        const material = (hit.object as THREE.Mesh).material;
        const face = Array.isArray(material) ? material[hit.face?.materialIndex ?? 0] : material;
        if (!face?.visible || face.opacity <= .5) return false;
        const planes = face.clippingPlanes;
        const clipped = (p: THREE.Plane) => p.distanceToPoint(hit.point) < 0;
        return !planes?.length || !(face.clipIntersection ? planes.every(clipped) : planes.some(clipped));
      });
    }
    surface.current.style.visibility = hidden ? "hidden" : "visible";
  });

  return (
    <group ref={anchor} position={[0, panel.y, panel.z + 0.012]}>
      <Html calculatePosition={() => [0, 0]} zIndexRange={[2, 1]} style={{ pointerEvents: "none" }}>
        <div ref={surface} data-projection="" style={{
          transformOrigin: "0 0", position: "absolute", left: 0, top: 0, visibility: "hidden",
          width: width / unitsPerPixel, height: height / unitsPerPixel,
          display: "grid", placeItems: "center", background: "#050608", pointerEvents: "auto",
        }} onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
          {children}
        </div>
      </Html>
    </group>
  );
}
