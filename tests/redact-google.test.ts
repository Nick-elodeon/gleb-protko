/**
 * M0-2 (MARKETING-PLAN §6.1): the shared redactor masks Google and Meta secrets in errors before they reach a column, a log
 * or a notification; the HTTP layer scrubs every error; the code moved out of content/publish keeps its behaviour.
 */
import { describe, it, expect, afterEach } from "vitest";
import { redact, safeMessage, redactError } from "@/lib/integrations/redact";
import * as http from "@/lib/integrations/http";
import * as state from "@/lib/integrations/state";

const YA29 = "ya29.a0AfH6SMBx3kLqZ_9vYtT0kenPart-1234567890abcdef";
const REFRESH = "1//0gXyZabcdefGHIJKLmnopQRSTuvwx-0123456789";
const AIZA = "AIzaSyD-1234567890abcdefghijklmnopqrstu";
const EAA = "EAAGm0PX4ZCpsBAKZCZBsecretMetaToken0123456789";
const PEM = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nabcdEFGH==\n-----END PRIVATE KEY-----\n";

describe("redact: Google, Meta, Bearer, query and JSON secrets", () => {
  it("Google access token ya29., refresh token 1//, API key AIza…", () => {
    const out = redact(`token ${YA29} refresh ${REFRESH} key ${AIZA}`);
    for (const s of [YA29, REFRESH, AIZA]) expect(out).not.toContain(s);
    expect(out).toContain("[скрыто]");
  });

  it("JSON fields: refresh_token, access_token, client_secret, private_key (service account), developer_token", () => {
    const body = JSON.stringify({ error: "invalid_grant", refresh_token: "opaque-refresh-value-123", access_token: "opaque-access-xyz", client_secret: "GOCSPX-abcdef123456", private_key: PEM, developer_token: "devtok-ABC123456", client_email: "sa@proj.iam.gserviceaccount.com" });
    const out = redact(body);
    for (const s of ["opaque-refresh-value-123", "opaque-access-xyz", "GOCSPX-abcdef123456", "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC", "devtok-ABC123456"]) expect(out).not.toContain(s);
    expect(out).toContain("invalid_grant");
    expect(out).toContain("sa@proj.iam.gserviceaccount.com");
    // A JSON body quoted inside a message (escaped quotes).
    expect(redact(`body: ${JSON.stringify(body)}`)).not.toContain("opaque-refresh-value-123");
  });

  it("PEM private key block anywhere", () => {
    expect(redact(`oops ${PEM} end`)).not.toMatch(/MIIEvQ|abcdEFGH/);
  });

  it("Meta EAA…, access_token= in a URL, Bearer", () => {
    const out = redact(`GET https://graph.facebook.com/v25.0/act_1/insights?access_token=${EAA}&fields=spend Authorization: Bearer ${YA29}`);
    expect(out).not.toContain(EAA);
    expect(out).not.toContain(YA29);
    expect(out).toContain("fields=spend");
    expect(out).toContain("access_token=[скрыто]");
    expect(redact(`https://oauth2.googleapis.com/token?refresh_token=${REFRESH}&client_secret=GOCSPX-x1y2z3`)).not.toMatch(/0gXyZ|GOCSPX/);
  });

  it("ordinary text is unchanged; known secrets are removed exactly", () => {
    const t = "Кампания «Polar зима» 1/2: бюджет 20 €, CTR 1,8 % (https://x.lv/a?utm_source=meta)";
    expect(redact(t)).toBe(t);
    expect(redact("my-very-own-secret leaked", ["my-very-own-secret"])).toBe("[скрыто] leaked");
    expect(safeMessage(new Error(`fail ${YA29}`))).not.toContain(YA29);
    expect(redactError(new Error(`fail ${EAA}`), [], "Meta Ads: ").message).toBe("Meta Ads: fail [скрыто]");
  });
});

describe("HTTP layer: errors are scrubbed", () => {
  afterEach(() => { http.setIntegrationFetch(null); http.setMetaFetch(null); });

  it("jsonCall: provider error body with tokens → IntegrationHttpError without secrets; network error too", async () => {
    http.setIntegrationFetch(async () => new Response(JSON.stringify({ error: { message: `Request had invalid authentication credentials ${YA29} refresh_token=${REFRESH}` } }), { status: 401 }));
    const e = await http.jsonCall({ url: "https://googleads.googleapis.com/v21/customers:listAccessibleCustomers", headers: { authorization: `Bearer ${YA29}` }, secrets: [YA29] }).catch((x) => x);
    expect(e).toBeInstanceOf(http.IntegrationHttpError);
    expect(e.status).toBe(401);
    expect(e.transient).toBe(false);
    expect(e.message).not.toContain(YA29);
    expect(e.message).not.toContain(REFRESH);
    http.setIntegrationFetch(async () => { throw new Error(`connect ECONNRESET ${AIZA}`); });
    const n = await http.jsonCall({ url: "https://x.googleapis.com/" }).catch((x) => x);
    expect(n.transient).toBe(true);
    expect(n.message).not.toContain(AIZA);
    http.setIntegrationFetch(async () => new Response("{\"ok\":1}", { status: 200 }));
    expect(await http.jsonCall({ url: "https://x.googleapis.com/", body: { a: 1 } })).toEqual({ ok: 1 });
  });

  it("metaCall (moved from content/publish) still scrubs the token; old import paths are the same objects", async () => {
    http.setMetaFetch(async () => new Response(JSON.stringify({ error: { message: `Invalid OAuth access token ${EAA}`, code: 190 } }), { status: 400 }));
    const e = await http.metaCall("https://graph.facebook.com/v25.0", "GET", "me", {}, EAA).catch((x) => x);
    expect(e).toBeInstanceOf(http.MetaApiError);
    expect(e.message).not.toContain(EAA);
    const oldHttp = await import("@/lib/content/publish/meta-http");
    const oldTypes = await import("@/lib/content/publish/types");
    const oldRedact = await import("@/lib/content/publish/redact");
    expect(oldHttp.metaCall).toBe(http.metaCall);
    expect(oldHttp.setMetaFetch).toBe(http.setMetaFetch);
    expect(oldTypes.MetaApiError).toBe(http.MetaApiError);
    expect(oldTypes.MetaNetworkError).toBe(http.MetaNetworkError);
    expect(oldRedact.redact).toBe(redact);
  });

  it("OAuth state moved: a state signed by content/publish/oauth verifies with the shared helper and vice versa", async () => {
    const oauth = await import("@/lib/content/publish/oauth");
    const a = oauth.signState({ u: "u1", b: "polar", k: "meta" });
    expect(state.verifyState(a.state, a.nonce)?.k).toBe("meta");
    const g = state.signState({ u: "u2", b: "homestory", k: "google" });
    expect(oauth.verifyState(g.state, g.nonce)?.u).toBe("u2");
    expect(state.verifyState(g.state, "wrong")).toBeNull();
  });
});
