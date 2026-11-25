/** 이동 키 상태. 텍스트 입력 중이거나 슬라이더에서 방향키를 쓸 때는 이동으로 받지 않습니다. */

const MOVE_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "ShiftLeft", "ShiftRight"]);

export const pressed = new Set<string>();

export function isTextTarget(target: EventTarget | null, code = ""): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.tagName !== "INPUT") return false;
  const type = (el as HTMLInputElement).type;
  if (type === "range") return code.startsWith("Arrow");
  return type !== "checkbox" && type !== "button";
}

export function attachKeyboard(): () => void {
  const down = (e: KeyboardEvent) => {
    if (!MOVE_KEYS.has(e.code) || isTextTarget(e.target, e.code)) return;
    pressed.add(e.code);
    if (e.code.startsWith("Arrow")) e.preventDefault();
  };
  const up = (e: KeyboardEvent) => pressed.delete(e.code);
  const clear = () => pressed.clear();
  window.addEventListener("keydown", down);
  window.addEventListener("keyup", up);
  window.addEventListener("blur", clear);
  return () => {
    window.removeEventListener("keydown", down);
    window.removeEventListener("keyup", up);
    window.removeEventListener("blur", clear);
    pressed.clear();
  };
}

export function axis(positive: string[], negative: string[]): number {
  return (positive.some((k) => pressed.has(k)) ? 1 : 0) - (negative.some((k) => pressed.has(k)) ? 1 : 0);
}
