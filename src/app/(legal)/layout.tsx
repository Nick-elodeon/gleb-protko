import type { Metadata } from "next";

/** Public legal pages (no login): indexable, unlike the client-link zone. Language comes per page (?lang= / Accept-Language). */
export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: true, follow: true }, referrer: "strict-origin-when-cross-origin" };

export default function LegalLayout({ children }: { children: React.ReactNode }) { return children; }
