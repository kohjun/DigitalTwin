import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { api, type ProjectLayout } from "@/lib/api";
import { collections, type CollectionItem } from "@/lib/collections";
import { failure, localTime, rentals, type Inquiry } from "@/lib/rentals";
import { Miniature } from "../collections/Miniature";

type Preview = Awaited<ReturnType<typeof collections.preview>>;
type Choice = { name: string; plan: ProjectLayout };
type Space = CollectionItem & { official: NonNullable<CollectionItem["official"]> };

export function InquiryForm({ entry }: { entry: string }) {
  const [item, setItem] = useState<Space>();
  const [choices, setChoices] = useState<Choice[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let mounted = true;
    Promise.all([collections.get(entry), api.projects()]).then(([{item}, projects]) => {
      if (!mounted) return;
      if (!item.official || item.mine) {
        setError("현재 이 배치에는 대관 문의를 보낼 수 없습니다.");
        return;
      }
      setItem({ ...item, official: item.official });
      setChoices(projects.flatMap(p => p.layouts.map(plan => ({name:p.name, plan}))));
    }).catch(e => { if (mounted) setError(failure(e)); });
    return () => { mounted = false; };
  }, [entry]);
  if (error) return <p role="alert">{error} <Link href="/collections?official_only=true">공식 공간 찾기</Link></p>;
  return item ? <Compose item={item} choices={choices}/> : <p role="status">공식 배치를 확인하고 있습니다.</p>;
}

function Compose({ item, choices }: { item: Space; choices: Choice[] }) {
  const router = useRouter();
  const host = item.official;
  const [selected, setSelected] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [draft, setDraft] = useState<Inquiry>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [flat, setFlat] = useState(false);
  const source = choices.find(c => c.plan.id === selected)?.plan;
  const view = source ? preview : item;
  const revision = source?.revision ?? item.revision;

  useEffect(() => {
    if (!source) return;
    let active = true;
    collections.preview(source.id, source.revision).then(v => { if (active) setPreview(v); })
      .catch(e => { if (active) setError(failure(e)); });
    return () => { active = false; };
  }, [source, attempt]);

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!view || busy) return;
    const data = new FormData(event.currentTarget);
    const field = (k: string) => String(data.get(k) ?? "").trim();
    const start = new Date(field("start") + "+09:00");
    const end = new Date(field("end") + "+09:00");
    if (!(start.getTime() > Date.now() && end > start)) {
      setError("시작 시각은 현재 이후로, 종료 시각은 시작 이후로 설정하세요.");
      return;
    }
    if (!field("contact") || !field("message")) {
      setError("연락처와 행사 목적을 입력하세요.");
      return;
    }
    setError("");
    setDraft({
      request_id: crypto.randomUUID(), host_id: host.id, host_version: host.version,
      starts_at: start.toISOString(), ends_at: end.toISOString(), guests: Number(field("guests")),
      contact: field("contact"), message: field("message"),
      equipment: host.inventory.map((v,i) => ({name: v.name, quantity: Number(field("stock" + i))}))
        .filter(v => v.quantity > 0),
      attachment: source && preview ? { layout_id: source.id, revision, preview_id: preview.preview_id } : null,
    });
    window.scrollTo(0,0);
  }

  async function send() {
    if (busy || !draft) return;
    setBusy(true);
    setError("");
    try {
      const receipt = await rentals.submit(draft);
      router.replace("/rentals?id=" + receipt.id);
    } catch (e) { setError(failure(e)); setBusy(false); }
  }

  return <>
    <div className="rd-heading">
      <div><p>{[item.place,item.branch,item.floor].filter(Boolean).join(" · ")}</p>
        <h1>{draft ? "보낼 내용 확인" : "대관 문의"}</h1></div>
      <Link href={"/collections/" + item.id}>공식 공간 보기</Link>
    </div>
    <div className="rd-columns">
      <section className="rd-reference">
        <div className="rd-figure">
          {view ? <Miniature item={view} plan={flat}/> : <p>{error ? "배치를 열 수 없습니다." : "배치 확인 중…"}</p>}
          {view && <button className="rd-button" onClick={()=>setFlat(!flat)}>{flat?"입체 보기":"평면 보기"}</button>}
        </div>
        <h2>{source ? "내 배치" : item.title} · r{revision}</h2>
        {view && <p>{view.tier} · {view.layout.objects.reduce((n,o)=>n+(o.seat_count ?? 0),0)}석</p>}
        <p>인증 호스트 · {host.business}</p>
        {host.notes && <p className="rd-note">{host.notes}</p>}
      </section>
      <section>
        <form className="rd-form" hidden={!!draft} onSubmit={review}>
          <label>첨부 배치
            <select value={selected} onChange={e => {setSelected(e.target.value); setPreview(undefined); setError("");}}>
              <option value="">공식 배치 · {item.title} · r{item.revision}</option>
              {choices.map(({name,plan})=><option key={plan.id} value={plan.id}>{name} · {plan.name} · r{plan.revision}</option>)}
            </select>
          </label>
          {source && <p>선택한 한 층의 구조와 가구만 첨부합니다. 실제 공간과 치수가 맞는지 확인해 주세요.</p>}
          {source && !view && error && <button type="button" className="rd-button" onClick={()=>{setError("");setAttempt(n=>n+1);}}>미리보기 재시도</button>}
          <div className="rd-pair">
            <label>시작 · 한국 시간<input type="datetime-local" name="start" required/></label>
            <label>종료 · 한국 시간<input type="datetime-local" name="end" required/></label>
          </div>
          <div className="rd-pair rd-contact">
            <label>인원 (명)<input type="number" min="1" max="100000" name="guests" required/></label>
            <label>회신 연락처<input name="contact" placeholder="이메일 또는 전화번호" maxLength={160} required/></label>
          </div>
          {!!host.inventory.length && <fieldset><legend>사용할 집기</legend>
            {host.inventory.map(({name,quantity},i)=><label key={name} className="rd-stock">
              <span>{name} <small>보유 {quantity}개</small></span>
              <input name={"stock"+i} type="number" disabled={!quantity} min={0} max={quantity} defaultValue={0}/>
            </label>)}
          </fieldset>}
          <label>행사 목적과 요청 사항<textarea name="message" rows={3} maxLength={1000} required
            placeholder="행사 내용과 준비할 사항을 알려주세요."/></label>
          <button className="rd-button rd-primary" disabled={!view || busy}>보낼 내용 확인</button>
        </form>
        {draft && <div className="rd-form">
          <h2>{host.business}에 보낼 문의</h2>
          <dl>
            <div><dt>이용 시간</dt><dd>{localTime(draft.starts_at)} ~<br/>{localTime(draft.ends_at)} (한국 시간)</dd></div>
            <div><dt>인원</dt><dd>{draft.guests}명</dd></div>
            <div><dt>요청 집기</dt><dd>{draft.equipment?.map(v=>v.name+" "+v.quantity+"개").join(", ") || "없음"}</dd></div>
            <div><dt>회신 연락처</dt><dd>{draft.contact}</dd></div>
            <div><dt>행사 내용</dt><dd>{draft.message}</dd></div>
          </dl>
          <p>전송하면 호스트에게 이 배치와 위 내용을 공유합니다. 견적을 받은 뒤 결제를 완료하면 예약됩니다.</p>
          <div className="rd-actions">
            <button className="rd-button" disabled={busy} onClick={()=>{setDraft(undefined);setError("");}}>수정하기</button>
            <button className="rd-button rd-primary" disabled={busy} onClick={send}>{busy ? "전송 중…" : "호스트에게 문의 보내기"}</button>
          </div>
        </div>}
        {error && <p role="alert">{error}</p>}
      </section>
    </div>
  </>;
}
