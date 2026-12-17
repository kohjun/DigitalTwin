import type { PlacePreview } from "@/lib/api";
import "./place-evidence.css";

type Evidence = NonNullable<PlacePreview["evidence"]>;
type Coverage = NonNullable<Evidence["coverage"]>;
export type DecorPreset = NonNullable<Evidence["decor"]>[number];
export const decorNames:Record<DecorPreset,string> = {
  pendant_lamp:"펜던트 조명", framed_art:"액자", linen_curtain:"리넨 커튼",
  wall_sconce:"벽걸이 조명", woven_rug:"직조 러그",
};
const mediaNames = { plan:"도면", photo:"사진", video:"영상" };
const wallNames = { left:"왼쪽 벽", rear:"맞은편 벽", right:"오른쪽 벽" };
const outlines = { rectangle:"직사각형", l:"ㄱ자형", u:"ㄷ자형", other:"비정형" };

export function structureSummary(c:Coverage) {
  return [outlines[c.shape], `공간 ${c.rooms}곳`, c.connections && `연결 통로 ${c.connections}곳`,
    c.partitions && `칸막이 ${c.partitions}개`, c.columns && `기둥 ${c.columns}개`].filter(Boolean).join(" · ");
}

function coverageStatus(c:Coverage) {
  if(c.method==="plan") return "도면에 사진 위치를 맞추지 못해 바닥 전체가 사진 미확인 상태입니다.";
  if(c.method==="unregistered") return "사진 속 바닥의 위치를 특정할 수 없어 전체를 미확인으로 표시합니다.";
  if(c.visible_percent===0) return "사진에서 확인한 바닥이 없습니다.";
  if(c.visible_percent===100) return "모델의 바닥 전체를 사진에서 확인했습니다.";
  return `사진으로 확인한 바닥 ${c.visible_percent}% · 미확인 ${+(100-c.visible_percent).toFixed(2)}%`;
}

export function UnseenControl({ coverage, shown, onToggle }:{
  coverage:Coverage; shown:boolean; onToggle:(value:boolean)=>void;
}) {
  const available = coverage.visible_percent<100 && coverage.unseen.length>0;
  return <div className="place-unseen">
    {available && <label>
      <input type="checkbox" checked={shown} onChange={event=>onToggle(event.currentTarget.checked)}/>
      <i aria-hidden="true"/>사진 미확인 영역 표시
    </label>}
    <span>{coverageStatus(coverage)}</span>
  </div>;
}

const metres = (v:number) => +v.toFixed(2)+"m";

function cameraDistance([dx,dz]:[number,number], evidence:Evidence) {
  if (evidence.room_width_m && evidence.room_depth_m) {
    const distance = Math.hypot(dx*evidence.room_width_m, dz*evidence.room_depth_m);
    return " · 바닥 기준 약 "+metres(distance)+" 떨어짐";
  }
  const horizontal = Math.abs(dx)>=Math.abs(dz);
  const offset = horizontal ? dx : dz;
  const direction = horizontal ? (dx>0?"오른쪽":"왼쪽") : (dz>0?"앞쪽":"뒤쪽");
  return ` · ${direction}으로 실내 ${horizontal?"폭":"깊이"}의 약 ${Math.round(Math.abs(offset)*100)}% 이동`;
}

function CameraEvidence({evidence}:{evidence:Evidence}) {
  const cameras = evidence.cameras ?? [];
  if (!cameras.length) return <p>촬영 위치를 구분할 단서가 부족해 사진의 겹치는 부분만 맞췄습니다.</p>;
  return <div className="place-openings">
    <strong>기준 장면과 비교한 촬영 방향과 위치 · 추정</strong>
    <ul>{cameras.map(c=><li key={c.view}>
      장면 {c.view} · {Math.abs(c.yaw_deg)<.5 ? "정면" :
        (c.yaw_deg<0?"왼쪽 ":"오른쪽 ")+Math.round(Math.abs(c.yaw_deg))+"°"}
      {c.direction ? <> · 시차 {c.parallax_deg}° · 공통점 {c.matches}쌍
        {!!c.floor_matches && " 중 바닥 "+c.floor_matches+"쌍"}</> : " · 회전만 반영"}
      {c.floor_delta && cameraDistance(c.floor_delta, evidence)}
    </li>)}</ul>
    <p>{cameras.some(c=>c.assumed_lens) && "렌즈 정보가 없는 사진은 초점거리를 추정했습니다. "}
      {cameras.some(c=>c.direction) ? "시차로 카메라의 상대 위치를 추정했습니다. " : "사진만으로 촬영 지점 간 거리는 알 수 없습니다. "}
      {evidence.floor_aspect && "양쪽 벽과 맞은편 벽이 바닥과 만나는 선으로 공간 비율을 추정했습니다. "}
      {!!evidence.floor_contacts && `가구와 소품 ${evidence.floor_contacts}개의 위치를 바닥에 닿는 지점으로 계산했습니다.`}
    </p>
  </div>;
}

export function openingSummary(evidence:Evidence) {
  const openings = evidence.openings ?? [];
  const windows = openings.filter(o=>o.kind==="window").length;
  const doors = openings.length - windows;
  return [windows && `창문 ${windows}곳`, doors && `문 ${doors}곳`].filter(Boolean).join(" · ");
}

export default function PlaceEvidence({ evidence, saved=false }: { evidence:Evidence; saved?:boolean }) {
  const sources = evidence.sources ?? [];
  const plan = sources.some(source => source.kind==="plan");
  const visual = sources.some(source => source.kind!=="plan");
  const kinds = [...new Set(sources.map(source=>mediaNames[source.kind]))].join("·");
  const views = evidence.views ?? (visual ? 1 : 0);
  const multi = views > 1;
  const resized = evidence.measured_width_m!=null || evidence.measured_depth_m!=null;
  const openings = evidence.openings ?? [];
  const suggestions = evidence.decor ?? [];
  const omitted = evidence.omitted_decor ?? [];
  return <details className="place-evidence">
    <summary>{saved ? "처음 생성한 배치의 근거" : kinds+" 분석 결과"} · 출처 {sources.length}건</summary>
    {!!evidence.frames && <div className="place-coverage">
      <dl>
        <div><dt>분석한 장면</dt><dd>{evidence.frames}개</dd></div>
        <div><dt>반영한 장면</dt><dd>{views}개</dd></div>
        <div><dt>가구 중복 제거</dt><dd>{evidence.repeated ?? 0}건</dd></div>
      </dl>
      {multi && <p>같은 위치에서 찾은 특징점 {evidence.landmarks}쌍을 기준으로 장면을 맞췄습니다.
        겹쳐 보이는 가구는 하나로 합쳤습니다.</p>}
      {visual && evidence.frames>views && <p>시점이 비슷하거나 같은 공간인지 확인하기 어려운 장면은 제외했습니다.</p>}
      {!visual && plan && <p>사진과 도면의 위치 관계가 불분명해 도면만 적용했습니다.</p>}
    </div>}
    {evidence.coverage && <div className="place-openings">
      <p><strong>{structureSummary(evidence.coverage)}</strong></p>
      <p>{coverageStatus(evidence.coverage)}{" "}
        {evidence.coverage.visible_percent<100 && "빗금은 가려졌거나 사진과 위치를 대조할 수 없는 바닥입니다. "}
        사진에 보이는 범위도 벽과 가구의 치수는 현장에서 확인하세요.</p>
    </div>}
    {multi && !plan && <CameraEvidence evidence={evidence}/>}
    {(evidence.measured_ceiling_m || evidence.measured_wall_m) && <p><strong>도면 또는 실측값</strong>{" "}
      {[evidence.measured_ceiling_m && "천장 높이 "+metres(evidence.measured_ceiling_m),
        evidence.measured_wall_m && "벽 두께 "+ +(evidence.measured_wall_m*100).toFixed(2)+"cm"].filter(Boolean).join(" · ")}
    </p>}
    {resized && evidence.room_width_m && evidence.room_depth_m && <p><strong>실측 길이로 보정</strong>{" "}
      가로 {metres(evidence.room_width_m)} ({evidence.measured_width_m!=null?"입력":"추정"}) ·
      세로 {metres(evidence.room_depth_m)} ({evidence.measured_depth_m!=null?"입력":"추정"}).
      가구의 위치와 크기는 추정값입니다.</p>}
    {suggestions.length>0 && <p><strong>실내 장식 · 추정</strong>{" "}
      {[...new Set(suggestions)].map(key=>
        decorNames[key]+" "+suggestions.filter(d=>d===key).length+"개"+(omitted.includes(key)?" (제외)":"")
      ).join(", ")}. 사진에 보이는 형태와 가까운 모델을 골랐습니다. 크기와 설치 위치는 실제와 다를 수 있습니다.</p>}
    {openings.length>0 && <div className="place-openings">
      <strong>입구에서 바라본 벽면 · 추정</strong>
      <ul>{openings.map((o,i)=><li key={i}>
        {wallNames[o.side]} {o.kind==="window" ? "창문" : "닫힌 문"} · 폭 {metres(o.width_m)} × 높이 {metres(o.height_m)}
        {o.kind==="window" && ` · 창턱 ${o.sill_m}m`}
        {multi && ` · ${o.views}개 장면`}
      </li>)}</ul>
      <p>창과 문의 위치·크기는 촬영 각도나 가려진 부분에 따라 달라질 수 있습니다.
        {openings.some(o=>o.kind==="door") && " 사진에서 추정한 문은 통행 경로에서 제외했습니다."}</p>
    </div>}
    <p>{plan && (evidence.scaled ? "도면 축척과 외곽선을 적용했습니다. " : "도면 외곽선에 추정 치수를 적용했습니다. ")}
      {evidence.door_detected ? "도면에서 입구를 찾았습니다. " : "입구 위치는 추정했습니다. "}
      {visual && (evidence.surface_views ? `${evidence.surface_views}개 장면에서 벽면을 구분해 색을 적용했습니다. ` : "촬영 장면에서 벽과 바닥의 색을 추정했습니다. ")}
      {!evidence.floor_aspect && evidence.aspect_estimated && !resized && "촬영 범위와 깊이 단서로 가로세로 비율을 추정했습니다. "}
      {!plan && !resized && !evidence.floor_aspect && !evidence.aspect_estimated
        && (!evidence.coverage || evidence.coverage.method==="unregistered") && "공간의 외곽선과 크기는 기본 설정을 사용했습니다. "}
      {!!evidence.duplicates && "같은 파일 "+evidence.duplicates+"건은 한 번만 분석했습니다. "}
      {evidence.partial && "일부 자료를 찾거나 처리하지 못해 확인한 자료만 사용했습니다."}</p>
    <ul>{sources.map((source,i)=><li key={i}>
      <strong>{mediaNames[source.kind]} · </strong>
      {source.url ? <a href={source.url} target="_blank" rel="noreferrer">{source.title}</a> : source.title}
      <div>{source.author} · {source.license_url ?
        <a href={source.license_url} target="_blank" rel="noreferrer">{source.license}</a> : source.license}</div>
    </li>)}</ul>
    <p>원본에서 공간과 가구의 특징을 추출해 편집용 3D 모델로 변환했습니다. 촬영 이후의 변경 사항은 현장에서 확인하세요.</p>
  </details>;
}
