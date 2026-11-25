"use client";

import { NumberField } from "@/components/venue/Fields";
import type { DemandPlan } from "@/lib/api";

type Profile = DemandPlan["profiles"][number];
type Dist = NonNullable<Profile["stay_min"]>;

const KIND_LABEL: Record<string, string> = { keynote: "기조", performance: "공연", workshop: "워크숍", draw: "추첨", ceremony: "개·폐막" };

function typical(dist: Dist | null | undefined): number | null {
  if (!dist) return null;
  if ("mode" in dist) return dist.mode;
  if ("mean" in dist) return dist.mean;
  if ("value" in dist) return dist.value;
  return null;
}

/** 머무는 시간의 대표값을 바꾸면 분포 폭을 비율대로 유지합니다. */
function withTypical(dist: Dist | null | undefined, value: number): Dist {
  if (dist && "mode" in dist) {
    const scale = value / (dist.mode || 1);
    return { ...dist, min: Math.round(dist.min * scale), mode: value, max: Math.round(dist.max * scale) };
  }
  return { dist: "triangular", min: Math.round(value * 0.6), mode: value, max: Math.round(value * 1.6) };
}

const weights = (map: Record<string, number> | undefined, labels?: Record<string, string>) =>
  Object.entries(map ?? {})
    .filter(([, w]) => w !== 1)
    .map(([key, w]) => `${labels?.[key] ?? key} ×${w}`)
    .join(", ");

/**
 * 참가자 유형 편집(docs/05 B2). 비율을 바꾸면 나머지 유형이 비율대로 줄거나 늘어 합이 100%로 유지됩니다.
 * 관심 배수와 세션 관심은 행사 종류 템플릿 값을 보여 주기만 합니다.
 */
export function ProfileEditor({ demand, onSave }: { demand: DemandPlan; onSave: (next: DemandPlan) => void }) {
  const profiles = demand.profiles;
  const update = (index: number, patch: Partial<Profile>) => onSave({ ...demand, profiles: profiles.map((p, i) => (i === index ? { ...p, ...patch } : p)) });
  const setShare = (index: number, share: number) => {
    const clamped = Math.min(0.95, Math.max(0.05, share));
    const rest = profiles.reduce((sum, p, i) => (i === index ? sum : sum + p.share), 0) || 1;
    const next = profiles.map((p, i) => (i === index ? { ...p, share: clamped } : { ...p, share: (p.share / rest) * (1 - clamped) }));
    const drift = 1 - next.reduce((sum, p) => sum + p.share, 0);
    next[next.length - 1] = { ...next[next.length - 1], share: next[next.length - 1].share + drift };
    onSave({ ...demand, profiles: next });
  };

  return (
    <div className="et-stack ev-timeline">
      {profiles.length === 1 && (
        <p className="et-caption et-muted">참가자 유형이 하나입니다. 박람회·컨퍼런스·공연·대학 축제로 만든 행사는 종류에 맞는 세 유형으로 시작합니다.</p>
      )}
      {profiles.map((profile, index) => (
        <section key={profile.id} className="ev-timeline__item">
          <div className="et-row">
            <strong>{profile.label || profile.id}</strong>
          </div>
          <div className="ev-timeline__grid">
            {profiles.length > 1 && (
              <NumberField label="비율" unit="%" size="sm" min={5} step={5} value={Math.round(profile.share * 100)} onCommit={(v) => v && setShare(index, v / 100)} />
            )}
            <NumberField
              label="보통 머무는 시간"
              unit="분"
              size="sm"
              min={10}
              step={10}
              placeholder="퇴장 구간"
              value={typical(profile.stay_min)}
              onCommit={(v) => update(index, { stay_min: v ? withTypical(profile.stay_min, v) : null })}
            />
            <NumberField
              label="세션 시각에 맞춰 도착"
              unit="%"
              size="sm"
              min={0}
              step={10}
              value={Math.round((profile.arrive_for_sessions ?? 0) * 100)}
              onCommit={(v) => update(index, { arrive_for_sessions: Math.min(100, v ?? 0) / 100 })}
            />
            <NumberField
              label="게이트 열리자마자 도착"
              unit="%"
              size="sm"
              min={0}
              step={10}
              value={Math.round((profile.arrive_at_gate ?? 0) * 100)}
              onCommit={(v) => update(index, { arrive_at_gate: Math.min(100, v ?? 0) / 100 })}
            />
            <NumberField
              label="들을 세션 최대"
              unit="개"
              size="sm"
              min={1}
              step={1}
              placeholder="제한 없음"
              value={profile.max_sessions ?? null}
              onCommit={(v) => update(index, { max_sessions: v ? Math.max(1, Math.round(v)) : null })}
            />
            <NumberField
              label="휴식 확률"
              unit="%"
              size="sm"
              min={0}
              step={5}
              value={Math.round((profile.rest_probability ?? 0) * 100)}
              onCommit={(v) => update(index, { rest_probability: Math.min(100, v ?? 0) / 100 })}
            />
          </div>
          {(weights(profile.interests) || weights(profile.session_interest, KIND_LABEL) || profile.after_session_min) && (
            <p className="et-caption et-muted" style={{ margin: 0 }}>
              {weights(profile.interests) && <>관심 태그 {weights(profile.interests)}. </>}
              {weights(profile.session_interest, KIND_LABEL) && <>세션 {weights(profile.session_interest, KIND_LABEL)}. </>}
              {typical(profile.after_session_min) != null && <>세션이 끝나면 보통 {typical(profile.after_session_min)}분 뒤에 나갑니다.</>}
            </p>
          )}
        </section>
      ))}
      <p className="et-caption et-muted">
        관심 태그는 배치한 시설물의 "관심 태그"(업계, 체험, 먹거리, 굿즈 등)와 맞춰 방문 확률에 곱합니다. 머무는 시간이 정해진 유형은 퇴장 구간 대신 도착 후 그 시간이 지나면 나갑니다. 모두 현장 관찰 전 가정값입니다.
      </p>
    </div>
  );
}
