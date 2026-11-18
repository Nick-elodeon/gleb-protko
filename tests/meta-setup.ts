/** Shared helpers of the Meta tests: an owner, a connected cabinet over the fake Graph, sessions. */
import { vi } from "vitest";
import { sql } from "drizzle-orm";
import type { Session } from "@/lib/auth";
import { fakeMeta, metaServer, TOKEN, type Server } from "./fixtures/meta/fake";

export const OWNER_ID = "00000000-0000-4000-8000-0000000000a1";
export const sess = (role: Session["role"], businesses: ("polar" | "homestory")[] = ["polar", "homestory"], job: Session["job"] = role === "owner" ? "owner" : "manager", userId = OWNER_ID): Session =>
  ({ userId, role, name: role, job, businesses, flags: { finance: role === "owner", health: false, export: false, approve: role === "owner" }, approveLimitCents: null, features: {} }) as unknown as Session;

export async function mkUsers() {
  const { db, schema } = await import("@/lib/db");
  await db().insert(schema.users).values([
    { id: OWNER_ID, email: "o@test.local", name: "Owner", passwordHash: "x", role: "owner", job: "owner" },
    { id: "00000000-0000-4000-8000-0000000000b1", email: "m@test.local", name: "Mgr", passwordHash: "x", role: "manager", job: "manager", businesses: ["polar"] },
  ]).onConflictDoNothing();
}

/** Install the fake Graph; returns the call log. */
export async function useMeta(s: Server = {}) {
  const http = await import("@/lib/integrations/http");
  const f = fakeMeta(metaServer(s));
  http.setMetaFetch(f.fetch);
  return f;
}

/** Owner + token connected + both cabinets enabled (`act_111` EUR/Riga bound by prefix, `act_222` USD). */
export async function connectedCabinets(o: { enable?: boolean } = {}) {
  await mkUsers();
  const { connectMetaAds } = await import("@/lib/integrations/meta/connect");
  const r = await connectMetaAds({ token: TOKEN, actor: { kind: "user", id: OWNER_ID } });
  if (o.enable !== false) {
    const { db, schema } = await import("@/lib/db");
    await db().update(schema.adAccounts).set({ syncEnabled: true });
    await db().execute(sql`select 1`);
  }
  return r;
}
