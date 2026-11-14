import type { NextConfig } from "next";

const apiUrl = process.env.EDT_API_URL ?? "http://127.0.0.1:4320";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  devIndicators: false,
  // AI 지시 한 번이 모델 호출과 도구 실행으로 1분 넘게 걸릴 수 있어 프록시 대기 시간을 늘립니다(기본 30초).
  experimental: { proxyTimeout: 300_000 },
  async rewrites() {
    return [{ source: "/api/v1/:path*", destination: `${apiUrl}/v1/:path*` }];
  },
};

export default nextConfig;
