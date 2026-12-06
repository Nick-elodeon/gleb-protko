"use client";
/**
 * «Сделать материал» from an idea: choose what to make, then the studio opens with the idea, its brand and day already in the
 * request — only the photos or videos are left to pick. Used on the plan calendar and in the idea card.
 */
import Link from "next/link";
import { useState } from "react";
import clsx from "clsx";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui";

type Fmt = "story" | "post" | "carousel" | "reel";
export type MakeIdea = { id: string; title: string; format: Fmt; business: "polar" | "homestory" | null; hook?: string | null; postId?: string | null };

const KINDS: { id: Fmt; label: string; hint: string }[] = [
  { id: "carousel", label: "Карусель", hint: "несколько слайдов с текстом" },
  { id: "story", label: "Сторис", hint: "кадры 9:16" },
  { id: "post", label: "Пост", hint: "одно фото и подпись" },
  { id: "reel", label: "Reels", hint: "видео с титрами" },
];
const BIZ = { polar: "Polar", homestory: "HomeStory" } as const;

export const studioHref = (idea: Pick<MakeIdea, "id">, f: Fmt) => `/content/studio?idea=${idea.id}&format=${f}`;

/** The four choices; the idea's own format first and marked. */
export function MakeChoices({ idea }: { idea: MakeIdea }) {
  const order = [...KINDS].sort((a, b) => Number(b.id === idea.format) - Number(a.id === idea.format));
  return (
    <div className="grid grid-cols-2 gap-2">
      {order.map((k) => (
        <Link key={k.id} href={studioHref(idea, k.id)} prefetch={false}
          className={clsx("rounded-[10px] border p-3 text-left transition hover:bg-stone-2", k.id === idea.format ? "border-primary bg-primary/5" : "border-line")}>
          <span className="flex items-center gap-1.5 text-sm font-bold"><Icon name={k.id} className="h-4 w-4" />{k.label}</span>
          <span className="block text-micro text-muted">{k.id === idea.format ? "как в плане" : k.hint}</span>
        </Link>
      ))}
    </div>
  );
}

/** A chip of an idea (calendar day): opens the chooser. */
export function IdeaMakeChip({ idea, time }: { idea: MakeIdea; time?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title="Сделать материал по идее"
        className="flex w-full items-center gap-1.5 rounded-lg border border-dashed border-ink-2/60 bg-stone-2 px-2 py-1.5 text-left text-xs hover:border-primary">
        {time && <span className="num font-bold">{time}</span>}<Icon name={idea.format} className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{idea.title}</span>
      </button>
      {open && (
        <Dialog open onClose={() => setOpen(false)} title="Что сделать по идее?" description={`${idea.business ? BIZ[idea.business] + " · " : ""}${idea.title}`}
          footer={<><Link href="/content/plan" className="btn-quiet min-h-[44px]">Открыть в плане</Link><button type="button" className="btn-ghost min-h-[44px]" onClick={() => setOpen(false)}>Закрыть</button></>}>
          {idea.hook && <p className="mb-3 text-sm text-muted">Хук: {idea.hook}</p>}
          {idea.postId && <p className="mb-3 text-sm"><Link className="font-bold text-primary" href={`/content/posts/${idea.postId}`}>Уже есть черновик — открыть</Link> или сделать ещё один материал:</p>}
          <MakeChoices idea={idea} />
          <p className="mt-3 text-xs text-muted">Откроется студия: идея, бренд и дата уже в запросе. Останется выбрать фото или видео.</p>
        </Dialog>
      )}
    </>
  );
}
