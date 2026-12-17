import { SITE_NAME } from "@/lib/brand";
import VenueList from "@/components/venue/VenueList";

export const metadata = { title: `공간 스튜디오 · ${SITE_NAME}` };

export default function SpacesPage() {
  return <VenueList />;
}
