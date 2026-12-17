"use client";

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { Point } from "@/lib/api";
import { FONT_STACK, token } from "@/lib/tokens";
import { surfacePlane, type FloorSurface } from "@/components/walkthrough/collision";

export type FlatPolygon = { exterior: [number, number][]; holes?: [number, number][][] };

function toShape(polygon: FlatPolygon): THREE.Shape {
  const shape = new THREE.Shape(polygon.exterior.map(([x, y]) => new THREE.Vector2(x, y)));
  for (const hole of polygon.holes ?? []) {
    shape.holes.push(new THREE.Path(hole.map(([x, y]) => new THREE.Vector2(x, y))));
  }
  return shape;
}

export function polygonFurnitureGeometry(points: Point[], height: number) {
  const geometry = new THREE.ExtrudeGeometry(toShape({ exterior: points }), { depth: Math.max(.03, height), bevelEnabled: false });
  return geometry.rotateX(-Math.PI / 2);
}

/** 도메인 평면(XY)의 도형을 바닥에 눕히거나 높이만큼 세웁니다. */
export function Slab({
  polygon,
  height = 0,
  color,
  opacity = 1,
  lift = 0,
  surface,
  flat = false,
}: {
  polygon: FlatPolygon;
  height?: number;
  color: string;
  opacity?: number;
  lift?: number;
  surface?: FloorSurface;
  flat?: boolean;
}) {
  const geometry = useMemo(() => {
    if (surface?.survey) {
      const { points, faces } = surface.survey;
      const positions: number[] = [];
      const top = (i: number) => [points[i][0], points[i][1], points[i][2] - lift];
      const base = (i: number) => [points[i][0], points[i][1], 0];
      const outside = new Map<string, [number,number]>();
      for (const [i,j,k] of faces) {
        positions.push(...top(i),...top(j),...top(k),...base(k),...base(j),...base(i));
        for (const [a,b] of [[i,j],[j,k],[k,i]]) {
          if (!outside.delete(b+","+a)) outside.set(a+","+b,[a,b]);
        }
      }
      for (const [a,b] of outside.values()) positions.push(...base(a),...base(b),...top(b),...base(a),...top(b),...top(a));
      const mesh = new THREE.BufferGeometry();
      mesh.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions),3));
      mesh.computeVertexNormals();
      return mesh;
    }
    const shape = toShape(polygon);
    const mesh = height > 0
      ? new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false })
      : new THREE.ShapeGeometry(shape);
    if (surface?.slope) {
      const { a, b, c } = surfacePlane(surface);
      const positions = mesh.getAttribute("position");
      for (let i = 0; i < positions.count; i++) {
        if (positions.getZ(i) > 0) positions.setZ(i, a*positions.getX(i) + b*positions.getY(i) + c - lift);
      }
      mesh.computeVertexNormals();
    }
    return mesh;
  }, [polygon, height, lift, surface]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  return (
    <mesh geometry={geometry} rotation={[-Math.PI / 2, 0, 0]} position={[0, lift, 0]}>
      {flat ? <meshBasicMaterial color={color} transparent={opacity < 1} opacity={opacity} side={THREE.DoubleSide} toneMapped={false} />
        : <meshStandardMaterial color={color} transparent={opacity < 1} opacity={opacity} side={THREE.DoubleSide} />}
    </mesh>
  );
}

/** 시설 이름표. 깊이 검사를 꺼서 시설에 가려지지 않게 합니다. */
export function Label({ text, position, size = 0.62, tone = "dark" }: { text: string; position: [number, number, number]; size?: number; tone?: "dark" | "brand" }) {
  const { texture, aspect } = useMemo(() => {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("2D 캔버스를 만들 수 없습니다");
    const font = `600 44px ${FONT_STACK}`;
    context.font = font;
    canvas.width = Math.ceil(context.measureText(text).width) + 56;
    canvas.height = 76;
    context.font = font;
    context.globalAlpha = tone === "brand" ? 1 : 0.88;
    context.fillStyle = token(tone === "brand" ? "brand-600" : "gray-800");
    context.beginPath();
    context.roundRect(0, 0, canvas.width, canvas.height, 12);
    context.fill();
    context.globalAlpha = 1;
    context.fillStyle = token("gray-0");
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(text, canvas.width / 2, canvas.height / 2 + 2);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    return { texture: map, aspect: canvas.width / canvas.height };
  }, [text, tone]);
  useEffect(() => () => texture.dispose(), [texture]);

  return (
    <sprite position={position} scale={[aspect * size, size, 1]} renderOrder={10}>
      <spriteMaterial map={texture} depthTest={false} transparent />
    </sprite>
  );
}
