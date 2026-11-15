// CONTRACT STUB (wave 1). Owner: package 1C.
import type { Session } from "@/lib/auth";
export type DecisionItem = { id: string; kind: "outbox" | "review" | "mention" | "assignment" | "approval" | "failure"; title: string; at: Date; href: string; entity?: { type: string; id: string } };
export async function decisionsFeed(_s: Session, _tab: "mine" | "mentions" | "all" | "resolved", _filters: Record<string, string> = {}): Promise<DecisionItem[]> { return []; }
export async function decisionsCount(_s: Session): Promise<number> { return 0; }
