"use client";
import { useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { LanguagePicker, type LangCode } from "@/components/content/language-picker";

/**
 * «Threads из идеи» (SA CAL D4): a Threads draft from the idea, no AI and no cost — the analyst's Threads text or the idea's own words.
 * One draft per idea: a second press opens the same draft. Nothing is published.
 */
export function ThreadsFromIdeaButton({ ideaId, ideaLanguage }: { ideaId: string; /** the idea's language: shown with a choice; another language = a new post on the topic only */ ideaLanguage?: LangCode | null }) {
  const [lang, setLang] = useState<LangCode>(ideaLanguage ?? "lv");
  const toast = useToast();
  const [state, setState] = useState<"idle" | "busy">("idle");
  const [done, setDone] = useState<{ weekStart: string; created: boolean } | null>(null);
  async function go() {
    setState("busy");
    try {
      const r = await api<{ id: string; weekStart: string; created: boolean }>("/api/content/plan", { method: "POST", body: { action: "threads", id: ideaId, ...(ideaLanguage && lang !== ideaLanguage ? { language: lang } : {}) } });
      setDone(r);
      toast.ok(r.created ? t("content.threadsFromIdea.created") : t("content.threadsFromIdea.exists"));
    } catch (e) { toast.error(e); }
    setState("idle");
  }
  return (
    <div className="space-y-1" data-testid="threads-from-idea">
      {done ? (
        <p role="status" className="text-sm">
          {t("content.threadsFromIdea.inWeek", { week: done.weekStart.split("-").reverse().join(".") })}{" "}
          <Link className="font-bold text-primary" href="/content/threads">{t("content.threadsFromIdea.open")}</Link>
        </p>
      ) : (
        <>
        {ideaLanguage && <LanguagePicker compact label={t("content.planBoard.yazykPosta")} value={lang} onChange={setLang} />}
        <button type="button" className="btn-ghost px-3" disabled={state !== "idle"} onClick={go}>
          {state === "busy" ? t("content.threadsFromIdea.working") : t("content.threadsFromIdea.button")}
        </button>
        </>
      )}
      <p className="text-micro text-muted">{t("content.threadsFromIdea.hint")}</p>
    </div>
  );
}
