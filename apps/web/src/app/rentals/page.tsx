import { SITE_NAME } from "@/lib/brand";
import { RentalDesk } from "./RentalDesk";

export const metadata = { title: `대관 문의함 · ${SITE_NAME}` };

export default async function Page({ searchParams }: {
  searchParams: Promise<{ entry?: string; id?: string }>;
}) {
  const { entry, id } = await searchParams;
  return <RentalDesk entry={typeof entry === "string" ? entry : ""} initial={typeof id === "string" ? id : ""} />;
}
