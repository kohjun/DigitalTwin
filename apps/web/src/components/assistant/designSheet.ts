import type {Handoff} from "./designFiles";
import type {DesignRoom,DesignItem} from "./designReport";
import {entryIndex,type SurveyEntry,type SurveyFloor} from "./designSurvey.ts";
const escapeText=(s:string)=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");
const count=(items:DesignItem[])=>items.reduce((s,i)=>s+i.quantity,0);

function itemRow(item:DesignItem,index:number,entry?:SurveyEntry) {
  const swatch=/^#[0-9a-f]{6}$/i.test(item.color) ? '<i style="background:'+item.color+'"></i>' : "";
  const key=entry?escapeText(entry.code):String(index+1).padStart(2,"0");
  const source=entry?'<br>'+escapeText(entry.source):'';
  const mount=entry?.values["설치면에서 띄운 높이"];
  return '<tr><td>'+key+'</td><td><b>'+escapeText(item.name)+'</b><br>'+escapeText(item.style)+source+'</td>'+
    '<td>'+escapeText(item.material)+'<br>'+swatch+escapeText(item.color)+'</td><td>'+escapeText(item.size)+'</td>'+
    '<td>'+Number(item.x.toFixed(3))+', '+Number(item.y.toFixed(3))+'<br>'+Number(item.rotation.toFixed(1))+'°'+
    (mount?'<br>설치면 +'+mount+' mm':'')+'</td><td>'+item.quantity+'</td></tr>';
}
function surfaces(room:DesignRoom,index:number,survey?:SurveyFloor){
  const info=[["바닥",room.floor],["벽",room.wall],["천장",room.ceiling],
    ["밝기",room.brightness==null?"기본":room.brightness+"%"],["색온도",room.temperature==null?"기본":room.temperature+" K"]];
  const entries=survey?.entries.filter(e=>e.room===index && e.kind!=="furniture");
  return '<section class="room"><h3>'+escapeText(room.name)+' <span>'+escapeText(room.style)+'</span></h3><dl>'+
    info.map(([label,value])=>'<div><dt>'+label+'</dt><dd>'+escapeText(value)+'</dd></div>').join("")+'</dl>'+
    planned(entries)+'</section>';
}
function planned(entries?:SurveyEntry[]){
  if(!entries?.length)return "";
  return '<p class="measures">'+entries.map(e=>escapeText(e.code+" "+e.name+" · "+e.source+" "+
    Object.entries(e.values).map(([k,v])=>k+" "+v+" mm").join(", "))).join("<br>")+'</p>';
}
function list(room:DesignRoom,index:number,lookup:ReturnType<typeof entryIndex>){
  if(!room.items.length)return "";
  return '<section class="items"><h3>'+escapeText(room.name)+' <span>가구·조명·소품 '+count(room.items)+'개</span></h3>'+
    '<table><thead><tr><th>번호</th><th>품목 · 디자인</th><th>재질 · 본체 색상</th><th>가로 × 깊이 × 높이</th><th>중심 좌표 · 각도</th><th>수량</th></tr></thead><tbody>'+
    room.items.map((item,i)=>itemRow(item,i,lookup(index,i))).join("")+'</tbody></table></section>';
}
const css=`
*{box-sizing:border-box}
body{margin:0 auto;max-width:920px;background:white;color:#31281e;font-family:"Pretendard","Malgun Gothic",sans-serif;word-break:keep-all;overflow-wrap:anywhere;font-size:14px;line-height:1.55;padding:30px 5%}
header,footer,.floor{display:flex;justify-content:space-between;gap:14px;align-items:baseline;flex-wrap:wrap}
header{padding-bottom:14px;border-bottom:2px solid #694722}
header b{font-size:19px;letter-spacing:-.05em}
small,span,p,dt,footer{color:#715f4b}
h1,h2,h3,p,dl,dd{margin:0}
h1,h2,h3{letter-spacing:-.04em;break-after:avoid}
h1{font-size:28px;line-height:1.3;margin:20px 0 8px}
h2{font-size:20px}
h3{font-size:16px;margin-bottom:9px}
h3 span{font-size:13px;margin-left:6px;letter-spacing:0;font-weight:500}
p{font-size:13px}
.note{white-space:pre-wrap;margin-top:14px;padding:12px 15px;border-left:3px solid #bf9467;background:#fcf8f2;break-inside:avoid}
article+article{margin-top:35px;break-before:page}
.floor{margin:18px 0 12px;align-items:center;padding:8px 0;border-bottom:1px solid #dbc3a4;break-after:avoid}
.floor span{font-variant-numeric:tabular-nums;font-size:13px}
img{display:block;width:100%;height:auto;max-height:370px;object-fit:contain;margin:0 auto 12px}
.room{break-inside:avoid;margin-bottom:16px;background:#fbf6ed;border:1px solid #eadbc7;border-radius:11px;padding:13px 16px}
.measures{margin:8px 0 2px;font-size:12px;font-variant-numeric:tabular-nums}
dl{display:grid;grid-template-columns:repeat(3,minmax(0,1.35fr)) minmax(0,.8fr) minmax(0,.9fr);gap:10px}
dt{font-size:12px;margin-bottom:2px}
dd{font-weight:600;font-size:13px}
.items{margin-top:22px}
table{border-collapse:collapse;table-layout:fixed;font-size:12px;width:100%;font-variant-numeric:tabular-nums}
thead{display:table-header-group}
th,td{text-align:left;padding:7px 5px;border-bottom:1px solid #eadfce;vertical-align:middle}
th{background:#fbf6ed;border-top:1px solid #d6b68f}
th:first-child,th:last-child{width:7%}
th:nth-child(2){width:25%}
th:nth-child(3){width:19%}
th:nth-child(4){width:23%}
th:nth-child(5){width:19%}
tr{break-inside:avoid}
td:first-child{color:#95704a}
td:last-child,th:last-child{text-align:center}
i{display:inline-block;width:10px;height:10px;border-radius:50%;border:1px solid #82593155;margin-right:4px;vertical-align:baseline}
footer{border-top:1px solid #bea681;padding:10px 0;margin-top:26px;font-size:12px}
@media screen and (max-width:580px){
 body{padding:15px 12px;font-size:12px}
 header,footer,.floor{gap:3px}
 header b{font-size:16px}
 h1{font-size:21px}
 h2{font-size:18px}
 h3{font-size:14px}
 dl{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
 dd,dt,p,h3 span{font-size:11px}
 .room{padding:10px}
 table{font-size:10px}
 td,th{padding:5px 2px}
 td:nth-child(4){word-break:normal}
}
@page{size:A4 portrait;margin:14mm}
@media print{
 *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
 body{padding:0;max-width:none;font-size:10pt}
 h1{font-size:19pt}
 p,dd,h3 span{font-size:9pt}
 img{max-height:87mm}
 table{font-size:8.5pt}
 th,td{padding:5px 4px}
 .items{margin-top:14px}
 article+article{margin:0}
}
`;

// Only the visible specification and raster previews leave the editor.
// Do not serialize the project, source URLs, asset IDs or conversation.
export function designHtml(data:Handoff) {
  const version=data.version?" · v"+Number(data.version):"";
  const title=escapeText(data.title)+version;
  const articles=data.floors.map((floor,i)=>{
    const survey=data.survey?.[i];
    const lookup=entryIndex(survey);
    const src=data.images[i];
    const picture=src && /^data:image\/jpeg;base64,[a-z0-9+/]+=*$/i.test(src) ?
      '<img src="'+src+'" alt="'+escapeText(floor.name)+' 3D 배치도">' : data.version?'<p>이 층은 3D 이미지 없이 발행됐습니다.</p>':"";
    return '<article><div class="floor"><h2>'+escapeText(floor.name)+'</h2><span>공간 '+floor.rooms.length+
      '개 · 가구와 소품 등 '+floor.rooms.reduce((sum,r)=>sum+count(r.items),0)+'개</span></div>'+picture+
      (survey?'<p>'+escapeText([survey.coverage,...survey.alerts].join(" · "))+'</p>':"")+
      floor.rooms.map((room,r)=>surfaces(room,r,survey)).join("")+planned(survey?.entries.filter(e=>e.room==null))+
      '<p>좌표는 각 층 도면의 원점을 기준으로 한 X, Y 위치(m)입니다. 색상은 조명 적용 전 본체 기준입니다.</p>'+
      floor.rooms.map((room,r)=>list(room,r,lookup)).join("")+'</article>';
  }).join("");
  return '<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">'+
    '<title>'+title+' · 디자인 사양서</title><style>'+css+'</style></head><body>'+
    '<header><b>DreyfussLab</b><span>최종 디자인 사양서'+version+' · '+escapeText(data.date)+'</span></header>'+
    '<h1>'+title+'</h1><p>'+data.floors.length+'개 층 · '+(data.estimated?"추정 치수가 포함되어 있어요. ":"")+
    '제작과 설치 전 현장 치수를 확인해 주세요.</p>'+
    (data.note.trim()?'<div class="note"><b>전달 메모</b><br>'+escapeText(data.note.trim())+'</div>':"")+articles+
    '<footer><b>DreyfussLab</b><span>'+title+' · '+escapeText(data.date)+'</span></footer></body></html>';
}
