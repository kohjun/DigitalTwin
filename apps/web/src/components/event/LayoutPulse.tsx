import { useMemo, useRef } from "react";
import { ChevronUp, X } from "lucide-react";
import type { LayoutDoc, LayoutReport } from "@/lib/api";
import { DENSITY_NAMES, densityLevel } from "@/components/ui/Data";
import "./layout-pulse.css";

type Props = {
  doc: LayoutDoc;
  report?: LayoutReport;
  target?: number | null;
  source: string;
  state: "preview" | "saved" | "saving";
  checkFailed?: boolean;
  onAisles: () => void;
  onSelect: (id: string) => void;
};

const meters = (width: number) => width > 0 && width < .01 ? "1cm 미만" : width.toFixed(2) + "m";
const people = (n: number) => n.toLocaleString("ko-KR");

export default function LayoutPulse({ doc, report, target, source, state, checkFailed, onAisles, onSelect }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { total, unrecorded, known } = useMemo(() => {
    let total = 0, known = false, unrecorded = 0;
    for (const item of doc.objects) {
      if (item.seat_count != null) {
        total += item.seat_count;
        known = true;
      } else if (item.type === "chair_row" || item.type === "seat") unrecorded++;
    }
    return { total, unrecorded, known: known || !doc.objects.length };
  }, [doc.objects]);
  const guests = target != null && Number.isFinite(target) && target > 0 ? target : null;
  const minimum = doc.min_aisle_m ?? 1.2;
  const names = useMemo(() => new Map(doc.objects.map(o => [o.id, o.label])), [doc.objects]);
  const routes = useMemo(() => [...(report?.route_widths ?? [])].sort((a,b) => a.width_m - b.width_m), [report]);
  const paths = report?.aisle_paths ?? [];
  const blocked = paths.filter(path => path.status === "blocked").length;
  const unknown = routes.filter(route => route.width_m === 0).length;
  const widths = [
    ...routes.filter(r => r.width_m > 0).map(r => r.width_m),
    ...paths.flatMap(p => p.status === "measured" && p.width_m != null ? [p.width_m] : []),
  ];
  const narrowest = widths.length ? Math.min(...widths) : null;
  const area = report?.walkable_area_m2;
  const density = guests && area && area > 0 && !report?.blocked ? guests / area : null;
  const ratio = density == null ? "산출 불가" : density < .01 ? "0.01 미만" : density.toFixed(2);
  const checking = !report && state !== "saved" && !checkFailed;
  const widthText = checkFailed ? "확인 실패" : checking ? "확인 중" : blocked ? "동선 차단" : unknown ? "경로 미확인" :
    narrowest == null ? "측정값 없음" : meters(narrowest);
  const count = known ? people(total) : "미입력";
  const close = () => dialog.current?.close();

  return <div className="layout-pulse">
    <button type="button" className="pulse-line" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
      <span aria-live="polite" aria-atomic="true">
        <span data-caution={known && guests != null && total < guests}>
          <span>{state === "preview" ? "예상 좌석" : "등록 좌석"}{guests ? " / 목표" : ""}</span>
          <strong>{count}{guests ? " / " + people(guests) : known ? "석" : ""}</strong>
        </span>
        <span data-caution={!!(blocked || unknown || (narrowest != null && narrowest < minimum))}>
          <span>통로 폭</span><strong>{widthText}</strong>
        </span>
        <span data-caution={density != null && density >= 1}>
          <span>평균 밀도</span><strong>{checking ? "확인 중" : ratio}{density != null && "명/㎡"}</strong>
        </span>
      </span>
      <span className="pulse-more">{state === "preview" ? "미리보기" : state === "saving" ? "저장 중" : "계산 근거"}<ChevronUp size={16} aria-hidden="true" /></span>
    </button>
    <dialog ref={dialog} className="pulse-info" aria-labelledby="pulse-heading">
      <header><h2 id="pulse-heading">배치 지표 · {state === "saved" ? "저장된 도면" : state === "preview" ? "미리보기" : "저장 중"}</h2>
        <button type="button" aria-label="배치 지표 닫기" onClick={close}><X size={18} /></button></header>
      <section><h3>등록 좌석 {known ? count + "석" : count}</h3>
        <p>{guests ? source + " " + people(guests) + "명 기준" : "목표 인원이 설정되지 않았습니다."}
          {guests && known && (total < guests ? " · 전원 착석 시 " + people(guests-total) + "석 부족" :
            total > guests ? " · " + people(total-guests) + "석 여유" : " · 인원과 일치")}</p>
        <p>가구에 등록한 좌석을 합산합니다. 접근 가능 여부는 별도로 확인하세요.</p>
        {!!unrecorded && <p>좌석 수가 없는 의자류 {unrecorded}개는 제외했습니다.</p>}
        {report?.seat_access && <p>접근 가능 {report.seat_access.reachable}석 · 차단 {report.seat_access.blocked}석 · 미판정 {report.seat_access.unassessed}석</p>}
      </section>
      <section><h3>통로 폭 · 설정 기준 {meters(minimum)}</h3>
        <p>지정 동선과 기준에 미달한 입구 경로 중 확인된 최소 폭을 표시합니다. 전체 공간의 최솟값이나 법적 기준이 아닙니다.</p>
        {checkFailed ? <p>배치 검사에 실패했습니다. 다시 검사해 주세요.</p> : checking ? <p>변경된 배치를 확인 중입니다.</p> : <>
          {narrowest != null && <p>확인된 최소 폭 {meters(narrowest)}{narrowest < minimum ? " · 기준 미달" : ""}</p>}
          {!routes.length && !paths.length && <p>보고된 경로 폭이 없습니다. 동선을 지정해 폭을 측정하세요.</p>}
          {!!unknown && <p>입구에서 40cm 폭으로 도달 가능한지 확인하지 못한 경로 {unknown}개</p>}
          {paths.map(path => <p key={path.id}>{doc.aisle_paths?.find(p => p.id === path.id)?.label ?? "지정 동선"} · {
            path.status === "blocked" ? "차단" : path.width_m == null ? "미측정" : meters(path.width_m)}</p>)}
          {!!routes.length && <details open={routes.length <= 3}>
            <summary>확인할 입구 경로 {routes.length}개</summary>
            {routes.map(route => {
              const label = (names.get(route.target) ?? "출구") + " · " + (route.width_m > 0 ? meters(route.width_m) : "경로 미확인");
              return names.has(route.target) && state === "saved" ? <button type="button" key={route.target}
                onClick={() => { close(); onSelect(route.target); }}>{label} · 위치 보기</button> : <p key={route.target}>{label}</p>;
            })}
          </details>}
        </>}
        {state === "saved" && <button type="button" onClick={() => { close(); onAisles(); }}>동선 지정·폭 측정</button>}
      </section>
      <section><h3>혼잡 참고 · {density == null ? "산출 불가" : DENSITY_NAMES[densityLevel(density)-1]}</h3>
        <p>{density == null ? checking ? "배치 확인 중입니다." : report?.blocked ? "배치 오류를 먼저 해결하세요." :
          "목표 인원과 보행 가능 면적이 필요합니다." : people(guests!) + "명 ÷ 보행 가능 면적 " + area + "㎡ = " + ratio + "명/㎡"}</p>
        <p>균등 분포를 가정한 평균입니다. 안전 판정에는 사용할 수 없습니다.</p>
        <details><summary>밀도 구간과 한계</summary>
          <p>㎡당 0.5명 미만은 여유, 0.5명부터 보통, 1명부터 혼잡, 2명부터 매우 혼잡, 4명부터 위험으로 표시합니다.</p>
          <p>구역별 혼잡, 대기열, 시간대별 변동은 시뮬레이션에서 확인하세요.</p>
        </details>
      </section>
    </dialog>
  </div>;
}
