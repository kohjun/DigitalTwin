import { SITE_NAME } from "@/lib/brand";
import { CollectionGallery } from "./Gallery";

export const metadata = {title: `공간 컬렉션 · ${SITE_NAME}`};

export default async function CollectionPage({searchParams}: {
  searchParams: Promise<Record<string,string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const value = (key:string) => typeof params[key] === "string" ? params[key] : "";
  return <CollectionGallery initial={{
    q:value("q"), category:value("category"), saved:value("saved")==="true", liked:value("liked")==="true",
    place_key:value("place_key"), official_only:value("official_only")==="true",
  }}/>;
}
