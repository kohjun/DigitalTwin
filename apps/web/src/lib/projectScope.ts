export type SyncTarget={venue:string;edition?:number;choice?:string;layout?:string;revision?:number;floor?:number};
export type TeamRequest=SyncTarget & {view:"sheet"|"walk"};

const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const natural=(n:string|null)=>n!==null && /^(0|[1-9]\d{0,8})$/.test(n);

export function teamPath(target:SyncTarget,view:TeamRequest["view"]){
  const params=new URLSearchParams({project:target.venue,teamView:view});
  if(target.edition){
    params.set("edition",String(target.edition));
    if(view==="walk" && target.floor!==undefined)params.set("floor",String(target.floor));
  }else if(view==="walk" && target.choice && target.revision!==undefined){
    params.set("choice",target.choice);
    params.set("revision",String(target.revision));
  }else if(view==="walk" && target.layout && target.revision!==undefined){
    return "/layouts/"+encodeURIComponent(target.layout)+"?teamView=walk&revision="+target.revision;
  }
  return "/?"+params;
}

// Only canonical, same-site project destinations can survive the sign-in redirect.
export function parseTeamPath(path:string):TeamRequest|undefined {
  if(!path.startsWith("/?"))return;
  const params=new URLSearchParams(path.slice(2));
  const venue=params.get("project"),view=params.get("teamView");
  if(!venue || !uuid.test(venue) || (view!=="walk" && view!=="sheet"))return;
  const edition=params.get("edition"),floor=params.get("floor");
  const choice=params.get("choice"),revision=params.get("revision");
  let target:TeamRequest;
  if(natural(edition) && Number(edition)>0){
    target={venue,view,edition:Number(edition)};
    if(view==="walk" && natural(floor))target.floor=Number(floor);
  }else if(view==="walk" && choice && uuid.test(choice) && natural(revision)){
    target={venue,view,choice,revision:Number(revision)};
  }else return;
  if(teamPath(target,view)===path)return target;
}
