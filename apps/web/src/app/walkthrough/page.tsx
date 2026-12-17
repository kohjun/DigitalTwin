import BundlePage from "@/components/walkthrough/BundlePage";
import { redirect } from "next/navigation";

export const metadata = { title: "실내 둘러보기 (개발용)" };

type Search = { bundle?: string | string[]; layout?: string | string[]; mode?: string | string[]; profile?: string | string[] };

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? null;

/** 개발용 검증 화면: /walkthrough?bundle=<slug>[&layout=demo][&mode=tp|dollhouse][&profile=whitebox] */
export default async function Page({ searchParams }: { searchParams: Promise<Search> }) {
  if (process.env.NODE_ENV === "production") redirect("/examples/hall-terrace");
  const params = await searchParams;
  return <BundlePage bundle={first(params.bundle)} layout={first(params.layout)} mode={first(params.mode)} profile={first(params.profile)} />;
}
