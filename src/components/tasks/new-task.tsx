"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api as request } from "@/lib/api-client";
import { DateTimeField } from "@/components/ui/date-time-field";
import { useToast } from "@/components/ui/toast";
import { useSubmit, useClientKey } from "@/components/crm/use-submit";
import { ContactPicker, type PickedContact } from "@/components/crm/contact-picker";
import { t } from "@/i18n";

type Scope = "all" | "polar" | "homestory";

export function NewTask({ scope, open }: { scope: Scope; open?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const key = useClientKey();
  const [shown, setShown] = useState(!!open);
  const [title, setTitle] = useState("");
  const [due, setDue] = useState<string | null>(null);
  const [biz, setBiz] = useState<string>(scope === "all" ? "" : scope);
  const [contact, setContact] = useState<PickedContact | null>(null);
  const past = due ? new Date(due) < new Date() : false;
  if (!shown) return <button type="button" className="btn-primary mb-5 min-h-[44px]" onClick={() => setShown(true)}>{t("tasks.newTask.novayaZadacha")}</button>;
  return (
    <form className="card mb-6 space-y-3 p-3" onSubmit={(e) => {
      e.preventDefault();
      void run(async () => {
        try {
          await request("/api/tasks", { method: "POST", body: { title, business: biz || null, dueAt: due, contactId: contact?.id ?? null, clientKey: key.get() } });
          key.renew(); setTitle(""); setDue(null); setContact(null); toast.ok(t("tasks.newTask.zadachaDobavlena")); router.replace("/tasks"); router.refresh();
        } catch (x) { toast.error(x, t("tasks.newTask.neUdalosDobavitZadachu")); }
      });
    }}>
      <div className="flex flex-wrap gap-2">
        <input required autoFocus aria-label={t("common.common.chtoSdelat")} className="input min-w-[220px] flex-1" placeholder={t("tasks.newTask.chtoSdelatNaprimerPerezvonit")} value={title} onChange={(e) => setTitle(e.target.value)} />
        <select aria-label={t("common.more.biznes")} className="input w-auto" value={biz} onChange={(e) => setBiz(e.target.value)}><option value="">{t("tasks.common.obschaya")}</option><option value="polar">Polar</option><option value="homestory">HomeStory</option></select>
      </div>
      <div className="flex flex-wrap items-start gap-2">
        <DateTimeField value={due} onChange={setDue} label={t("common.common.srok")} />
        <div className="min-w-[220px] flex-1"><ContactPicker value={contact} onChange={setContact} label={t("tasks.newTask.klientNeobyazatelno")} /></div>
      </div>
      {past && <p className="text-xs font-medium text-warn-text">{t("tasks.newTask.srokUzheProshelZadacha")}</p>}
      <div className="flex gap-2">
        <button className="btn-primary min-h-[44px]" disabled={busy || !title.trim()}>{busy ? t("common.common.sohranyayu") : t("tasks.common.dobavit")}</button>
        <button type="button" className="btn-quiet min-h-[44px]" onClick={() => { setShown(false); router.replace("/tasks"); }}>{t("common.common.otmena")}</button>
      </div>
    </form>
  );
}
