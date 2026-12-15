/**
 * 15.12 live: dborders.com sends its certificate without the intermediate CA. Browsers fetch the missing intermediate themselves
 * (the «CA Issuers» address inside the certificate, AIA); Node's fetch does not and fails with UNABLE_TO_VERIFY_LEAF_SIGNATURE.
 * Here we do what the browser does: read the server certificate once (no data is sent), download its issuer from the AIA address,
 * and make an https agent that trusts the system roots PLUS that intermediate. The chain is still fully verified against the
 * system roots — verification is never switched off.
 */
import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import { X509Certificate } from "node:crypto";

export const CHAIN_ERRORS = new Set(["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_GET_ISSUER_CERT"]);

const g = globalThis as unknown as { __supplierAgents?: Map<string, https.Agent> };
const agents = () => (g.__supplierAgents ??= new Map());

export function chainErrorOf(e: unknown): boolean {
  const c = (e as { cause?: { code?: string } } | null)?.cause;
  return !!c?.code && CHAIN_ERRORS.has(c.code);
}

/** The «CA Issuers» address of the server's certificate (the connection is closed right after the handshake). */
function issuerUrl(host: string): Promise<string | null> {
  return new Promise((resolve) => {
    const sock = tls.connect({ host, port: 443, servername: host, rejectUnauthorized: false, timeout: 8000 }, () => {
      const cert = sock.getPeerCertificate(false) as tls.PeerCertificate & { infoAccess?: Record<string, string[]> };
      sock.end();
      resolve(cert?.infoAccess?.["CA Issuers - URI"]?.[0] ?? null);
    });
    sock.on("error", () => resolve(null));
    sock.on("timeout", () => { sock.destroy(); resolve(null); });
  });
}

function download(url: string, hops = 0): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https:") ? https : http;
    const req = mod.get(url, { timeout: 8000 }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 3) {
        res.resume(); download(new URL(res.headers.location, url).toString(), hops + 1).then(resolve, reject); return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`AIA HTTP ${res.statusCode}`)); return; }
      const parts: Buffer[] = [];
      res.on("data", (d: Buffer) => parts.push(d));
      res.on("end", () => resolve(Buffer.concat(parts)));
    });
    req.on("timeout", () => req.destroy(new Error("AIA timeout")));
    req.on("error", reject);
  });
}

/** An https agent for `host` that trusts the system roots plus the intermediate named by the server certificate. */
export async function agentFor(host: string): Promise<https.Agent | null> {
  const m = agents();
  if (m.has(host)) return m.get(host)!;
  const url = await issuerUrl(host);
  if (!url) return null;
  const pem = new X509Certificate(await download(url)).toString();
  const agent = new https.Agent({ keepAlive: true, ca: [...tls.rootCertificates, pem] });
  m.set(host, agent);
  return agent;
}

export const knownAgent = (host: string) => agents().get(host) ?? null;

/** One request through `agent` (fully verified TLS), answered as a fetch Response. Redirects are never followed here. */
export function requestVia(agent: https.Agent, url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const headers: Record<string, string> = {};
    new Headers(init.headers as HeadersInit | undefined).forEach((v, k) => { headers[k] = v; });
    const body = typeof init.body === "string" ? init.body : init.body == null ? undefined : String(init.body);
    if (body !== undefined) headers["content-length"] = String(Buffer.byteLength(body));
    const req = https.request({ hostname: u.hostname, port: u.port || 443, path: `${u.pathname}${u.search}`, method: init.method ?? "GET", headers, agent, timeout: timeoutMs }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (d: Buffer) => parts.push(d));
      res.on("end", () => {
        const h = new Headers();
        for (let i = 0; i < res.rawHeaders.length; i += 2) h.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
        const status = res.statusCode ?? 0;
        const noBody = status === 204 || status === 304 || (status >= 100 && status < 200);
        resolve(new Response(noBody ? null : Buffer.concat(parts), { status, headers: h }));
      });
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(Object.assign(new Error("timeout"), { name: "TimeoutError" })));
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}
