import { SITE_NAME } from "@/lib/brand";
import type { Metadata } from "next";
import { lightOriginTheme } from "@montage-ui/theme";
import "@seed-design/css/base.css";
import type { CSSProperties, ReactNode } from "react";
import "wanted-sans/fonts/webfonts/variable/complete/WantedSansVariable.css";
import "../styles/fonts.css";
import "../styles/tokens.css";
import "../styles/components.css";
import "./app.css";
import "./screens.css";
import "../styles/interface.css";
import { AppProviders } from "@/components/feedback/AppProviders";
import WorkspaceGate from "@/components/workspace/WorkspaceGate";

// Keep typography on the server. The shared light palette is defined in interface.css.
const { typography } = lightOriginTheme;
const typeScale = {
  "--ui-body": typography.body2.fontSize,
  "--ui-leading": typography.body2.lineHeight,
} as CSSProperties;

export const metadata: Metadata = {
  title: `${SITE_NAME} · 실내외 공간 설계 스튜디오`,
  description: "실측 도면으로 공간을 만들고 가구를 배치한 뒤 3D로 체험하고 운영 동선을 비교하세요.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ko" data-seed-color-mode="light-only" style={typeScale}>
      <body className="et-root">
        <AppProviders><WorkspaceGate>{children}</WorkspaceGate></AppProviders>
      </body>
    </html>
  );
}
