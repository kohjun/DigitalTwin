import stops from "./tourStops.json" with { type: "json" };

export type Stop = typeof stops[number];
export const byId = (id:string) => stops.find(p=>p.id===id)!;
export const lensShift = (id:string) => id==="hall" ? .042 : .01;
export const destinations = stops.filter(p=>!p.intermediate).map(p=>p.id);
export const bearing = (p:Stop) => Math.atan2(p.targetX-p.x,p.targetY-p.y);

// Old six-photo tours and in-progress renders can lack some connecting shots.
// Preserve the original direct links only while their route is incomplete.
const routes=[
  ["entrance","foyer","bar"], ["entrance","foyer","cross","lounge"],
  ["bar","cross","lounge"], ["bar","aisle","tables","hall"],
];
export function neighbors(id:string,enabled:string[]):string[]{
  if(!enabled.includes(id))return [];
  const links=new Set(byId(id).links.filter(next=>enabled.includes(next)));
  for(const route of routes){
    if(!route.includes(id))continue;
    const ready=route.filter(p=>enabled.includes(p)), i=ready.indexOf(id);
    if(i>0)links.add(ready[i-1]);
    if(i+1<ready.length)links.add(ready[i+1]);
  }
  return [...links];
}

// Use the aisle's own bearing at bends. On the straight section keep the
// visitor's look offset, including when traversing the route in reverse.
const onward:Record<string,string>={
  "entrance/lounge":"poker","entrance/bar":"hall","bar/hall":"billiards",
  "hall/bar":"entrance","bar/lounge":"poker","lounge/bar":"entrance",
  "foyer/bar":"aisle","cross/bar":"aisle","aisle/bar":"foyer",
  "tables/hall":"billiards","billiards/hall":"tables",
  "foyer/cross":"lounge","bar/cross":"lounge","lounge/cross":"foyer",
  "cross/lounge":"poker","poker/lounge":"cross",
  "bar/foyer":"entrance","cross/foyer":"entrance",
};
export function arrivalYaw(from:Stop,to:Stop,yaw:number){
  if(from.id===to.id)return yaw;
  if(to.links.length===1 || to.id==="entrance" || (to.id==="foyer" && from.id==="entrance"))return 0;
  const next=onward[from.id+"/"+to.id];
  if(next){
    const p=byId(next);
    return Math.atan2(p.x-to.x,p.y-to.y)-bearing(to);
  }
  return yaw+bearing(from)-bearing(to);
}
