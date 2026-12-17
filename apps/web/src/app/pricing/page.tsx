import { SITE_NAME } from "@/lib/brand";
import PublicPricing from "@/components/workspace/PublicPricing";

export const metadata = { title: `워크스페이스 요금제 · ${SITE_NAME}` };
export default function PricingPage() { return <PublicPricing />; }
