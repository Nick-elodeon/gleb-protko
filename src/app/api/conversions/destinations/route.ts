import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { requireStepUp } from "@/lib/auth/totp";
import { route, json, parseBody } from "@/lib/http";
import { listDestinations, saveDestination } from "@/lib/conversions/state";

/** M6-4 / M6-5: conversion destinations. Reading — owner; connecting / changing — owner with 2FA step-up (fail-closed). */
export const GET = route(async () => json({ destinations: await listDestinations(await requireSession("viewer")) }));

export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = await parseBody(req, z.object({
    business: z.enum(["polar", "homestory"]), platform: z.enum(["meta", "google"]), externalAccountId: z.string().trim().min(5).max(30),
    loginAccountId: z.string().trim().max(30).nullable().optional(), actions: z.record(z.string(), z.string().max(30)).optional(), config: z.record(z.string(), z.string().max(30)).optional(),
    testEventCode: z.string().max(40).nullable().optional(), secret: z.string().max(20_000).nullable().optional(), code: z.string().max(20).nullable().optional(),
  }));
  await requireStepUp(s, { code: b.code, require2fa: true });
  const { code: _c, ...input } = b;
  return json({ destination: await saveDestination({ ...s, stepUpUntil: Date.now() + 60_000 }, input) });
});
