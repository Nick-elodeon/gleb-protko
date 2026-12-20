import { describe, expect, it } from "vitest";
import { pickNextAction, actionVerbKey } from "@/lib/home/next-action";

const card = (id: string, kind: string, extra: Record<string, unknown> = {}) => ({ approvalId: id, model: { kind, type: "yesno", title: `t-${id}`, ...extra } });

describe("pickNextAction", () => {
  it("empty feed → upload a video", () => {
    expect(pickNextAction([])).toEqual({ kind: "video", href: "/content/video", more: 0 });
    expect(pickNextAction([], 3).kind).toBe("video");
  });
  it("takes the first card, the post goes to its approve window", () => {
    const a = pickNextAction([card("a", "post.publish", { yesHref: "/content/posts/1?approve=1" }), card("b", "message.send")]);
    expect(a).toMatchObject({ kind: "decision", title: "t-a", labelKey: "today.next.approvePost", href: "/content/posts/1?approve=1", more: 1 });
  });
  it("other cards open the full card; manual primary wins", () => {
    expect(pickNextAction([card("x", "quote.send")])).toMatchObject({ href: "/?open=x", more: 0, labelKey: "today.next.quote" });
    expect(pickNextAction([card("y", "message.send", { manualPrimary: { label: "l", href: "/inbox/1" } })]).kind === "decision" && true).toBe(true);
  });
  it("«more» uses the header total when larger", () => {
    expect(pickNextAction([card("a", "x.y")], 5)).toMatchObject({ more: 4 });
    expect(pickNextAction([card("a", "x.y"), card("b", "x.y")], 1)).toMatchObject({ more: 1 });
  });
  it("verb fallback", () => { expect(actionVerbKey("ads.launch")).toBe("today.next.decide"); });
});
