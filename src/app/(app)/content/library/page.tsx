import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { can } from "@/lib/auth/can";
import { getScope } from "@/lib/scope";
import { libraryResponse } from "@/lib/content/d/library-response";
import { LibraryView } from "./library-view";
import type { Resp } from "./library-types";
import { firstLibraryQuery, type LibrarySP } from "./first-query";

export const dynamic = "force-dynamic";

export default async function LibraryPage({ searchParams }: { searchParams: Promise<LibrarySP> }) {
  const s = await requireSession("viewer");
  const flags = await loadFeatureFlags();
  if (!flags["content.library"]) notFound();
  const scope = await getScope();
  const initial = await libraryResponse(s, firstLibraryQuery(await searchParams, scope)).catch(() => null);
  return <LibraryView scope={scope} businesses={s.businesses} writable={s.businesses.filter((b) => can(s, "content.write", { business: b }))} threads={flags["content.plan"] === true} video={flags["content.video"] === true}
    initial={initial as Resp | null} />;
}
