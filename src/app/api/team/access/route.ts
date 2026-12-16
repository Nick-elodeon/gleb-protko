import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody } from "@/lib/http";
import { JOBS } from "@/lib/db/schema";
import { cleanSections } from "@/lib/auth/sections";
import { describeAccess } from "@/lib/team/access";
import { t } from "@/i18n";

/** «Что увидит и сможет человек» для набора настроек, ещё не сохранённых (предпросмотр в форме приглашения и в карточке). */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  assertCan(s, "user.manage", {}, t("team.api.onlyOwnerSee"));
  const b = await parseBody(req, z.object({
    job: z.enum(JOBS), role: z.enum(["owner", "manager", "staff", "viewer"]).optional(),
    businesses: z.array(z.enum(["polar", "homestory"])).min(1),
    flags: z.object({ finance: z.boolean(), health: z.boolean(), export: z.boolean(), approve: z.boolean() }).partial().optional(),
    approveLimitEur: z.number().min(0).max(1_000_000).nullable().optional(),
    sections: z.object({ allow: z.array(z.string().max(30)).max(30), grant: z.array(z.string().max(30)).max(30).optional() }).nullable().optional(),
  }));
  const f = b.flags ?? {};
  return json(await describeAccess({
    job: b.job, role: b.role, businesses: b.businesses, sections: cleanSections(b.sections), approveLimitCents: b.approveLimitEur == null ? null : Math.round(b.approveLimitEur * 100),
    flags: { finance: !!f.finance, health: !!f.health, export: !!f.export, approve: !!f.approve },
  }));
});
