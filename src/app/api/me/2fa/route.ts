import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { qrSvg } from "@/lib/auth/qr";
import {
  confirmTwoFactorSetup, disableTwoFactor, regenerateBackupCodes, requireStepUp, startTwoFactorSetup, twoFactorState,
} from "@/lib/auth/totp";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("confirm"), code: z.string().trim().min(6).max(8) }),
  z.object({ action: z.literal("disable"), code: z.string().trim().max(20).optional() }),
  z.object({ action: z.literal("codes"), code: z.string().trim().max(20).optional() }),
]);

/** 2FA of the owner (wave 4). Other roles: not offered yet (SPEC §9.6). */
async function owner() {
  const s = await requireSession("viewer");
  if (s.role !== "owner") throw new HttpError(403, "Двухфакторный вход пока доступен только владельцу.");
  return s;
}

export const GET = route(async () => {
  const s = await owner();
  return json({ state: await twoFactorState(s.userId) });
});

export const POST = route(async (req: Request) => {
  const s = await owner();
  const b = await parseBody(req, Body);
  const state = await twoFactorState(s.userId);
  if (b.action === "start") {
    if (state.enabled) throw new HttpError(409, "Двухфакторный вход уже включён.");
    const { secret, uri } = await startTwoFactorSetup(s.userId, s.name);
    const svg = qrSvg(uri, 220);
    return json({ secret, uri, qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}` });
  }
  if (b.action === "confirm") {
    if (state.enabled) throw new HttpError(409, "Двухфакторный вход уже включён.");
    const { backupCodes } = await confirmTwoFactorSetup(s.userId, b.code);
    return json({ ok: true, backupCodes });
  }
  if (!state.enabled) throw new HttpError(409, "Двухфакторный вход выключен.");
  await requireStepUp(s, { code: b.code });
  if (b.action === "disable") {
    await disableTwoFactor(s.userId);
    return json({ ok: true });
  }
  return json({ ok: true, backupCodes: await regenerateBackupCodes(s.userId) });
});
