import { Pill } from "@/components/ui";
import type { PassStatus } from "@/lib/crm/passes";

const TONE = { active: "ok", ending: "warn", expired: "bad", used: "neutral", cancelled: "neutral" } as const;
const LABEL = { active: "Активен", ending: "Заканчивается", expired: "Истёк", used: "Использован", cancelled: "Отменён" } as const;
export const PassStatusPill = ({ status }: { status: PassStatus }) => <Pill tone={TONE[status]}>{LABEL[status]}</Pill>;
