import { SITE_NAME } from "@/lib/brand";
import { CollectionEntry } from "../Entry";

export const metadata = {title: `공개 배치 보기 · ${SITE_NAME}`};

export default async function EntryPage({params}: {params: Promise<{id:string}>}) {
  const {id} = await params;
  return <CollectionEntry key={id} id={id}/>;
}
