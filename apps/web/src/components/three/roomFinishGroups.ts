import type { BufferGeometry } from "three";
import type { Floor } from "../../lib/api";
import { nearestEdge } from "../../lib/plan-geometry.ts";
import { insideRing } from "../walkthrough/collision.ts";

/**
 * Both shell generators merge surfaces by material in (x, height, -y) metres.
 * Regroup indices on the private projected copy, leaving the UVs, openings,
 * measured slopes and vertex normals intact. Unstyled rooms share one batch.
 */
export function groupRoomFinishes(geometry:BufferGeometry, floor:Floor, styled:ReadonlySet<string>, walls=false) {
  if(!styled.size)return [undefined];
  const {position,normal}=geometry.attributes;
  const index=geometry.index;
  const groups=new Map<string|undefined,number[]>();
  for(let i=0;i<(index?.count??position.count);i+=3){
    const a=index?.getX(i)??i, b=index?.getX(i+1)??i+1, c=index?.getX(i+2)??i+2;
    // Sample just in front of the face so a shared wall has two independent finishes.
    const x=(position.getX(a)+position.getX(b)+position.getX(c))/3+(walls && normal ? normal.getX(a)*.004 : 0);
    const y=-(position.getZ(a)+position.getZ(b)+position.getZ(c))/3-(walls && normal ? normal.getZ(a)*.004 : 0);
    let room=floor.spaces.find(space=>insideRing(space.boundary,{x,y},true));
    if(walls && !room){
      // The domain exporter builds exterior wall bands outside the measured
      // footprint, using WALL_RENDER_THICKNESS_M when no width was measured.
      const edge=nearestEdge(floor.spaces,[x,y]);
      if(edge && edge.distance<=(floor.wall_thickness_m??.2)+.01)room=edge.space;
    }
    const key=room && room.kind!=="outdoor" && styled.has(room.id) ? room.id : undefined;
    const bucket=groups.get(key);
    if(bucket)bucket.push(a,b,c);
    else groups.set(key,[a,b,c]);
  }
  geometry.clearGroups();
  if(groups.size>1){
    const indices:number[]=[];
    let material=0;
    for(const bucket of groups.values()){
      geometry.addGroup(indices.length,bucket.length,material++);
      for(const v of bucket)indices.push(v);
    }
    geometry.setIndex(indices);
  }
  return groups.size ? Array.from(groups.keys()) : [undefined];
}
