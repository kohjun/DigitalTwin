import type { Floor, LayoutDoc, PlacePreview, PlaceSketch, Point } from "@/lib/api";

// All floor plans keep local venue XY coordinates. Only the assembled walk uses global positions.
export type Level = {floor: Floor; doc: LayoutDoc; name: string; offset: Point; elevation: number; yard?: Yard|null};
export type FlightKind = "straight"|"turn"|"switchback"|"spiral"|"lift"|"ramp";
export type Flight = {from: number; to: number; start: Point; end: Point; width: number;
  kind?: FlightKind; axis?: Point; run?: number};
export type Connection = {levels: Level[]; flights: Flight[]};
export type Placement = {bottom: Point; top: Point; axis: Point; run: number; width: number; kind?: FlightKind};
export type UpperDraft = Placement & {name: string; sketch: PlaceSketch; rise: number; yard?: Yard|null};
export type SourceFile = {file:File;plan:boolean};
export type Upper = UpperDraft & Pick<Level,"floor"|"doc"> & {preview?: PlacePreview; initialSketch?: PlaceSketch; media?:SourceFile[]};
export type YardItem = {id:string; kind:"chair"|"table"|"sofa"|"bench"|"plant"; center:Point; angle:number};
export type Yard = {door: string; depth: number; width: number; kind?: "yard"|"parking"|"terrace"|"roof"; items?: YardItem[]};
export type LinkDraft = {levels: UpperDraft[]; yard?: Yard | null};
export type Links = {levels: Upper[]; yard?: Yard | null};

export function draftLinks(links: Links): LinkDraft {
  return {levels: links.levels.map(({name,sketch,rise,bottom,top,axis,run,width,kind,yard}) =>
    ({name,sketch,rise,bottom,top,axis,run,width,...(kind?{kind}:{}),...(yard?{yard}:{})})), yard:links.yard};
}
