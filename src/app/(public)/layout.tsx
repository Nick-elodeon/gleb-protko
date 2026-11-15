import type { Metadata } from "next";
import { headers } from "next/headers";

/**
 * Public zone (wave 4, D-44): client pages without the panel — no navigation, no session, no panel providers.
 * The middleware sets the strict nonce CSP, no-referrer, noindex and no-store. Reading `headers()` keeps every page
 * dynamic, so Next puts the per-request nonce on its scripts (a static page would be blocked by the CSP).
 * Brand and language come per page through `<PublicShell business lang>` (`./_components/shell`).
 */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { default: "Polar Recovery Club · HomeStory", template: "%s" },
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
  referrer: "no-referrer",
  formatDetection: { telephone: false, email: false, address: false },
};

export default async function PublicLayout({ children }: { children: React.ReactNode }) {
  await headers();
  return <div className="min-h-screen bg-stone text-ink">{children}</div>;
}
