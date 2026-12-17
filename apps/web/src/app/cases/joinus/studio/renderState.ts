import stops from "./tourStops.json" with { type: "json" };

export const photoViews = ["hall", "lounge"];
const ids = stops.map(stop => stop.id);
if (new Set(ids).size !== ids.length || ids.some(id => !/^[a-z][a-z0-9_-]*$/.test(id)) ||
    !photoViews.every(id => ids.includes(id))) {
  throw new Error("투어 지점 ID를 확인해 주세요.");
}
export const renderViews = [...photoViews, ...ids.map(id => id + "-360")];

export type Job={job:string;status:"running"|"ready"|"error";error?:string;views:string[];total?:number};
export type Target={job:string;data:string};

// A completed photo may be available while the panorama is still rendering.
// A result belongs to a specific saved design, not just the last request.
export function renderState(data:string,target:Target,result:Job|undefined,view:string,tour:boolean,original:boolean) {
  const asset=view+(tour?"-360":"");
  const matched=data!=="[]" && target.data===data && result?.job===target.job && result.status!=="error";
  const current=!!(matched && result.views.includes(asset));
  const upgrade=!!(matched && result.status==="ready" && !current && tour && renderViews.includes(asset));
  const showBase=original || !current;
  return {asset,current,upgrade,showBase,job:showBase?"base":target.job};
}
