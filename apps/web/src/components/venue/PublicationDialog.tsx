"use client";

import { Copy, ExternalLink, RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { LayoutDoc, ProjectLayout } from "@/lib/api";
import { collections, type Category, type CommunityNote, type Publication } from "@/lib/collections";
import { Miniature } from "@/app/collections/Miniature";
import "./publication-dialog.css";

export type PublicationSource = { space: string; type: string; plan: ProjectLayout };
type Preview = Awaited<ReturnType<typeof collections.preview>>;
type Perform = (operation: () => Promise<void>) => void;
const categoryLabels: Record<Category, string> = { cafe: "카페", party: "파티룸", banquet: "연회장", other: "기타" };
const dateFormat = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" });

function value(data: FormData, key: string) {
  return String(data.get(key) ?? "").trim();
}
function locationFields(data: FormData) {
  return { place: value(data, "place"), branch: value(data, "branch"), floor: value(data, "floor") };
}

function LocationInputs({ entry }: { entry?: Publication }) {
  return <div className="pub-location">
    <label>장소명<input required name="place" maxLength={80} pattern=".*\S.*" defaultValue={entry?.place} placeholder="예시 · 나무 카페" /></label>
    <label>지점 (선택)<input name="branch" maxLength={80} defaultValue={entry?.branch} placeholder="예시 · 성수점" /></label>
    <label>층<input required name="floor" maxLength={80} pattern=".*\S.*" defaultValue={entry?.floor} placeholder="예시 · 2층" /></label>
  </div>;
}

function PublishForm({ source, perform, busy, published }: {
  source: PublicationSource; perform: Perform; busy: boolean; published: (id: string) => void;
}) {
  const { plan, space, type } = source;
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    let current = true;
    collections.preview(plan.id, plan.revision)
      .then(data => { if (current) setPreview(data); })
      .catch(e => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [plan.id, plan.revision, retry]);

  const category = type === "party_room" ? "party" : type === "hall" ? "banquet" : type === "cafe" ? "cafe" : "other";
  function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview || !confirmed) return;
    const data = new FormData(event.currentTarget);
    perform(async () => {
      const result = await collections.publish({
        layout_id: plan.id, revision: plan.revision, preview_id: preview.preview_id,
        title: value(data, "title"), author: value(data, "author"), purpose: value(data, "purpose"),
        category: value(data, "category") as Category, ...locationFields(data),
      });
      published(result.id);
    });
  }
  if (error) return <p role="alert">{error} <button className="project-inline"
    onClick={() => { setError(""); setRetry(n => n + 1); }}>다시 시도</button></p>;
  if (!preview) return <p role="status">공개할 배치를 준비하고 있습니다.</p>;
  const objects = preview.layout.objects ?? [];
  const seats = objects.reduce((sum, item) => sum + (item.seat_count ?? 0), 0);
  return <form onSubmit={publish} autoComplete="off">
    <div className="pub-source">
      <strong>{space} · {plan.name} · r{plan.revision}</strong>
      <span>내 프로젝트에서 선택한 배치</span>
    </div>
    <div className="pub-intro">
      <figure><Miniature item={preview} plan />
        <figcaption>공개 미리보기 · 물품 {objects.length}개 · {seats}석</figcaption>
      </figure>
      <div><strong>공개 범위</strong>
        <p>누구나 이 층의 구조와 물품 배치, 버전, 근거 등급({preview.tier}), 아래 입력한 정보를 볼 수 있습니다.</p>
        <p>대화와 원본 파일, 팀 전용 모델은 포함하지 않습니다.</p>
      </div>
    </div>
    <fieldset disabled={busy} onChange={() => setConfirmed(false)}>
      <div className="pub-pair">
        <label>공개 제목<input name="title" required maxLength={80} pattern=".*\S.*" placeholder="예시 · 창가 좌석이 있는 북토크" /></label>
        <label>작성자 별명<input name="author" required maxLength={80} pattern=".*\S.*" placeholder="공개할 이름" /></label>
        <label>활동 목적<input name="purpose" required maxLength={80} pattern=".*\S.*" placeholder="예시 · 북토크" /></label>
        <label>유형<select name="category" defaultValue={category}>
          {Object.entries(categoryLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
      </div>
      <LocationInputs />
    </fieldset>
    <div className="pub-consent">
      <p>제목과 별명, 장소 정보에 개인정보가 없는지 확인해 주세요. 공개를 철회해도 다른 팀이 복제한 사본은 유지됩니다.</p>
      <label><input type="checkbox" required checked={confirmed} disabled={busy}
        onChange={e => setConfirmed(e.target.checked)} />공개 범위를 확인했습니다</label>
    </div>
    <div className="pub-row pub-end"><button type="submit" className="project-primary" disabled={busy || !confirmed}>
      {busy ? "공개하는 중…" : "컬렉션에 공개"}</button></div>
  </form>;
}

function ShareActions({ id }: { id: string }) {
  const [result, setResult] = useState("");
  const href = `/collections/${id}`;
  async function copy() {
    const url = new URL(href, window.location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      setResult("링크를 복사했습니다.");
    } catch {
      setResult(url);
    }
  }
  return <div className="pub-row">
    <a className="project-secondary" href={href} target="_blank" rel="noopener noreferrer">
      공개 배치 보기 <ExternalLink size={14} aria-hidden="true" /></a>
    <button className="project-inline" type="button" onClick={copy}><Copy size={14} aria-hidden="true" />링크 복사</button>
    {result && <small role="status">{result}</small>}
  </div>;
}

function ChangePreview({ id, change }: { id: string; change: NonNullable<CommunityNote["change"]> }) {
  const [plan, setPlan] = useState<Pick<Preview, "geometry" | "layout">>();
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    collections.get(id).then(({ item }) => { if (current) setPlan(item); })
      .catch(e => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [id]);
  if (error) return <p role="alert">{error}</p>;
  if (!plan) return <p role="status">공개한 배치를 불러오는 중입니다.</p>;
  const target = plan.layout.objects?.find(o => o.id === change.object_id);
  if (!target || target.footprint.shape === "polygon") return <p>대상 물품을 표시할 수 없습니다.</p>;
  const layout: LayoutDoc = { ...plan.layout, objects: plan.layout.objects?.map(o => {
    const f = o.footprint;
    if (o.id !== target.id || f.shape === "polygon") return o;
    const center: [number, number] = [f.center[0] + change.dx_m, f.center[1] + change.dy_m];
    return { ...o, footprint: f.shape === "circle" ? { ...f, center }
      : { ...f, center, rotation_deg: (f.rotation_deg ?? 0) + change.rotation_deg } };
  }) };
  return <div className="pub-diff">
    <figure><Miniature item={plan} plan selected={target.id} /><figcaption>현재 · {target.label}</figcaption></figure>
    <figure><Miniature item={{ geometry: plan.geometry, layout }} plan selected={target.id} /><figcaption>제안 적용 시</figcaption></figure>
  </div>;
}

function NoteReview({ entryId, note, busy, decide }: {
  entryId: string; note: CommunityNote; busy: boolean; decide: (decision: "accept" | "reject") => void;
}) {
  const [preview, setPreview] = useState(false);
  const change = note.change;
  const report = note.kind === "duplicate";
  return <section className="pub-note">
    <div className="pub-row"><strong>{report ? "중복 장소 신고" : "수정 제안"}</strong>
      <time dateTime={note.created_at}>{dateFormat.format(new Date(note.created_at))}</time></div>
    <p className="pub-message">{note.message}</p>
    {report ? <p>지점이나 층이 잘못 등록됐다면 장소를 정정한 뒤 처리 완료를 눌러 주세요.</p> :
      change ? <>
        <div className="pub-row"><strong>{change.object_id} · {[
          change.dx_m ? `X ${change.dx_m}m` : "", change.dy_m ? `Y ${change.dy_m}m` : "",
          change.rotation_deg ? `회전 ${change.rotation_deg}°` : "",
        ].filter(Boolean).join(" · ")}</strong>
          <button type="button" className="project-secondary" aria-expanded={preview}
            onClick={() => setPreview(!preview)}>{preview ? "비교 접기" : "변경 전후 보기"}</button>
        </div>
        {preview && <ChangePreview id={entryId} change={change} />}
        <p>수락하면 내 프로젝트에 새 버전이 저장됩니다. 공개한 배치는 그대로 유지됩니다.</p>
      </> : <p>수락 여부만 기록하고 배치는 그대로 유지합니다.</p>}
    <div className="pub-row pub-end">
      <button type="button" className="project-secondary" disabled={busy} onClick={() => decide("reject")}>{report ? "반려" : "거절"}</button>
      <button type="button" className="project-primary" disabled={busy} onClick={() => decide("accept")}>
        {report ? "처리 완료" : change ? "수락하고 저장" : "수락"}</button>
    </div>
  </section>;
}

function ManageEntry({ entry, busy, perform, completed, onRevision }: {
  entry: Publication; busy: boolean; perform: Perform; completed: (message: string) => void; onRevision: () => void;
}) {
  const [action, setAction] = useState<"correct" | "withdraw" | null>(null);
  function correct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = locationFields(new FormData(event.currentTarget));
    perform(async () => {
      await collections.correct(entry.id, next);
      setAction(null);
      completed("공개 배치의 장소를 정정했습니다.");
    });
  }
  function withdraw() {
    perform(async () => {
      await collections.withdraw(entry.id);
      completed("컬렉션에서 공개를 철회했습니다.");
    });
  }
  function decide(note: CommunityNote, decision: "accept" | "reject") {
    perform(async () => {
      const result = await collections.decide(entry.id, note.id, decision);
      if (result.revision != null) {
        onRevision();
        completed(`제안을 수락하고 내 프로젝트에 r${result.revision}로 저장했습니다.`);
      } else if (note.kind === "duplicate") completed(decision === "accept" ? "신고를 처리했습니다." : "신고를 반려했습니다.");
      else completed(decision === "accept" ? "제안을 수락했습니다." : "제안을 거절했습니다.");
    });
  }
  return <article className="pub-item">
    <div>
      <h3>{entry.title} · r{entry.revision}</h3>
      <p>{[entry.place, entry.branch, entry.floor].filter(Boolean).join(" · ")}</p>
      <p>{entry.author} · {entry.purpose} · {entry.tier}</p>
    </div>
    <ShareActions id={entry.id} />
    {!action && <div className="pub-row">
      <button type="button" className="project-secondary" onClick={() => setAction("correct")} disabled={busy}>장소 정정</button>
      <button type="button" className="project-inline" onClick={() => setAction("withdraw")} disabled={busy}>공개 철회</button>
    </div>}
    {action === "correct" && <form autoComplete="off" onSubmit={correct}>
      <fieldset disabled={busy}><LocationInputs entry={entry} /></fieldset>
      <div className="pub-row pub-end">
        <button type="button" className="project-inline" onClick={() => setAction(null)} disabled={busy}>취소</button>
        <button className="project-primary" disabled={busy}>정정 저장</button>
      </div>
    </form>}
    {action === "withdraw" && <div className="pub-consent">
      <p>검색과 추천에서 사라지고 공개 링크가 닫힙니다. 내 프로젝트와 다른 팀이 복제한 사본은 유지됩니다.</p>
      <div className="pub-row pub-end">
        <button type="button" className="project-secondary" onClick={() => setAction(null)} disabled={busy}>취소</button>
        <button type="button" className="project-primary" onClick={withdraw} disabled={busy}>철회 확인</button>
      </div>
    </div>}
    {!action && entry.notes.map(note => <NoteReview key={note.id} entryId={entry.id} note={note} busy={busy} decide={value => decide(note, value)} />)}
  </article>;
}

export default function PublicationDialog({ source, close, onRevision }: {
  source: PublicationSource | "mine"; close: () => void; onRevision: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mine, setMine] = useState(source === "mine");
  const [entries, setEntries] = useState<Publication[]>();
  const [generation, setGeneration] = useState(0);
  const [published, setPublished] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    if (!mine) return;
    let current = true;
    collections.mine().then(rows => {
      if (current) setEntries(published ? [...rows.filter(p => p.id === published), ...rows.filter(p => p.id !== published)] : rows);
    }).catch(e => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [mine, generation, published]);

  function refresh(message = "") {
    setNotice(message); setError(""); setEntries(undefined);
    setGeneration(n => n + 1);
  }
  async function perform(operation: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try { await operation(); }
    catch (e) { setError(e instanceof Error ? e.message : "요청을 처리하지 못했습니다."); }
    finally { setBusy(false); }
  }
  return <dialog ref={dialog} className="pub-dialog" aria-labelledby="pub-title" onClose={close}
    onCancel={event => { if (busy) event.preventDefault(); }}>
    <div className="pub-heading">
      <div className="pub-row">
        <h2 id="pub-title">{mine ? "내 공개 배치" : "컬렉션 공개"}</h2>
        {mine ? <button type="button" className="project-inline" onClick={() => refresh()} disabled={busy}>
          <RefreshCw size={14} aria-hidden="true" />새로고침</button> :
          <button type="button" className="project-inline" onClick={() => { setError(""); setMine(true); }} disabled={busy}>내 공개 배치</button>}
        <button type="button" className="project-inline" aria-label="닫기" disabled={busy}
          onClick={() => dialog.current?.close()}><X size={20} aria-hidden="true" /></button>
      </div>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
    <div className="pub-body">
      {!mine && source !== "mine" && <PublishForm source={source} busy={busy} perform={perform} published={id => {
        setPublished(id); setMine(true); refresh("컬렉션에 공개했습니다."); dialog.current?.scrollTo(0, 0);
      }} />}
      {mine && !entries && !error && <p role="status">내 공개 배치를 불러오는 중입니다.</p>}
      {mine && entries?.length === 0 && <p>공개한 배치가 없습니다. 프로젝트에서 배치안을 선택하고 ‘컬렉션 공개’를 눌러 주세요.</p>}
      {mine && entries?.map(entry => <ManageEntry key={entry.id} entry={entry} busy={busy}
        perform={perform} completed={refresh} onRevision={onRevision} />)}
    </div>
  </dialog>;
}
