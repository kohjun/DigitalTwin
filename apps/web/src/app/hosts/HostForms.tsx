import { useEffect, useState, type ReactNode } from "react";
import { ArrowUpRight, Plus, Trash2 } from "lucide-react";
import { ApiError } from "@/lib/api";
import { collections, type CollectionItem, type Publication } from "@/lib/collections";
import { hosts, type HostDecision, type HostRecord } from "@/lib/hosts";
import { Miniature } from "../collections/Miniature";

type Props = {
  entries: Publication[];
  busy: boolean;
  save: (task: () => Promise<HostRecord>, message: string) => Promise<void>;
};
type Place = Pick<Publication, "place" | "branch" | "floor">;
type Preview = Pick<Publication, "place" | "branch" | "floor" | "title" | "tier" | "revision">;
export const locationLine = (p: Place) => [p.place, p.branch, p.floor].filter(Boolean).join(" · ");
const normalize = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s/g, "");
const locationKey = (p: Place) => JSON.stringify([
  normalize(p.place), normalize(p.branch), normalize(p.floor).replace(/^(\d+)f$/, "$1층"),
]);
const labels = { pending: "심사 대기", approved: "인증 완료", declined: "반려", suspended: "권한 정지", revoked: "권한 회수" };
export const statusLabel = (r: HostRecord) => r.status === "approved" && !r.active ? "권한 비활성" : labels[r.status];
const decisions = { approve: "승인", decline: "반려", suspend: "권한 정지", revoke: "권한 회수" };

function PublishedPlan({ entry, id }: { entry: Preview; id?: string }) {
  const [item, setItem] = useState<CollectionItem>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!id) return;
    let active = true;
    collections.get(id).then(result => {
      if (active) setItem(result.item);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [id]);
  return <aside className="hd-aside">
    {id && <div className="hd-art">{item ? <Miniature item={item} /> :
      <p role="status">{failed ? "공개 배치를 볼 수 없습니다." : "배치를 불러오는 중…"}</p>}</div>}
    <p>{locationLine(entry)}</p>
    <h3>{entry.title} · r{entry.revision}</h3>
    <p>{entry.tier}{item && ` · ${item.area_m2} m² · ${item.seats}석`}</p>
    {item && <a href={"/collections/" + id} target="_blank" rel="noopener noreferrer">
      공개 배치 보기 <ArrowUpRight size={16} aria-hidden /></a>}
    <p className="hd-hint">호스트 인증은 공간 관리 권한을 확인합니다. 도면의 실측 정확도는 별도 검수를 거칩니다.</p>
  </aside>;
}

function Form({ busy, submit, action, children, validation }: {
  busy: boolean; submit: (values: FormData) => Promise<void>; action: string; children: ReactNode; validation?: string;
}) {
  const [error, setError] = useState("");
  return <form onSubmit={async event => {
    event.preventDefault();
    setError("");
    const values = new FormData(event.currentTarget);
    if (values.has("evidence") && text(values, "evidence").length < 5) {
      setError("운영 권한 증빙을 5자 이상 적어 주세요.");
      return;
    }
    if (values.has("reason") && !text(values, "reason")) {
      setError("심사 사유를 입력해 주세요.");
      return;
    }
    try { await submit(values); }
    catch (e) { setError(e instanceof ApiError ? e.message : "저장하지 못했습니다. 연결을 확인해 주세요."); }
  }}>
    <fieldset disabled={busy}>
      {children}
      {(validation || error) && <p role="alert">{validation || error}</p>}
      <div><button className="hd-cta" type="submit" disabled={!!validation}>{busy ? "처리 중…" : action}</button></div>
    </fieldset>
  </form>;
}

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

function Plans({ entries, id, choose }: { entries: Publication[]; id: string; choose: (id: string) => void }) {
  return <label>공식 배치
    <select required value={id} onChange={event => choose(event.target.value)}>
      {entries.map(entry => <option key={entry.id} value={entry.id}>
        {locationLine(entry)} · {entry.title} · r{entry.revision}
      </option>)}
    </select>
  </label>;
}

export function HostApplication({ entries, busy, save }: Props) {
  const [id, setId] = useState(entries[0].id);
  const entry = entries.find(p => p.id === id);
  if (!entry) return <p>선택한 배치의 공개 상태가 바뀌었습니다. <button onClick={() => setId(entries[0].id)}>다른 배치 선택</button></p>;
  return <div className="hd-columns">
    <PublishedPlan key={id} id={id} entry={entry} />
    <Form busy={busy} action="인증 신청하기" submit={values => save(() => hosts.apply({
      entry_id: id, business: text(values, "business"), contact: text(values, "contact"), evidence: text(values, "evidence"),
    }), "인증 신청을 접수했습니다. 내 공간에서 심사 결과를 확인하세요.")}>
      <h2>운영 권한 확인</h2>
      <Plans entries={entries} id={id} choose={setId} />
      <label>공개 상호<input name="business" required maxLength={80} pattern=".*\S.*" placeholder="사업장 또는 운영사 이름" /></label>
      <label>심사용 연락처<input name="contact" required maxLength={160} pattern=".*\S.*" placeholder="업무용 이메일 또는 전화번호" /></label>
      <label>운영 권한 증빙<textarea name="evidence" required minLength={5} maxLength={1500} rows={4}
        placeholder="공식 홈페이지 주소와 해당 지점의 운영 권한을 확인할 방법을 적어 주세요." /></label>
      <p>연락처와 증빙은 공개되지 않습니다. 개인 식별번호나 비밀번호를 입력하지 마세요.</p>
      <label className="hd-agree"><input key={id} type="checkbox" required />승인 시 선택한 배치와 상호를 공식 공간으로 공개하고 대관 문의를 받습니다.</label>
    </Form>
  </div>;
}

function Review({ record, busy, save }: { record: HostRecord } & Pick<Props, "busy" | "save">) {
  const actions: HostDecision[] = record.status === "pending" ? ["approve", "decline"] :
    record.status === "approved" ? ["suspend", "revoke"] : record.status === "suspended" ? ["approve", "revoke"] : [];
  if (!actions.length) return <p>심사가 종료되었습니다.</p>;
  if (!record.can_review) return <p>이 신청을 심사할 권한이 없습니다.</p>;
  return <Form busy={busy} action="심사 결과 적용" submit={values => {
    const decision = text(values, "decision") as HostDecision;
    return save(() => hosts.review(record.id, { version: record.version, decision, reason: text(values, "reason") }),
      `${record.business} · ${decisions[decision]} 처리했습니다.`);
  }}>
    <label>심사 결과<select required name="decision" defaultValue="">
      <option value="" disabled>처리 방법 선택</option>
      {actions.map(action => <option key={action} value={action}>{decisions[action]}</option>)}
    </select></label>
    <label>심사 사유<textarea name="reason" required maxLength={500} rows={3} placeholder="신청자에게 전달할 사유를 적어 주세요." /></label>
    <label className="hd-agree"><input type="checkbox" required />관리 권한과 해당 지점을 확인했습니다. 정지·회수 시 공식 공간 관리와 대관 접수가 중단됩니다.</label>
  </Form>;
}

function Inventory({ record, entries, id, choose, busy, save }: Props & {
  record: HostRecord; id: string; choose: (id: string) => void;
}) {
  const [items, setItems] = useState(() => record.inventory.map(i => ({ name: i.name, quantity: String(i.quantity) })));
  const names = items.map(i => i.name.toLowerCase().replace(/\s/g, "")).filter(Boolean);
  return <Form busy={busy} action="공식 공간 저장"
    validation={new Set(names).size < names.length ? "같은 이름의 집기를 한 품목에 합쳐 주세요." : undefined}
    submit={values => save(() => hosts.update(record.id, {
    entry_id: id, version: record.version, notes: text(values, "notes"),
    inventory: items.map(i => ({ name: i.name.trim(), quantity: Number(i.quantity) })),
  }), "공식 배치와 보유 집기를 저장했습니다.")}>
    <Plans entries={entries} id={id} choose={choose} />
    <p>배치를 교체하려면 내 프로젝트에서 같은 장소·지점·층의 새 버전을 공개하세요.</p>
    <div className="hd-row"><h3>보유 집기</h3>
      <button type="button" disabled={items.length >= 200} onClick={() => setItems([...items, { name: "", quantity: "1" }])}>
        <Plus size={16} aria-hidden />집기 추가</button>
    </div>
    {items.length ? <div className="hd-items">
      <div><span>품목명</span><span>보유 수량</span></div>
      {items.map((item, index) => <div key={index}>
        <input aria-label={`품목명 ${index + 1}`} value={item.name} placeholder="예시 · 접이식 의자" required maxLength={80} pattern=".*\S.*"
          onChange={e => setItems(items.map((i, n) => n === index ? { ...i, name: e.target.value } : i))} />
        <input aria-label={`보유 수량 ${index + 1}`} type="number" min={0} max={100000} required value={item.quantity}
          onChange={e => setItems(items.map((i, n) => n === index ? { ...i, quantity: e.target.value } : i))} />
        <button type="button" aria-label={`${item.name || index + 1} 삭제`} onClick={() => setItems(items.filter((_, n) => n !== index))}>
          <Trash2 size={16} aria-hidden /></button>
      </div>)}
    </div> : <p>사업장에서 제공하는 의자, 테이블, 장비 등을 등록하세요.</p>}
    <label>대관 안내<textarea name="notes" rows={3} defaultValue={record.notes} maxLength={1000}
      placeholder="이용 시간이나 집기 제공 조건을 안내하세요." /></label>
    <p>저장하면 배치, 집기와 안내 문구가 공개됩니다. 내용을 변경하면 결제 전인 이용자는 새 정보로 다시 문의해야 합니다.</p>
  </Form>;
}

export function HostSpace({ record, review, entries, ...form }: Props & { record: HostRecord; review: boolean }) {
  const [selected, choose] = useState(record.entry_id);
  const matching = entries.filter(entry => locationKey(entry) === locationKey(record));
  const entry = matching.find(p => p.id === selected);
  const editable = !review && record.active && record.status === "approved";
  return <div className="hd-columns">
    <PublishedPlan key={selected} entry={entry ?? record}
      id={record.status === "revoked" || record.status === "declined" ? undefined : selected} />
    <section className="hd-stack">
      <div className="hd-row"><h2>{record.business}</h2><span className="hd-badge">{statusLabel(record)}</span></div>
      {record.reason && <p className="hd-reason">심사 사유 · {record.reason}</p>}
      {review && <dl><dt>심사용 연락처</dt><dd>{record.contact}</dd>
        <dt>운영 권한 증빙</dt><dd>{record.evidence}</dd></dl>}
      {review ? <Review record={record} {...form} /> :
        editable && entry ? <Inventory record={record} entries={matching} id={selected} choose={choose} {...form} /> :
        editable ? <p>배치가 변경되었습니다. 새로고침 후 공개 상태를 확인하세요.</p> :
        record.status === "pending" ? <p>운영 권한을 심사하고 있습니다. 승인 후 공식 배치와 보유 집기를 관리할 수 있습니다.</p> :
        record.status === "suspended" ? <p>운영 권한을 다시 확인할 때까지 공식 공간 관리와 대관 문의 접수가 중단됩니다.</p> :
        <p>공식 공간 관리가 중단되었습니다. 공개 배치와 운영 권한을 확인한 뒤 다시 신청해 주세요.</p>}
    </section>
  </div>;
}
