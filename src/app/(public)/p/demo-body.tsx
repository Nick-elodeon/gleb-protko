import { PublicButton, PublicCard, Honeypot, SentNotice } from "../_components/shell";
import type { PublicBusiness } from "@/lib/links";

/** Server-rendered form: works without client JS (plain POST → 303 back with `?sent=`). */
export function DemoBody({ business, action, sent, title, lead, meta }: { business: PublicBusiness; action: string; sent: boolean; title: string; lead: string; meta?: React.ReactNode }) {
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-[24px] font-bold leading-tight tracking-[-0.01em] sm:text-[28px]">{title}</h1>
        <p className="mt-2 text-[16px] text-ink-2">{lead}</p>
        {meta}
      </div>
      {sent && <SentNotice />}
      <PublicCard>
        <form method="post" action={action} className="relative space-y-4">
          <Honeypot />
          <label className="block">
            <span className="mb-1 block text-[14px] font-semibold">Имя <span className="font-normal text-muted">(необязательно)</span></span>
            <input name="name" maxLength={80} autoComplete="given-name" className="w-full rounded-xl border border-line bg-white px-4 py-3 text-[16px]" />
          </label>
          <label className="block">
            <span className="mb-1 block text-[14px] font-semibold">Сообщение</span>
            <textarea name="text" required minLength={2} maxLength={2000} rows={4} className="w-full rounded-xl border border-line bg-white px-4 py-3 text-[16px]" />
          </label>
          <PublicButton business={business} type="submit">Отправить</PublicButton>
        </form>
      </PublicCard>
    </div>
  );
}
