import { SITE_NAME } from "@/lib/brand";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { notFound } from "next/navigation";
import { catalog } from "./catalog";
import Studio from "./Studio";
import { readFurniture } from "./studioLayout";

export const metadata = { title: `조인어스 설계실 · ${SITE_NAME}` };

export default async function Page() {
  if (process.env.NODE_ENV !== "development") notFound();
  const dir = join(process.cwd(), "public/walkthrough/joinus");
  try {
    const [file, floor] = await Promise.all([
      readFile(join(dir, "room_props.glb")), readFile(join(dir, "collision.json"), "utf8"),
    ]);
    const data = JSON.parse(file.toString("utf8", 20, 20 + file.readUInt32LE(12)));
    const thumbnails: Record<string,string> = {};
    const directory=join(/* turbopackIgnore: true */ process.cwd(),"../../var/joinus-studio/catalog");
    await Promise.all(catalog.map(async ({id})=>{
      try {
        const image=await readFile(join(directory,id+".png"));
        thumbnails[id]="data:image/png;base64,"+image.toString("base64");
      } catch(error) {
        if ((error as NodeJS.ErrnoException).code!=="ENOENT") throw error;
      }
    }));
    // Older bundles still work without making a failed HTTP request for the optional bake.
    const lighting = await readFile(join(dir,"walk-lighting","maps.json"),"utf8").catch(error=>{
      if(error.code!=="ENOENT") throw error;
      return null;
    });
    return <Studio walkMaps={lighting ? JSON.parse(lighting) : undefined}
      thumbnails={thumbnails} original={readFurniture(data)} floor={JSON.parse(floor)} />;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return <main>조인어스 모델이나 도면을 찾을 수 없습니다. 로컬 번들을 확인해 주세요.</main>;
  }
}
