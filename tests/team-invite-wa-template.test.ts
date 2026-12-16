/** 0058: when the templates package exports `sendWhatsAppTemplate`, the invitation goes through it (a template, from the business number); a failure falls back to wa.me. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useTestEnv } from "./setup-db";

useTestEnv();
const send = vi.fn(async (..._a: unknown[]) => ({ id: "wamid.1" }));
vi.mock("@/lib/crm/channels", async (orig) => ({ ...(await orig<typeof import("@/lib/crm/channels")>()), sendWhatsAppTemplate: (...a: unknown[]) => send(...a) }));

const inv = { channel: "whatsapp", contact: "+371 2000 0000", nameHint: "Кристине", businesses: ["polar"] as ("polar" | "homestory")[], locale: "ru" };
beforeEach(() => send.mockClear());

describe("WhatsApp invitation with a template sender", () => {
  it("calls sendWhatsAppTemplate(business, to, templateName, vars) with the Polar number and the link", async () => {
    const { deliverInvite, INVITE_TEMPLATE } = await import("@/lib/team/invite-send");
    const o = await deliverInvite(inv, "https://polar.example.com/invite/abc");
    expect(o).toEqual({ status: "sent", channel: "whatsapp" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0].slice(0, 3)).toEqual(["polar", "37120000000", INVITE_TEMPLATE]);
    expect(send.mock.calls[0][3]).toEqual(["Кристине", "https://polar.example.com/invite/abc", "72"]);
  });
  it("a refused template becomes a fallback with the wa.me link", async () => {
    send.mockRejectedValueOnce(new Error("template not approved"));
    const { deliverInvite } = await import("@/lib/team/invite-send");
    const o = await deliverInvite({ ...inv, businesses: ["homestory", "polar"] }, "https://polar.example.com/invite/abc");
    expect(o.status).toBe("fallback");
    if (o.status === "fallback") { expect(o.reason).toBe("template not approved"); expect(o.waLink).toContain("wa.me/37120000000"); }
    expect(send.mock.calls[0][0]).toBe("homestory");
  });
});
