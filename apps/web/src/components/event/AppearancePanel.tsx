"use client";

import { Check, Palette, RotateCcw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { photoPalette } from "@/lib/photoPalette";
import type { LayoutDoc } from "@/lib/api";
import "./appearance-panel.css";

export type Appearance = NonNullable<LayoutDoc["appearance"]>;

const defaults: Appearance = {
  wall_color: "#F6EFE4", floor_color: "#D6C3A5", floor_finish: "oak",
  light: "day", exposure: 1, saturation: 1, contrast: 1,
};

const floors = [
  ["oak", "원목", "#BD9267"], ["stone", "석재", "#DBD7CE"],
  ["concrete", "콘크리트", "#A5A8A5"], ["grass", "잔디", "#789557"],
] as const;
const lights = [["day", "자연광"], ["warm", "따뜻한 빛"], ["evening", "저녁"]] as const;
const levels = [["exposure", "밝기", .5, 1.6], ["contrast", "명암", .6, 1.4], ["saturation", "채도", 0, 1.5]] as const;

const looks: {name:string; style:Appearance}[] = [
  {name:"밝은 갤러리",style:{wall_color:"#FAF8F1",floor_color:"#D7D6CF",floor_finish:"stone",light:"day",exposure:1.08,contrast:1.04,saturation:.92}},
  {name:"우드 라운지",style:{wall_color:"#F1E2CF",floor_color:"#B5845B",floor_finish:"oak",light:"warm",exposure:1.04,contrast:1.08,saturation:.96}},
  {name:"저녁 스튜디오",style:{wall_color:"#8C999F",floor_color:"#777572",floor_finish:"concrete",light:"evening",exposure:1.17,contrast:1.1,saturation:.87}},
];

export default function AppearancePanel({ value, baked, saving, comparing, compare, onChange, onSave, onCancel }: {
  comparing:boolean;
  compare:(show:boolean)=>void;
  value: Appearance | null;
  baked: boolean;
  saving: boolean;
  onChange: (next: Appearance | null) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [palette, setPalette] = useState<ReturnType<typeof photoPalette>>();
  const [reading, setReading] = useState(false);
  const [photoError, setPhotoError] = useState("");
  async function readPhoto(file: File) {
    setReading(true);
    setPhotoError("");
    setPalette(undefined);
    try {
      if (file.size > 20 * 1024 * 1024) throw new Error();
      const photo = await createImageBitmap(file, { resizeWidth: 96, resizeHeight: 96 });
      try {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 96;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error();
        ctx.drawImage(photo, 0, 0, 96, 96);
        setPalette(photoPalette(ctx.getImageData(0, 0, 96, 96).data, 96, 96));
      } finally { photo.close(); }
    } catch {
      setPhotoError("사진에서 색을 읽지 못했습니다. 20MB 이하의 불투명한 실내 사진을 골라 주세요.");
    } finally { setReading(false); }
  }
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  const draft = value ?? defaults;
  const change = (patch: Partial<Appearance>) => onChange({ ...draft, ...patch });
  return <form className="appearance-panel" aria-labelledby={id} onSubmit={event => {
    event.preventDefault();
    if (!saving && !comparing) onSave();
  }}>
    <header>
      <h2 id={id} ref={heading} tabIndex={-1}><Palette size={18} aria-hidden="true" /> 마감·조명</h2>
      <button type="button" className="finish-compare" aria-pressed={comparing} disabled={saving}
        onClick={()=>compare(!comparing)}>{comparing?"편집안 보기":"저장본 보기"}</button>
    </header>
    {comparing && <p className="finish-note" role="status">저장본을 보고 있습니다. 값을 바꾸면 편집안으로 돌아갑니다.</p>}
    <div className="appearance-scroll">
      {baked ? <p>이미 재질이 입혀진 공간은 벽과 바닥을 바꿀 수 없습니다.</p> : <>
        <fieldset disabled={saving}>
          <legend>마감과 조명 한 번에 맞추기</legend>
          <div className="finish-looks">{looks.map(({name,style})=>
            <button key={name} type="button" aria-pressed={!comparing&&!!value&&Object.entries(style).every(([k,v])=>value[k as keyof Appearance]===v)}
              onClick={()=>onChange({...style})}>
              <span style={{background:`linear-gradient(150deg,${style.wall_color} 50%,${style.floor_color} 50%)`}}/>{name}
            </button>)}</div>
        </fieldset>
        <details className="finish-reference">
          <summary>참고 사진에서 색 추천받기</summary>
          <p>사진 위쪽과 아래쪽의 대표색을 이 기기에서 찾습니다. 가구나 조명 색이 섞이면 직접 조정해 주세요.</p>
          <input aria-label="마감 참고 사진" type="file" disabled={reading || saving} accept="image/jpeg,image/png,image/webp"
            onChange={e=>{ const file=e.target.files?.[0]; if(file) void readPhoto(file); }}/>
          {reading && <p role="status">색을 찾는 중…</p>}
          {photoError && <p role="alert">{photoError}</p>}
          {palette && <button type="button" disabled={saving} onClick={()=>change(palette)}>
            <span style={{ background: palette.wall_color }}/>벽 <span style={{ background: palette.floor_color }}/>바닥 색 미리보기
          </button>}
        </details>
        <fieldset disabled={saving}>
          <legend>바닥 마감</legend>
          <div className="appearance-choices">
            {floors.map(([finish, name, color]) => <div key={finish}>
              <input type="radio" id={id + finish} name="floor_finish" checked={value?.floor_finish === finish}
                value={finish} onChange={() => change({ floor_finish: finish, floor_color: color })} />
              <label htmlFor={id + finish}><span className={"finish-" + finish} />{name}</label>
            </div>)}
          </div>
        </fieldset>
        <div className="appearance-colors">
          {([["wall_color", "벽 색상"], ["floor_color", "바닥 색상"]] as const).map(([key, name]) =>
            <label key={key} htmlFor={id + key}>{name}
              <input type="color" id={id + key} name={key} disabled={saving} value={draft[key]}
                onChange={event => change({ [key]: event.target.value })} />
            </label>)}
        </div>
      </>}
      <fieldset disabled={saving}>
        <legend>조명</legend>
        <div className="appearance-choices">
          {lights.map(([light, name]) => <div key={light}>
            <input type="radio" id={id + light} name="light" checked={value?.light === light}
              value={light} onChange={() => change({ light })} />
            <label htmlFor={id + light}>{name}</label>
          </div>)}
        </div>
      </fieldset>
      <div className="appearance-levels">
        {levels.map(([key, name, min, max]) => {
          const percent = Math.round(draft[key] * 100) + "%";
          return <div key={key}>
            <label htmlFor={id + key}>{name}</label>
            <input id={id + key} name={key} type="range" min={min} max={max} step=".01" value={draft[key]}
              disabled={saving} aria-valuetext={percent} onChange={event => change({ [key]: event.target.valueAsNumber })} />
            <span>{percent}</span>
          </div>;
        })}
      </div>
    </div>
    <footer>
      <button type="button" onClick={() => onChange(null)} disabled={saving || !value}><RotateCcw size={16} aria-hidden="true" /> 초기화</button>
      <button type="button" onClick={onCancel} disabled={saving}>취소</button>
      <button type="submit" disabled={saving||comparing}><Check size={17} aria-hidden="true" /> {saving ? "저장 중" : "적용"}</button>
    </footer>
  </form>;
}
