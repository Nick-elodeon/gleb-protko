import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // No `output: "standalone"`: the image ships the whole tree (node_modules, src, scripts) for the worker and migrations anyway,
  // and Railway/`next start` warns that the two do not work together.
  serverExternalPackages: ["@resvg/resvg-js", "pg-boss", "postgres"],
  experimental: { serverActions: { bodySizeLimit: "200mb" } },
  outputFileTracingIncludes: { "/**": ["./assets/**/*"] },
};

export default nextConfig;
