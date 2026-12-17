import {useEffect,useRef} from "react";
import {Play,RefreshCw,X} from "lucide-react";
import type {SyncTarget,TourRecord} from "@/lib/projectSync";
import TeamLink from "../assistant/TeamLink";
import type {TourPaths} from "./useTourPaths";
import type {TourPath} from "./tour-path";

function lengthText(path:TourPath){
  return Math.round(path.duration)+"초 · "+new Set(path.frames.map(f=>f.point.level)).size+"개 층";
}
function stamp(record:TourRecord){
  return lengthText(record.path)+" · "+new Date(record.updated_at).toLocaleString("ko-KR",{
    month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",
  });
}

type Props={paths:TourPaths;target:SyncTarget;close:()=>void;ready:boolean;
  watch:(path:TourPath,peer?:TourRecord)=>void};

export default function TourPathLibrary({paths,target,watch,close,ready}:Props){
  const modal=useRef<HTMLDialogElement>(null);
  const {index,mine,busy,pending,conflict,warning}=paths;
  const shared=index?.team??[];
  useEffect(()=>{
    const dialog=modal.current!;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  return <dialog className="av-path-library" aria-label="둘러보기 경로" ref={modal}
    onKeyDown={e=>e.stopPropagation()} onCancel={e=>{e.preventDefault();e.stopPropagation();close();}}>
    <header>
      <h2>둘러보기 경로</h2>
      <button type="button" aria-label="경로 새로고침" title="경로 새로고침" disabled={busy} onClick={paths.refresh}><RefreshCw size={17}/></button>
      <button type="button" aria-label="경로 관리 닫기" onClick={close}><X size={19}/></button>
    </header>
    {busy && <p role="status">{index?"경로 동기화 중…":"저장한 경로를 불러오는 중…"}</p>}
    {warning && <p role="alert">{warning}</p>}
    {index && <>
      {pending && !busy && <section className="av-unsent">
        <strong>{conflict?"다른 기기에서 내 경로가 바뀌었어요":"이 기기에 저장 대기 중인 경로가 있어요"}</strong>
        <p>{lengthText(pending.path)} · 서버에 저장하면 이 경로가 내 최신 비공개 경로가 돼요.</p>
        <div className="av-path-actions">
          <button disabled={!ready} onClick={()=>watch(pending.path)}>임시 경로 재생</button>
          {index.can_edit && <button className="av-trace" onClick={paths.retry}>{conflict?"이 기기 경로로 교체":"다시 저장"}</button>}
          <button onClick={paths.discard}>임시 경로 버리기</button>
        </div>
      </section>}
      <section>
        <h3>내 경로{mine && <small>{mine.shared?"팀 공유 중":"비공개"}</small>}</h3>
        {mine && <><p>{stamp(mine)}</p>
          <div className="av-path-actions">
            <button disabled={busy || !ready} onClick={()=>watch(mine.path)}><Play size={14}/>내 경로 재생</button>
            {index.can_edit && !pending && <button className="av-trace" disabled={busy} onClick={paths.share}>
              {mine.shared?"공유 중지":"팀에 공유"}</button>}
            {mine.shared && <TeamLink target={target} view="walk"/>}
          </div>
        </>}
        <p>{!index.can_edit?"보기 권한으로 공유된 경로를 재생할 수 있어요.":mine?
          "새 경로를 저장하면 기존 기록을 교체하고 팀 공유를 중지해요.":
          "직접 둘러보기에서 기록한 경로는 이 장면에 비공개로 저장돼요."}</p>
        {paths.hasLegacy && index.can_edit && !pending &&
          <button className="av-import-previous" disabled={busy} onClick={paths.importPrevious}>이전 경로 가져오기</button>}
      </section>
      <section>
        <h3>팀원이 공유한 경로</h3>
        {!shared.length && <p>이 장면에 공유된 팀원 경로가 없어요.</p>}
        {shared.map(record=><div className="av-team-route" key={record.id}>
          <div><strong>{record.author}</strong><p>{stamp(record)}</p></div>
          <button disabled={!ready || busy} aria-label={record.author+" 경로 재생"}
            onClick={()=>watch(record.path,record)}><Play size={14}/>재생</button>
        </div>)}
      </section>
    </>}
  </dialog>;
}
