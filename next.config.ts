import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["@resvg/resvg-js", "pg-boss", "postgres"],
  experimental: { serverActions: { bodySizeLimit: "200mb" } },
  outputFileTracingIncludes: { "/**": ["./assets/**/*"] },
};

export default nextConfig;
