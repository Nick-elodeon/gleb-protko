import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import type { HealthBadge } from "@/lib/health/service";

const TONE: Record<HealthBadge, StatusTone> = { none: "muted", ok: "done", review: "waiting", blocked: "problem" };
const WORD: Record<HealthBadge, string> = { none: "Анкеты нет", ok: "Анкета ✔", review: "Анкета: решить", blocked: "Анкета: нельзя" };

/** Health badge: colour + words, never details (green / yellow / red). `expired` — a signed questionnaire that ran out. */
export function HealthBadgePill({ badge, expired, needed, className }: { badge: HealthBadge; expired?: boolean; /** upcoming visit without a questionnaire: draw attention */ needed?: boolean; className?: string }) {
  return <StatusPill tone={badge === "none" && needed ? "waiting" : TONE[badge]} className={className}><span data-testid="health-badge" data-badge={badge}>{badge === "none" && needed ? (expired ? "⚠ Анкета устарела" : "⚠ Анкета не подписана") : badge === "none" && expired ? "Анкета устарела" : WORD[badge]}</span></StatusPill>;
}
