import type {SyncTarget} from "./projectScope";
import type {Source} from "../components/archviz/World";
import {pathStorageKey} from "../components/archviz/tour-path.ts";

// Edition geometry is immutable. Draft levels and yards can change without a
// new base layout revision. Ignore regenerated previews and rendering details.
export function syncSceneKey(target:SyncTarget,source:Pick<Source,"connection"|"editionId">,legacyKey:string){
  if(target.edition)return pathStorageKey(["edition",target.venue,target.edition,source.editionId]);
  const layout=target.layout??target.choice;
  if(!layout || target.revision===undefined)return legacyKey;
  const building=source.connection;
  const connection=building && (building.levels.length>1 || building.levels[0]?.yard) ? building : undefined;
  const levels=connection?.levels.map(({floor,doc,offset,elevation})=>({
    offset,elevation,spaces:floor.spaces.map(s=>[s.id,s.boundary,s.ceiling_m,s.kind]),
    openings:floor.openings??[],columns:floor.columns??[],fixed:floor.fixed_objects??[],
    overhead:floor.overhead_obstructions??[],doors:doc.door_states??[],
    objects:(doc.objects??[]).map(o=>[o.footprint,o.height_m,o.mount_offset_m??0,!!o.blocks_walking]),
  }));
  return pathStorageKey(["draft",target.venue,layout,target.revision,levels,connection?.flights]);
}
