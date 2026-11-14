/**
 * 디자인 토큰(CSS 변수)을 three.js나 2D 캔버스에서 쓰기 위해 읽습니다.
 * 색 값은 styles/tokens.css에만 있고, 여기서는 이름만 다룹니다.
 */

const cache = new Map<string, string>();

export function token(name: string): string {
  const hit = cache.get(name);
  if (hit) return hit;
  if (typeof document === "undefined") return "";
  const value = getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
  if (value) cache.set(name, value);
  return value;
}

/** "#rrggbb" 또는 "rgb(…)"를 [r, g, b]로 바꿉니다. */
export function tokenRgb(name: string): [number, number, number] {
  const value = token(name);
  if (value.startsWith("#")) {
    const hex = value.length === 4 ? value.replace(/^#(.)(.)(.)$/, "#$1$1$2$2$3$3") : value;
    return [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16)];
  }
  const match = value.match(/\d+(\.\d+)?/g);
  return match ? [Number(match[0]), Number(match[1]), Number(match[2])] : [128, 128, 128];
}

export const DENSITY_TOKENS = ["density-1", "density-2", "density-3", "density-4", "density-5"] as const;
/** 혼잡 등급별 캔버스 면 불투명도 (DESIGN-SYSTEM.md 혼잡 밀도 표). */
export const DENSITY_OPACITY = [0.55, 0.65, 0.7, 0.8, 0.9] as const;

export const FONT_STACK = '"Pretendard Variable", Pretendard, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
