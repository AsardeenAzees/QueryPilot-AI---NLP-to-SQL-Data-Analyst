import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingIncludes: { "/api/query": ["./config/datasets/ipl.json", "./config/semantic/ipl.json"] },
  poweredByHeader: false,
  experimental: { serverActions: { bodySizeLimit: "1mb" } },
};

export default nextConfig;
