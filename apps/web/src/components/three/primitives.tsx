"use client";

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { FONT_STACK, token } from "@/lib/tokens";

export type FlatPolygon = { exterior: [number, number][]; holes?: [number, number][][] };

function toShape(polygon: FlatPolygon): THREE.Shape {
  const shape = new THREE.Shape(polygon.exterior.map(([x, y]) => new THREE.Vector2(x, y)));
  for (const hole of polygon.holes ?? []) {
    shape.holes.push(new THREE.Path(hole.map(([x, y]) => new THREE.Vector2(x, y))));
  }
  return shape;
}

/** 도메인 평면(XY)의 도형을 바닥에 눕히거나 높이만큼 세웁니다. */
export function Slab({
  polygon,
  height = 0,
  color,
  opacity = 1,
  lift = 0,
}: {
  polygon: FlatPolygon;
  height?: number;
  color: string;
  opacity?: number;
  lift?: number;
}) {
  const geometry = useMemo(() => {
    const shape = toShape(polygon);
    return height > 0
      ? new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false })
      : new THREE.ShapeGeometry(shape);
  }, [polygon, height]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  return (
    <mesh geometry={geometry} rotation={[-Math.PI / 2, 0, 0]} position={[0, lift, 0]}>
      <meshStandardMaterial color={color} transparent={opacity < 1} opacity={opacity} side={THREE.DoubleSide} />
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
