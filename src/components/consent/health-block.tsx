import { and, asc, eq, gt } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { healthBadge } from "@/lib/health/service";
import { canSeeBadge, canSeeDetails } from "@/lib/health/access";
import { fmt } from "@/lib/format";
import { HealthBadgePill } from "./health-badge";
import { WaiverDetailsPanel, WaiverLinkButton } from "./health-client";

/**
 * «Здоровье» in the client card (Polar): the badge and its validity for everybody who may see the badge; the link to the
 * questionnaire; the answers and the decision only for `health.details.read` (and only after a step-up code).
 */
export async function HealthBlock({ contactId }: { contactId: string }) {
  const session = await getSession();
  if (!canSeeBadge(session)) return null;
  const info = await healthBadge(contactId);
  const [next] = await db().select({ id: schema.bookings.id, at: schema.bookings.startsAt }).from(schema.bookings)
    .where(and(eq(schema.bookings.contactId, contactId), eq(schema.bookings.status, "booked"), gt(schema.bookings.startsAt, new Date()))).orderBy(asc(schema.bookings.startsAt)).limit(1);
  const details = canSeeDetails(session);
  return (
    <section className="card p-4" aria-labelledby="health-h" data-testid="health-block">
      <h3 id="health-h" className="mb-2 text-label font-semibold uppercase tracking-wide text-muted">Здоровье</h3>
      <div className="flex flex-wrap items-center gap-2"><HealthBadgePill badge={info.badge} expired={info.expired} />
        {info.validUntil && <span className="text-xs text-muted">{info.expired ? "действовала до" : "действует до"} {fmt(new Date(`${info.validUntil}T12:00:00Z`), "d MMM yyyy")}{info.version ? ` · ${info.version}` : ""}</span>}</div>
      {info.badge === "none" && next && <p className="mt-2 text-sm text-warn">Ближайший визит {fmt(next.at, "d MMM, HH:mm")}, анкеты нет.</p>}
      <div className="mt-3 space-y-2">
        <WaiverLinkButton contactId={contactId} bookingId={next?.id ?? null} label={info.badge === "none" ? "Отправить ссылку на анкету" : "Новая ссылка на анкету"} />
        {details && info.waiverId && !info.expired && <WaiverDetailsPanel waiverId={info.waiverId} />}
      </div>
    </section>
  );
}
