import { ArrowLeft, ArrowUpRight, ClipboardList, Footprints, MessageSquareText } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import type { ProposalOption, SharedView } from "@/lib/api";
import { aisleWidth } from "@/lib/aislePaths";
import { seating } from "@/components/venue/InstallationSheet";
import { AisleOverlay } from "@/components/venue/AisleOverlay";
import { MeasuredPlan } from "@/components/venue/MeasuredPlan";
import "./proposal-comparison.css";

export type CustomerTab = "tour" | "sheet" | "review";
const options = ["a", "b"] as const;

export function optionLabel(option: ProposalOption) {
  return option === "a" ? "A안" : "B안";
}

export function ProposalComparison({ views, open }: {
  views: Record<ProposalOption, SharedView>;
  open: (option: ProposalOption, tab: CustomerTab) => void;
}) {
  const paths = (views.a.layout.aisle_paths ?? []).flatMap(a => {
    const b = views.b.layout.aisle_paths?.find(path => a.id === path.id);
    return b ? [{ a, b }] : [];
  });
  const hasSeatAccess = options.some(option => views[option].report?.seat_access && views[option].layout.objects?.some(o => o.seat_count));
  return <section className="proposal-comparison">
    <div className="proposal-intro"><h1>배치안 비교</h1>
      {views.a.floor && <p>{views.a.floor.name} 기준{views.a.building && ` · 공통으로 포함된 다른 층 ${views.a.building.additional_floors.length}개`}</p>}
    </div>
    {(paths.length > 0 || hasSeatAccess) && <table className="proposal-metrics"><caption>통행 조건 비교</caption>
      <thead><tr><th scope="col">검토 항목</th><th scope="col">A안</th><th scope="col">B안</th></tr></thead>
      <tbody>{paths.map(pair => <tr key={pair.a.id}><th scope="row">{pair.a.label} 최소 폭</th>
        {options.map(option => {
          const path = pair[option], view = views[option];
          const width = view.report?.aisle_paths?.find(result => result.id === path.id);
          return <td key={option}>{width ? aisleWidth(width) : "기록 없음"}
            {width && <small>기준 {view.layout.min_aisle_m ?? 1.2} m{width.meets_minimum === false && " · 미달"}</small>}
            {option === "b" && JSON.stringify(path.points) !== JSON.stringify(pair.a.points) && <small>경로 변경</small>}
            {path.label !== pair.a.label && <small>{path.label}</small>}
          </td>;
        })}</tr>)}
        {hasSeatAccess && <tr><th scope="row">입구에서 접근 가능한 좌석</th>{options.map(option => {
          const access = views[option].report?.seat_access;
          return <td key={option}>{access ? `${access.reachable}석` : "기록 없음"}
            {access && access.unassessed > 0 && <small>미판정 {access.unassessed}석</small>}</td>;
        })}</tr>}
      </tbody></table>}
    <div className="proposal-options">{options.map(option => {
      const view = views[option];
      const name = view.comparison?.[option].name ?? view.name;
      const { seats, unknown } = seating({ doc: view.layout, name: view.name, revision: view.revision, prop_specs: view.prop_specs });
      const area = view.report?.walkable_area_m2;
      return <article key={option} className="proposal-card" aria-label={`${optionLabel(option)} · ${name} r${view.revision}`}>
        <header><span className="proposal-letter">{optionLabel(option)}</span><h2>{name}</h2><small>r{view.revision}</small></header>
        {view.floor && view.report && <MeasuredPlan floor={view.floor} layout={{ name, doc: view.layout, report: paths.length ? { ...view.report, dimensions: [] } : view.report }} labelDimensions
          showPathKey={paths.length > 0}>{paths.map(pair => <AisleOverlay key={pair.a.id} label={pair[option].label} points={pair[option].points}
            result={view.report?.aisle_paths?.find(measure => measure.id === pair.a.id)} />)}</MeasuredPlan>}
        <dl><div><dt>배치 물품</dt><dd>{view.layout.objects?.length ?? 0}<small>개</small></dd></div>
          <div><dt>등록 좌석</dt><dd>{seats}<small>석</small></dd></div>
          <div><dt>보행 가능 면적</dt><dd>{area == null ? "계산 전" : <>{area.toLocaleString("ko-KR", { maximumFractionDigits: 2 })}<small>㎡</small></>}</dd></div>
        </dl>
        {unknown > 0 && <p className="proposal-seat-note">좌석 수 미입력 물품 {unknown}개</p>}
        <div className="proposal-actions">
          <button type="button" onClick={() => open(option, "tour")} aria-label={`${optionLabel(option)} 공간 둘러보기`}><Footprints />공간 둘러보기<ArrowUpRight /></button>
          <button type="button" onClick={() => open(option, "sheet")} aria-label={`${optionLabel(option)} 설치 자료`}><ClipboardList />설치 자료</button>
          {view.allow_review && <button type="button" onClick={() => open(option, "review")} aria-label={`${optionLabel(option)} 배치 검토`}><MessageSquareText />배치 검토</button>}
        </div>
      </article>;
    })}</div>
  </section>;
}

export function ProposalSwitcher({ option, comparison, change, overview, disabled, focusSelected }: {
  option: ProposalOption; comparison: NonNullable<SharedView["comparison"]>;
  change: (option: ProposalOption) => void; overview: () => void; disabled: boolean; focusSelected: boolean;
}) {
  const id = useId();
  const selected = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusSelected) selected.current?.focus({ preventScroll: true });
  }, [focusSelected, option]);
  return <div className="proposal-switcher">
    <button type="button" onClick={overview} disabled={disabled}><ArrowLeft size={16} aria-hidden="true" />배치안 비교</button>
    <fieldset disabled={disabled}><legend className="proposal-sr">열어 볼 배치안</legend>
      {options.map(key => <div key={key}>
        <input className="proposal-sr" type="radio" id={id+key} name={id} value={key} ref={key === option ? selected : undefined}
          checked={option === key} onChange={() => change(key)} />
        <label htmlFor={id+key}>{optionLabel(key)} <span>r{comparison[key].revision}</span></label>
      </div>)}</fieldset>
  </div>;
}
