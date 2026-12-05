"use client";
import { useState } from "react";
import type { IdeaChannel, IdeaEngineMeta } from "@/lib/content/ie/schema";
import { FIELD_NAME, IE_TEXT, enumLabel } from "@/lib/content/ie/labels";
import { IdeaScoreBars, IdeaScoreStrip } from "./idea-score-bars";

/**
 * The idea engine block of a plan idea: where it runs (network chips), the three bars, «кому / зачем / как зацепит» and the full
 * analysis with the ready drafts per channel folded away. Old ideas have no `ie` and never render this.
 */
const channelLabel = (c: IdeaChannel) => `${enumLabel("network", c.network)} · ${c.network === "threads" ? enumLabel("kind", c.kind) : enumLabel("format", c.format)}`;
const chip = "inline-flex items-center rounded-full border border-line bg-white px-2 py-0.5 text-micro text-ink-2";

export function IdeaChannelChips({ ie }: { ie: IdeaEngineMeta }) {
  return (
    <ul aria-label={IE_TEXT.channels} className="flex flex-wrap gap-1">
      {ie.channels.map((c) => <li key={c.network} className={chip} data-network={c.network}>{channelLabel(c)}</li>)}
      {ie.planLeader && <li className={`${chip} border-ink text-ink`}>{IE_TEXT.planLeader}</li>}
      {ie.lineage && <li className={`${chip} border-warn text-warn-text`}>{ie.lineage === "leader-rework" ? IE_TEXT.lineageRework : IE_TEXT.lineageSimilar}</li>}
      {ie.mix && !ie.lineage && <li className={chip}>{enumLabel("mix", ie.mix)}</li>}
    </ul>
  );
}

export function IdeaInsight({ ie }: { ie: IdeaEngineMeta }) {
  const a = ie.analysis;
  const [open, setOpen] = useState(false);
  const rows: [string, string][] = [];
  const add = (label: string, value: string | null | undefined) => { if (value) rows.push([label, value]); };
  add(FIELD_NAME.segment, a.segment.who);
  add(FIELD_NAME.buyingPower, a.segment.buyingPower === "unknown" ? null : `${enumLabel("power", a.segment.buyingPower)}${a.segment.priceSensitivity ? `, ${FIELD_NAME.priceSensitivity}: ${enumLabel("sensitivity", a.segment.priceSensitivity)}` : ""}`);
  add(FIELD_NAME.motive, enumLabel("motive", a.motive));
  add(FIELD_NAME.jtbd, a.jtbd);
  add(FIELD_NAME.awareness, enumLabel("awareness", a.awareness));
  add(FIELD_NAME.triggers, a.triggers.map((x) => enumLabel("trigger", x)).join(", "));
  add(FIELD_NAME.hookType, a.hook.type ? `${enumLabel("hook", a.hook.type)}${a.hook.text ? `: ${a.hook.text}` : ""}` : a.hook.text);
  add(FIELD_NAME.cta, a.cta.kind ? `${enumLabel("cta", a.cta.kind)}${a.cta.text ? `: ${a.cta.text}` : ""}` : a.cta.text);
  add(FIELD_NAME.proof, enumLabel("proof", a.proofKind));
  add(FIELD_NAME.whyItWorks, a.whyItWorks);
  add(FIELD_NAME.risks, a.risks.map((r) => `${enumLabel("risk", r.kind)}${r.text ? ` (${r.text})` : ""}`).join("; "));
  add("Тренды", ie.scoreBasis.trends.map((t) => t.title).join("; "));
  return (
    <div className="space-y-2">
      <IdeaChannelChips ie={ie} />
      <IdeaScoreStrip ie={ie} />
      <details className="rounded-lg border border-line bg-stone/40 p-2" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
        <summary className="cursor-pointer text-small font-semibold">{IE_TEXT.analysisMore}</summary>
        {open && (
          <div className="mt-2 space-y-3 text-small">
            <IdeaScoreBars ie={ie} />
            <dl className="grid gap-2 sm:grid-cols-3">
              <div><dt className="text-micro text-muted">{IE_TEXT.who}</dt><dd>{a.segment.who ?? IE_TEXT.noInfo}</dd></div>
              <div><dt className="text-micro text-muted">{IE_TEXT.why}</dt><dd>{a.motive ? enumLabel("motive", a.motive) : IE_TEXT.noInfo}</dd></div>
              <div><dt className="text-micro text-muted">{IE_TEXT.how}</dt><dd>{a.hook.type ? enumLabel("hook", a.hook.type) : IE_TEXT.noInfo}</dd></div>
            </dl>
            <dl className="space-y-1.5">{rows.map(([k, v]) => <div key={k}><dt className="text-micro text-muted">{k}</dt><dd className="whitespace-pre-line">{v}</dd></div>)}</dl>
            <div className="space-y-2">
              {ie.channels.map((c) => (
                <div key={c.network} className="rounded-lg border border-line bg-white p-2">
                  <p className="text-micro font-semibold text-muted">{channelLabel(c)}</p>
                  <p className="whitespace-pre-line">{c.text || IE_TEXT.noInfo}</p>
                  {c.network === "threads" && c.pollOptions?.length ? <p className="mt-1 text-micro text-muted">Варианты: {c.pollOptions.join(" · ")}</p> : null}
                  {c.network === "threads" && c.photoBrief ? <p className="mt-1 text-micro text-muted">Фото: {c.photoBrief}</p> : null}
                </div>
              ))}
            </div>
          </div>
        )}
      </details>
    </div>
  );
}
