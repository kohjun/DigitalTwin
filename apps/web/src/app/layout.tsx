import type { Metadata } from "next";
import type { ReactNode } from "react";
import "../styles/fonts.css";
import "../styles/tokens.css";
import "../styles/components.css";
import "./app.css";
import "./screens.css";
import { AppProviders } from "@/components/feedback/AppProviders";

export const metadata: Metadata = {
  title: "AI Event Digital Twin",
  description: "행사장 디지털 트윈과 행사 시뮬레이션",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ko">
      <body className="et-root">
        <AppProviders>{children}</AppProviders>
      </body>
    </html>
  );
}
