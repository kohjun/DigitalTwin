import { SITE_NAME } from "@/lib/brand";
import SubscriptionDesk from "@/components/workspace/SubscriptionDesk";

export const metadata = { title: `팀 구독 관리 · ${SITE_NAME}`, robots: { index: false, follow: false } };
export default function BillingPage() { return <SubscriptionDesk />; }
