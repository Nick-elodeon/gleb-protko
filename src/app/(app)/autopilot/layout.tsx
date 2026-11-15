import { guardNav } from "@/lib/page-guard";

export const dynamic = "force-dynamic";

/** Section guard: `can("nav.autopilot")` (see src/lib/page-guard.ts). */
export default async function Layout({ children }: { children: React.ReactNode }) {
  await guardNav("autopilot");
  return children;
}
