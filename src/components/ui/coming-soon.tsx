import type { ReactNode } from "react";
import { Icon, PageHeader } from "../ui";

/** Страница-заглушка раздела, который появится в одной из следующих волн. Объясняет, что здесь будет, и куда идти пока. */
export function ComingSoon({ title, wave, icon, lead, points, children }: {
  title: string; wave: number; icon: string; lead: string; points: string[]; children?: ReactNode;
}) {
  return (
    <div className="page-narrow">
      <PageHeader title={title} sub={`Появится в волне ${wave}`} />
      <div className="card p-5 sm:p-6">
        <div className="flex items-start gap-4">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-surface-sunken text-muted"><Icon name={icon} /></span>
          <div className="min-w-0">
            <p className="text-[15px] text-ink">{lead}</p>
            <ul className="mt-3 space-y-1.5 text-sm text-muted">
              {points.map((p) => <li key={p} className="flex gap-2"><Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-muted" /><span>{p}</span></li>)}
            </ul>
          </div>
        </div>
      </div>
      {children && <div className="mt-5">{children}</div>}
    </div>
  );
}
