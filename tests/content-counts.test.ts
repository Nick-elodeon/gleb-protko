/** One definition of «сколько постов» (content/counts.ts): pure rules; the same input gives the same numbers in every view's selector. */
import { describe, it, expect } from "vitest";
import { bucketOf, tallyPosts, countProposals, emptyCounts } from "@/lib/content/counts";
import { buildQueue } from "@/lib/content/publish/queue-view";
import { countsLine, proposalsLabel } from "@/lib/content/counts-text";

const rows = [
  { status: "pending_approval", cardOpen: false, n: 2 }, { status: "ready", cardOpen: true, n: 1 }, { status: "ready", cardOpen: false, n: 1 },
  { status: "approved", cardOpen: false, n: 1 }, { status: "scheduled", cardOpen: false, n: 2 }, { status: "draft", cardOpen: false, n: 3 },
  { status: "generating", cardOpen: false, n: 1 }, { status: "published", cardOpen: false, n: 4 },
];

describe("contentCounts: pure part", () => {
  it("buckets with the existing status names; ready+card is waiting, approved is scheduled", () => {
    expect(bucketOf("ready", true)).toBe("waitingApproval");
    expect(bucketOf("ready", false)).toBe("ready");
    expect(bucketOf("approved", false)).toBe("scheduled");
    expect(bucketOf("generating", false)).toBe("preparing");
  });
  it("tally: total = sum of buckets; proposals are separate and never in total", () => {
    const c = tallyPosts(rows, 5);
    expect(c.total).toBe(15);
    expect(Object.values(c.byStatus).reduce((a, b) => a + b, 0)).toBe(c.total);
    expect(c.byStatus).toMatchObject({ waitingApproval: 3, scheduled: 3, ready: 1, draft: 3, preparing: 1, published: 4 });
    expect(c.proposals).toBe(5);
  });
  it("proposals: only `new` ideas of an OPEN run, not Threads-feed ones", () => {
    const open = new Set(["r1"]);
    const idea = (o: Record<string, unknown>) => ({ status: "new", planRunId: "r1", source: "plan", details: {}, ...o });
    expect(countProposals([idea({}), idea({ status: "dropped" }), idea({ planRunId: "r2" }), idea({ planRunId: null })], open)).toBe(1);
  });
  it("the line: «N постов: X запланировано, Y ждут одобрения»; ideas labelled apart", () => {
    const c = tallyPosts(rows, 5);
    expect(countsLine(c)).toBe("15 постов: 3 запланировано, 3 ждут одобрения");
    expect(countsLine(tallyPosts([{ status: "pending_approval", cardOpen: false, n: 1 }]))).toBe("1 пост: 0 запланировано, 1 ждёт одобрения");
    expect(countsLine(tallyPosts([{ status: "draft", cardOpen: false, n: 2 }]))).toBe("2 поста: 0 запланировано, 0 ждут одобрения");
    expect(countsLine(emptyCounts())).toBe("Постов пока нет");
    expect(proposalsLabel(c)).toBe("Идеи (не посты): 5");
    expect(proposalsLabel(emptyCounts())).toBe("");
  });
  it("Queue «Ждёт одобрения» group has the same number as byStatus.waitingApproval for the same posts", () => {
    const base = { business: "polar", format: "post", brief: "b", caption: "c", scheduledAt: null, updatedAt: new Date(), createdAt: new Date(), outputAssetIds: [], ideaId: null, coverAssetId: null };
    const posts = [
      { ...base, id: "a1", status: "pending_approval" }, { ...base, id: "a2", status: "ready" }, { ...base, id: "a3", status: "ready" }, { ...base, id: "a4", status: "approved" },
    ] as never[];
    const q = buildQueue(posts, [], new Date(), new Map(), new Set(["a2"]));
    const c = tallyPosts([{ status: "pending_approval", cardOpen: false, n: 1 }, { status: "ready", cardOpen: true, n: 1 }, { status: "ready", cardOpen: false, n: 1 }, { status: "approved", cardOpen: false, n: 1 }]);
    expect(q.counts.review).toBe(c.byStatus.waitingApproval);
    expect(q.counts.scheduled).toBe(c.byStatus.scheduled);
  });
});
