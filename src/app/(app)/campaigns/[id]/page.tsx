import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { segmentContacts } from "@/lib/crm/service";
import { channelConfigured } from "@/lib/crm/channels";
import { CHANNEL_LABEL, fillTemplate } from "@/lib/crm/constants";
import { isUuid } from "@/lib/http";
import { getSession } from "@/lib/auth";
import { dm } from "@/lib/time";
import { PageHeader, Pill } from "@/components/ui";
import { waHref } from "@/components/ui/contact-link";
import { CampaignActions } from "@/components/campaigns/forms";
import { PrepareButton } from "@/components/campaigns/prepare-button";

export const dynamic = "force-dynamic";
const STATUS = { draft: ["Черновик", "neutral"], scheduled: ["Запланирована", "neutral"], sending: ["Отправляется", "neutral"], sent: ["Отправлена", "ok"], failed: ["Ошибка", "bad"], prepared: ["Подготовлена вручную", "neutral"] } as const;

export default async function CampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const [c] = await db().select().from(schema.campaigns).where(eq(schema.campaigns.id, id));
  if (!c) notFound();
  const session = await getSession();
  const people = await segmentContacts(c.business, c.segment, c.channel);
  const ready = channelConfigured(c.business, c.channel);
  const [label, tone] = STATUS[c.status];
  const shown = people.slice(0, 200);
  const error = (c.stats as { error?: string }).error;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader back={{ href: "/campaigns", label: "Рассылки" }} title={c.name}
        sub={`${CHANNEL_LABEL[c.channel]}, ${c.sentAt ? `отправлена ${dm(c.sentAt, true)}` : `создана ${dm(c.createdAt)}`}`} actions={<Pill tone={tone}>{label}</Pill>} />
      {error && <p role="alert" className="mb-4 rounded-lg border border-bad/40 bg-bad/10 px-3 py-2.5 text-sm">{error}</p>}
      <section className="card mb-4 p-5">
        <h2 className="mb-2 font-semibold">Текст</h2>
        <p className="whitespace-pre-wrap text-sm">{c.text}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <CampaignActions id={c.id} status={c.status} isOwner={session?.role === "owner"} />
          {!ready && ["draft", "scheduled"].includes(c.status) && <PrepareButton id={c.id} />}
          {c.status === "prepared" || !ready ? <a className="btn-ghost min-h-[44px]" href={`/api/campaigns/${c.id}/recipients`}>Скачать список (CSV)</a> : null}
        </div>
      </section>
      <section className="card">
        <div className="border-b border-line px-5 py-3"><h2 className="font-semibold">Получатели <span className="num font-normal text-muted">{people.length}</span></h2>
          <p className="mt-0.5 text-xs text-muted">Только клиенты, которые дали согласие на рассылки в этом канале.</p></div>
        {people.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-muted">Под условия рассылки никто не попадает. Ослабьте условия или проверьте, что у клиентов отмечено согласие.</p>
        ) : (
          <ul className="divide-y divide-line">
            {shown.map((p) => {
              const text = fillTemplate(c.text, { имя: p.name.split(" ")[0] });
              const wa = c.channel === "whatsapp" ? waHref(p.phone, text) : null;
              return (
                <li key={p.id} className="flex items-center gap-3 px-5 py-2.5 text-sm">
                  <Link href={`/crm/contacts/${p.id}`} className="min-w-0 flex-1 truncate font-medium hover:text-primary">{p.name}</Link>
                  <span className="num hidden text-muted sm:block">{p.phone ?? p.email ?? ""}</span>
                  {wa && <a href={wa} target="_blank" rel="noreferrer" className="btn-ghost min-h-[44px] px-3 text-xs">WhatsApp</a>}
                </li>
              );
            })}
          </ul>
        )}
        {people.length > shown.length && <p className="border-t border-line px-5 py-3 text-xs text-muted">Показаны первые {shown.length} из {people.length}. Весь список скачайте в CSV.</p>}
      </section>
    </div>
  );
}
