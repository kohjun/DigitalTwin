import type { EventAssessment, EventBrief, EventComparison, EventScenario, PlacePreview } from "@/lib/api";
import type { Choice } from "./conversation";

export const purposeNames={
  lecture:"강연·북토크", workshop:"워크숍", banquet:"연회", meeting:"회의", networking:"네트워킹", general:"일반 행사"
};
export const routeNames={stage:"무대",counter:"카운터",front:"앞쪽"};
export const itemNames:Record<string,string>={
  chair:"의자",table:"테이블",counter:"카운터",sofa:"소파",bench:"벤치",plant:"화분",stage:"무대",
};
export function mergeBrief(previous:EventBrief|undefined,patch:EventBrief):EventBrief {
  // Keep explicit inputs, not inferred values (e.g. attendance may determine the default number of seats).
  if(!previous)return patch;
  const overrides=Object.fromEntries(Object.entries(patch).filter(([,v])=>v!=null));
  return {...previous,...overrides,prefer_window:previous.prefer_window || patch.prefer_window,
    keep_kinds:[...new Set([...(previous.keep_kinds??[]),...(patch.keep_kinds??[])])],
    fixed_ids:[...new Set([...(previous.fixed_ids??[]),...(patch.fixed_ids??[])])]};
}

export function summary(b:EventBrief) {
  return [purposeNames[b.purpose??"general"], b.attendees && b.attendees+"명", b.seats!=null && "최소 "+b.seats+"석",
    b.aisle_m && (b.route_to?routeNames[b.route_to]+"까지 ":"통로 ")+b.aisle_m+"m",
    b.budget_krw!=null && "예산 "+money(b.budget_krw)].filter(Boolean).join(" · ");
}
export function money(krw:number){return krw.toLocaleString("ko-KR")+"원";}
export function width(result:EventAssessment) {
  return result.route.width_m==null ? "미확인" : result.route.width_m+"m";
}
export function verdict(result:EventAssessment) {
  return result.problems.length?"조건 미달":result.unverified.length?"확인 필요":"조건 충족";
}

export function comparisonGroup(choices:Choice[],scenario?:EventScenario) {
  if(!scenario)return [];
  const signature=JSON.stringify(scenario);
  return choices.filter(c=>c.assessment && JSON.stringify(c.scenario)===signature)
    .sort((a,b)=>Number(b.draft.id===scenario.base_key)-Number(a.draft.id===scenario.base_key));
}

export function keptChoices(choices:Choice[],baseKey:string,activeKey:string) {
  // Re-running a brief can retire its untouched suggestions only. Never remove selected, edited or saved work.
  return choices.filter(c=>!c.temporary || !!c.layout_id || !!c.modified || c.draft.id===baseKey ||
    c.draft.id===activeKey || c.scenario?.base_key!==baseKey);
}

export function sameFurniture(a:PlacePreview,b:PlacePreview) {
  // A new minimum width alone need not create a duplicate of an already viewed solution.
  const signature=({doc}:PlacePreview)=>JSON.stringify({...doc,min_aisle_m:undefined});
  return signature(a)===signature(b);
}

export function describePlan(response:EventComparison,results:Choice[]) {
  const {baseline,proposals,guidance}=response;
  const intro=summary(baseline.brief);
  const total=results.length;
  const unknown=results.filter(p=>p.assessment?.unverified.length).length;
  const message=total===0?"새로 제안할 안이 없어요.":unknown?
    "배치 "+total+"개 중 "+unknown+"개는 현장 확인이 필요해요.":
    "조건을 만족하는 배치 "+total+"개를 찾았어요.";
  const byWidth=results.filter(p=>p.assessment?.route.width_m!=null)
    .sort((a,b)=>b.assessment!.route.width_m!-a.assessment!.route.width_m!);
  const best=byWidth[0];
  const detail=byWidth.length>1 && best.assessment!.route.width_m!==byWidth[1].assessment!.route.width_m?
    "‘"+best.title+"’의 최소 통로 폭이 "+width(best.assessment!)+"로 가장 넓어요.":"";
  return [intro,message,detail,...guidance,proposals.length>total?"저장 가능한 배치안 수에 맞춰 일부만 표시했어요.":"",
    total>0?"평면의 선은 점검 경로, 점은 가장 좁은 지점이에요. 안을 선택하거나 ‘조건 비교’를 열어보세요.":""]
    .filter(Boolean).join("\n");
}
