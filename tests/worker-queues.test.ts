/** W3-fx п.4: тяжёлые задачи ИИ-контура (montage, finance, adsbt) не держат автоотправку (outbox) и синхронизацию (sync). */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { AI_LOOP_QUEUES, AI_LOOP_SCHEDULES, FINANCE_PORTION, queueOfJob } from "@/lib/ai/loop/jobs";
import { thresholds } from "@/lib/ai/skills/finance-month/thresholds";
import { Q } from "@/lib/queue";

describe("очереди ИИ-контура", () => {
  it("каждая задача расписания — ровно в одной очереди, очереди зарегистрированы в Q", () => {
    for (const [job] of AI_LOOP_SCHEDULES) expect(AI_LOOP_QUEUES.filter((q) => (q.jobs as readonly string[]).includes(job)), job).toHaveLength(1);
    const names = new Set(Object.values(Q) as string[]);
    for (const q of AI_LOOP_QUEUES) expect(names.has(q.name), q.name).toBe(true);
  });
  it("outbox и sync — в своей очереди, без тяжёлых; срок жизни короткий", () => {
    const fast = queueOfJob("outbox");
    expect(queueOfJob("sync").name).toBe(fast.name);
    expect([...fast.jobs].sort()).toEqual(["outbox", "sync"]);
    for (const heavy of ["montage", "finance", "adsbt"] as const) expect(queueOfJob(heavy).name, heavy).not.toBe(fast.name);
    expect(fast.expireInSeconds).toBeLessThanOrEqual(5 * 60);
  });
  it("montage отдельно от finance и adsbt; у тяжёлой очереди две задачи могут идти одновременно", () => {
    expect(queueOfJob("montage").name).not.toBe(queueOfJob("finance").name);
    expect(queueOfJob("finance").concurrency).toBeGreaterThanOrEqual(2);
  });
  it("финансы порциями: порция меньше дневного предела, а порция × 60 с на вызов ИИ укладывается в срок жизни задачи", () => {
    expect(FINANCE_PORTION).toBeLessThan(thresholds.maxPerRun);
    expect(FINANCE_PORTION * 60).toBeLessThanOrEqual(queueOfJob("finance").expireInSeconds);
    expect(thresholds.maxPerRun * 60).toBeGreaterThan(10 * 60); // одним запуском 40 вызовов в прежние 10 минут не помещались
  });
  it("воркер ставит расписание в очередь задачи (queueOfJob) и снимает старые ключи общей очереди", () => {
    const w = readFileSync("src/worker/index.ts", "utf8");
    expect(w).toMatch(/for \(const q of AI_LOOP_QUEUES\)/);
    expect(w).toMatch(/const q = queueOfJob\(key\);\s*await b\.schedule\(q\.name, cron, \{ job: key \}/);
    expect(w).toMatch(/expireInSeconds: q\.expireInSeconds/);
    expect(w).toMatch(/b\.unschedule\(Q\.aiLoop, key\)/);
    expect(w).not.toMatch(/b\.schedule\(Q\.aiLoop, cron/);
  });
});
