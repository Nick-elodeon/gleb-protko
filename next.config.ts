import type { NextConfig } from "next";

/**
 * Редиректы §3.4, фаза A. Временные (307): адреса остаются рабочими, можно откатить. Query исходной ссылки Next дописывает сам
 * (`/content/calendar?month=5` → `/content/plan?view=calendar&month=5`). `/decisions` не здесь и не удаляется: ссылки `?open=` живут в Telegram.
 */
export const LEGACY_REDIRECTS = [
  { source: "/crm", destination: "/inbox" },
  // the menu item «Клиенты» leads to /inbox; the address /clients itself is typed by people (live 21.11: it was a page without menu)
  { source: "/clients", destination: "/inbox" },
  { source: "/ads/ads", destination: "/ads" },
  { source: "/lab/content-ab", destination: "/lab?type=content" },
  { source: "/content", destination: "/content/plan" },
  { source: "/content/posts", destination: "/content/library" }, // round 4: «Посты» = the library of posts
  { source: "/content/calendar", destination: "/content/plan?view=calendar" },
  { source: "/content/approvals", destination: "/?f=content" },
  { source: "/marketing/assistant", destination: "/marketing" },
  { source: "/ads/history", destination: "/autopilot?f=ads" },
] as const;

/**
 * The build id the stale-tab guard compares (src/components/shell/stale-guard.tsx, GET /api/version). It comes from the image build
 * (Dockerfile ARG BUILD_ID = the git sha, .github/workflows/image.yml); the same value is the Next build id and is inlined into
 * both the server and the browser bundles. Without it (local builds) the value is "dev" on both sides, so nothing ever mismatches.
 */
const BUILD_ID = process.env.BUILD_ID?.trim() || undefined;

const nextConfig: NextConfig = {
  generateBuildId: async () => BUILD_ID ?? null,
  env: { NEXT_PUBLIC_BUILD_ID: BUILD_ID ?? "dev" },
  // No `output: "standalone"`: the image ships the whole tree (node_modules, src, scripts) for the worker and migrations anyway,
  // and Railway/`next start` warns that the two do not work together.
  serverExternalPackages: ["@resvg/resvg-js", "libheif-js", "pg-boss", "postgres", "imapflow", "mailparser", "nodemailer"],
  // middleware buffers request bodies up to 10 MB by default: bigger ones (Claude montage stills, the exported MP4 up to 200 MB)
  // reached the route «disturbed or locked» → 500
  experimental: { serverActions: { bodySizeLimit: "200mb" }, middlewareClientMaxBodySize: "220mb" },
  async redirects() {
    return LEGACY_REDIRECTS.map((r) => ({ ...r, permanent: false }));
  },
  outputFileTracingIncludes: { "/**": ["./assets/**/*"] },
};

export default nextConfig;
