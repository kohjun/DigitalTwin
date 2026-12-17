import { SITE_NAME } from "@/lib/brand";
import { HostDashboard } from "./HostDashboard";

export const metadata = { title: `호스트 관리 · ${SITE_NAME}` };

export default function HostPage() {
  return <HostDashboard />;
}
