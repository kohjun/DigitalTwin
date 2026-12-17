import type { NextConfig } from "next";

const apiUrl = process.env.EDT_API_URL ?? "http://127.0.0.1:4320";
const cloudHost = process.env.EDT_CLOUD_DEV_HOST;

const nextConfig: NextConfig = {
  // Allow just this checkout's HTTPS preview for Next's development resources.
  ...(process.env.NODE_ENV === "development" && cloudHost && /^[a-z0-9-]+-4310\.[a-z0-9.-]+$/.test(cloudHost)
    ? { allowedDevOrigins: [cloudHost] } : {}),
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
