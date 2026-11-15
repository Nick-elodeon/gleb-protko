/**
 * Общие кусочки публичных страниц 4A (`/q`, `/o`, `/measure`): поля формы, баннер, блок «Вопросы?». Только серверные компоненты:
 * ни одного байта клиентского JS. Цвет бизнеса — только логотип и главная кнопка (PublicShell / PublicButton).
 */
import clsx from "clsx";
import { fmtMoney } from "../money";

export const money = (c: number) => fmtMoney(c, { decimals: "always" });
export const INPUT = "w-full rounded-xl border border-line bg-white px-4 py-3 text-[16px] outline-none focus:border-home focus:ring-2 focus:ring-home/20";

export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[14px] font-semibold">{label}{hint && <span className="font-normal text-muted"> {hint}</span>}</span>
      {children}
    </label>
  );
}

export function Banner({ tone, children }: { tone: "ok" | "warn" | "info"; children: React.ReactNode }) {
  return (
    <div role="status" className={clsx("rounded-xl border px-4 py-3 text-[15px]", tone === "ok" && "border-ok/30 bg-ok/[0.07]", tone === "warn" && "border-warn/40 bg-warn/[0.08]", tone === "info" && "border-line bg-stone")}>
      {children}
    </div>
  );
}

/** Цифры для tel:/wa.me (номер из 8 цифр — Латвия); null — номер непригоден. */
export function phoneDigits(raw: string): string | null {
  let d = raw.replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 8) d = `371${d}`;
  return d.length >= 9 && d.length <= 15 ? d : null;
}

const linkBtn = "inline-flex min-h-[48px] flex-1 items-center justify-center rounded-xl border border-line bg-white px-4 text-[16px] font-semibold sm:flex-none";
export function ContactBlock({ title, manager, phone, call, write }: { title: string; manager?: string; phone: string; call: string; write: string }) {
  const d = phone ? phoneDigits(phone) : null;
  if (!d) return null;
  return (
    <div>
      <p className="text-[14px] text-ink-2">{title}{manager ? ` ${manager}` : ""}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <a className={linkBtn} href={`tel:+${d}`}>{call}</a>
        <a className={linkBtn} href={`https://wa.me/${d}`} rel="noopener noreferrer">{write}</a>
      </div>
    </div>
  );
}
