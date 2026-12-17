import type { NextConfig } from "next";

const apiUrl = process.env.EDT_API_URL ?? "http://127.0.0.1:4320";

const nextConfig: NextConfig = {
  output: process.env.EDT_STANDALONE_BUILD === "1" ? "standalone" : undefined,
  reactStrictMode: true,
  // Toss returns one-time credentials in the callback query string.
  logging: { incomingRequests: { ignore: [/\/billing\/return\/(?:success|fail)/] } },
  devIndicators: false,
  images: { localPatterns: [{ pathname: "/design/**", search: "" }] },
  // AI 지시 한 번이 모델 호출과 도구 실행으로 1분 넘게 걸릴 수 있어 프록시 대기 시간을 늘립니다(기본 30초).
  experimental: { proxyTimeout: 300_000, proxyClientMaxBodySize: "82mb" },
  async rewrites() {
    return [{ source: "/api/v1/:path*", destination: `${apiUrl}/v1/:path*` }];
  },
};

export default nextConfig;
