import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { getApprovalPolicy, setApprovalPolicy } from "@/lib/approvals";
import { db, schema } from "@/lib/db";
import { and, eq } from "drizzle-orm";

const Body = z.object({
  thresholds: z.object({
    quote_cents: z.number().int().min(0).max(100_000_000), discount_pct: z.number().min(0).max(100),
    expense_cents: z.number().int().min(0).max(100_000_000), refund_cents: z.number().int().min(0).max(100_000_000),
  }).partial().optional(),
  default_expiry_days: z.number().int().min(1).max(60).optional(),
  delegate: z.object({
    user_id: z.string().uuid(), until: z.string().datetime({ offset: true }).nullable(), max_cents: z.number().int().min(0).nullable(), kinds: z.array(z.string().max(60)).max(30),
  }).nullable().optional(),
});

export const GET = route(async () => {
  await requireSession("viewer");
  const users = await db().select({ id: schema.users.id, name: schema.users.name, role: schema.users.role }).from(schema.users).where(and(eq(schema.users.active, true)));
  return json({ policy: await getApprovalPolicy(), users });
});

/** Thresholds, expiry and the delegate: owner only (no hard-coded limits anywhere else). */
export const PUT = route(async (req: Request) => {
  await requireSession("owner");
  const b = await parseBody(req, Body);
  return json({ policy: await setApprovalPolicy(b), message: "Сохранено" });
});
