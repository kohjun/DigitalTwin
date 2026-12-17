import type {components} from "@edt/api-types";
import {request,requestResponse} from "@/lib/api";
import {verifyArchive} from "./archiveFile";
import type {Handoff} from "./designFiles";
import type {Choice,Project} from "./conversation";

type Schema=components["schemas"];
type Feedback=Schema["EditionComment"];
export type EditionSummary=Schema["EditionSummary"];
export type Edition=Schema["EditionDetail"];
export type PublicEdition=Schema["EditionPublicView"];
type Snapshot=Edition|PublicEdition;
export const decisions={comment:"의견",changes:"수정 요청",approved:"승인",issued:"검토 전"};
export const dateLabel=(iso:string)=>new Intl.DateTimeFormat("ko-KR",{
  timeZone:"Asia/Seoul",dateStyle:"long",timeStyle:"short"
}).format(new Date(iso));
export function issuedData({title,number,issued_at,note,images,floors,estimated}:Snapshot):Handoff{
  return {title,version:number,date:dateLabel(issued_at),note,images,floors,estimated};
}

const root=(id:string)=>"/studio/place-conversations/"+encodeURIComponent(id)+"/editions";
const reviewPath=(token:string)=>"/edition-reviews/"+encodeURIComponent(token);
const get=<T,>(path:string)=>request<T>(path,{cache:"no-store"});
const post=<T,>(path:string,body:unknown)=>request<T>(path,{
  method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),
});
export const editions={
  list:(id:string)=>get<EditionSummary[]>(root(id)),
  read:(id:string,n:number)=>get<Edition>(root(id)+"/"+n),
  publish:(project:Project,choice:Choice,{title,note,estimated,images,floors}:Handoff,request_id:string,model:Blob)=>{
    const form=new FormData();
    form.append("body",JSON.stringify({
      title,note,estimated,images,floors,request_id,expected_version:project.version,
      choice_key:choice.draft.id,revision:choice.revision,
    }));
    form.append("model",model,"archive.glb");
    return request<Edition>(root(project.venue_id)+"/archive",{method:"POST",body:form});
  },
  model:async(id:string,entry:Edition,signal?:AbortSignal)=>{
    if(!entry.archive)throw Error("3D 원본 보관을 시작하기 전 발행본이에요.");
    const response=await requestResponse(root(id)+"/"+entry.number+"/model",{cache:"no-store",signal});
    const bytes=await response.arrayBuffer();
    await verifyArchive(bytes,entry.archive);
    return bytes;
  },
  share:(id:string,n:number,days:number,allow_review:boolean)=>
    post<Schema["NewEditionShare"]>(root(id)+"/"+n+"/links",{days,allow_review}),
  revoke:(id:string,n:number,link:string)=>request<void>(root(id)+"/"+n+"/links/"+encodeURIComponent(link),{method:"DELETE"}),
  view:(token:string)=>get<PublicEdition>(reviewPath(token)),
  review:(token:string,body:Feedback)=>post<{ok:boolean}>(reviewPath(token),body),
};

export function issueError(cause:unknown){
  return cause instanceof Error && !(cause instanceof TypeError) ? cause.message : "연결을 확인하고 다시 시도해 주세요.";
}
export function targetLabel(data:Handoff,review:Feedback){
  const level=review.floor==null?undefined:data.floors[review.floor];
  const room=review.room==null?undefined:level?.rooms[review.room];
  const item=review.item==null?undefined:room?.items[review.item];
  return [level?.name,room?.name,item && (String(review.item!+1).padStart(2,"0")+" · "+item.name)]
    .filter(Boolean).join(" / ") || "발행본 전체";
}
