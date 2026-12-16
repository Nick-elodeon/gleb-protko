"use client";
import { useEffect, useState } from "react";
import clsx from "clsx";
import { t } from "@/i18n";
import { raw, roleForJob, type AccessView, type Biz, type Flags, type Job, type Role, type Sections } from "./team-api";

/** «Что увидит и сможет»: ответ сервера для набора настроек, которые ещё не сохранены (те же правила, что в панели). */
export function AccessBox({ job, role, businesses, flags, limitEur, sections, name }: { job: Job; role?: Role; businesses: Biz[]; flags: Flags; limitEur: string; sections?: Sections; name?: string }) {
  const [view, setView] = useState<AccessView | null>(null);
  const [failed, setFailed] = useState(false);
  const key = JSON.stringify([job, role, businesses, flags, limitEur, sections]);
  useEffect(() => {
    let live = true;
    const h = setTimeout(async () => {
      const lim = limitEur.trim() ? Number(limitEur.replace(",", ".")) : null;
      const r = await raw<AccessView>("/api/team/access", "POST", { job, role: role ?? roleForJob(job), businesses, flags, approveLimitEur: lim != null && Number.isFinite(lim) ? lim : null, sections: sections ?? null });
      if (!live) return;
      if (r.ok) { setView(r.data); setFailed(false); } else setFailed(true);
    }, 150);
    return () => { live = false; clearTimeout(h); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return (
    <section aria-label={t("team.access.title")} className="rounded-xl bg-stone p-3">
      <h3 className="text-small font-semibold text-muted">{name?.trim() ? t("team.access.titleFor", { name: name.trim() }) : t("team.access.title")}</h3>
      {failed && <p className="mt-1 text-small text-muted" role="status">{t("team.access.failed")}</p>}
      {view && (
        <>
          <ul className="mt-2 space-y-1 text-body">
            {view.lines.map((l) => (
              <li key={l.id} className={clsx("flex gap-2", !l.on && "text-muted")}><span aria-hidden className="w-4 shrink-0">{l.on ? "✓" : "–"}</span><span>{l.text}</span></li>
            ))}
          </ul>
          <p className="mt-2 text-small text-muted">{t("team.access.menuLine", { menu: view.menu.join(", ") })}</p>
        </>
      )}
    </section>
  );
}
