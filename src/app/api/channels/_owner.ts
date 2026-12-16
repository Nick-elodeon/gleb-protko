import { requireSession, HttpError, type Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";

/** «Каналы» are changed by the owner only (keys, pages, numbers). */
export async function channelsOwner(): Promise<Session> {
  const s = await requireSession("owner");
  if (!can(s, "integration.manage", {})) throw new HttpError(403, "Каналы подключает владелец.");
  return s;
}
