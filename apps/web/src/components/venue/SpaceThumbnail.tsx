"use client";

import { FileText, Image as ImageIcon, Sparkles } from "lucide-react";
import type { BundleSummary } from "@/components/walkthrough/source";
import { api } from "@/lib/api";
import type { LayoutBrief, VenueOut } from "@/lib/api";

interface SpaceThumbnailProps {
  venue?: VenueOut | null;
  bundle?: BundleSummary | null;
  layout?: LayoutBrief;
  venueType?: string;
  preferHero?: boolean;
  className?: string;
}

/** 등록된 사진·3D 번들이 아직 없는 공간을 위한 유형별 건축 아이소메트릭 SVG 일러스트 */
function IsometricPlaceholder({ venueType }: { venueType: string }) {
  const palette: Record<string, { bg1: string; bg2: string; wall: string; wallDark: string; floor: string; accent: string }> = {
    party_room: { bg1: "#181926", bg2: "#262238", wall: "#332e48", wallDark: "#242036", floor: "#524338", accent: "#f0a957" },
    hall: { bg1: "#f1f5fb", bg2: "#e2ebf8", wall: "#cbd8ee", wallDark: "#b3c5e4", floor: "#ffffff", accent: "#2457c5" },
    cafe: { bg1: "#faf5ef", bg2: "#efe4d6", wall: "#dfd0bc", wallDark: "#cbb79e", floor: "#f8f3ec", accent: "#a4643b" },
    exhibition: { bg1: "#f2f6f9", bg2: "#e3ecf3", wall: "#c7d7e6", wallDark: "#aec3d7", floor: "#ffffff", accent: "#0f766e" },
    other: { bg1: "#f3f5f8", bg2: "#e5e9f0", wall: "#cdd4df", wallDark: "#b5bfce", floor: "#ffffff", accent: "#475569" },
  };
  const c = palette[venueType] ?? palette.other;
  return (
    <svg viewBox="0 0 480 300" className="mn-thumb__svg" aria-hidden="true">
      <defs>
        <linearGradient id={`bg-${venueType}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={c.bg1} />
          <stop offset="100%" stopColor={c.bg2} />
        </linearGradient>
        <pattern id={`grid-${venueType}`} width="24" height="24" patternUnits="userSpaceOnUse">
          <path d="M 24 0 L 0 0 0 24" fill="none" stroke={c.accent} strokeOpacity="0.08" strokeWidth="1" />
        </pattern>
      </defs>
      <rect width="480" height="300" fill={`url(#bg-${venueType})`} />
      <rect width="480" height="300" fill={`url(#grid-${venueType})`} />
      {/* Isometric room base */}
      <g transform="translate(240, 162)">
        {/* Floor */}
        <polygon points="0,-54 128,12 0,78 -128,12" fill={c.floor} stroke={c.wallDark} strokeWidth="1.5" />
        {/* Left wall */}
        <polygon points="-128,12 0,-54 0,-116 -128,-50" fill={c.wall} stroke={c.wallDark} strokeWidth="1.5" />
        {/* Right wall */}
        <polygon points="0,-54 128,12 128,-50 0,-116" fill={c.wallDark} stroke={c.wallDark} strokeWidth="1.5" />
        {/* Accent furniture blocks */}
        <polygon points="-44,4 -8,-14 14,-3 -22,15" fill={c.accent} fillOpacity="0.88" />
        <polygon points="-44,4 -22,15 -22,26 -44,15" fill={c.accent} fillOpacity="0.62" />
        <polygon points="14,-3 -22,15 -22,26 14,8" fill={c.accent} fillOpacity="0.45" />
        {/* Secondary prop block */}
        <polygon points="28,14 58,-1 78,9 48,24" fill={c.accent} fillOpacity="0.35" stroke={c.accent} strokeWidth="1" />
        {/* Subtle floor grid lines */}
        <line x1="-64" y1="-21" x2="64" y2="45" stroke={c.accent} strokeOpacity="0.18" strokeDasharray="3 3" />
        <line x1="64" y1="-21" x2="-64" y2="45" stroke={c.accent} strokeOpacity="0.18" strokeDasharray="3 3" />
      </g>
    </svg>
  );
}

export function SpaceThumbnail({ venue, bundle, layout, venueType, preferHero = false, className }: SpaceThumbnailProps) {
  const bundleImage = preferHero ? bundle?.heroUrl ?? bundle?.thumbUrl : bundle?.thumbUrl ?? bundle?.heroUrl;
  const photoAsset = venue?.assets.find((a) => a.kind === "photo_ref");
  const planAsset = venue?.assets.find((a) => a.kind === "floor_plan" && typeof a.meta?.display_key === "string");

  const imageUrl = bundleImage ?? (photoAsset ? api.assetUrl(photoAsset.id) : planAsset ? api.assetUrl(planAsset.id) : null);
  const isBlueprint = !bundleImage && !photoAsset && Boolean(planAsset);
  const typeKey = venue?.venue_type ?? venueType ?? "other";

  if (!bundleImage && !photoAsset && layout && layout.object_count > 0) {
    return <div className={`mn-thumb mn-thumb--plan ${className ?? ""}`}>
      <img src={api.planThumbnail(layout)} alt={`${layout.name} r${layout.revision} 가구 배치 평면`}
        className="mn-thumb__img" loading="lazy" />
      <span className="mn-thumb__kind">{layout.name} · r{layout.revision}</span>
    </div>;
  }

  return (
    <div className={`mn-thumb ${isBlueprint ? "mn-thumb--plan" : ""} ${className ?? ""}`}>
      {imageUrl ? (
        <img
          src={imageUrl}
          alt={venue ? `${venue.name} 3D 공간 미리보기` : "3D 공간 미리보기"}
          className="mn-thumb__img"
          loading="lazy"
        />
      ) : (
        <IsometricPlaceholder venueType={typeKey} />
      )}
      <div className="mn-thumb__scrim" aria-hidden="true" />
      {bundleImage ? (
        <span className="mn-thumb__kind mn-thumb__kind--3d">
          <Sparkles className="et-ico et-ico--sm" aria-hidden="true" /> 고화질 3D
        </span>
      ) : photoAsset ? (
        <span className="mn-thumb__kind">
          <ImageIcon className="et-ico et-ico--sm" aria-hidden="true" /> 현장 사진
        </span>
      ) : planAsset ? (
        <span className="mn-thumb__kind">
          <FileText className="et-ico et-ico--sm" aria-hidden="true" /> 도면 미리보기
        </span>
      ) : null}
    </div>
  );
}
