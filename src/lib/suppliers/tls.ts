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

/**
 * Intermediates of suppliers whose server leaves them out and whose certificate has no AIA address (15.12 live: dborders.com —
 * «home pl DV TLS G2 R35 CA», issued by Certum Trusted Root CA, valid to 2035-05-16; SHA-256 of the DER
 * ca1a6e0bc3b1c2ed099d42d7030577578d13f63b4b9680a6baa274df17c9de58, taken from the chain SSL Labs saw). It is only added to the
 * trusted set; the chain still has to end at a system root.
 */
const HOME_PL_DV_TLS_G2_R35 = `-----BEGIN CERTIFICATE-----
MIIGiDCCBHCgAwIBAgIRAKsNarxpYpQH0mKWYMuB2z4wDQYJKoZIhvcNAQENBQAw
ejELMAkGA1UEBhMCUEwxITAfBgNVBAoTGEFzc2VjbyBEYXRhIFN5c3RlbXMgUy5B
LjEnMCUGA1UECxMeQ2VydHVtIENlcnRpZmljYXRpb24gQXV0aG9yaXR5MR8wHQYD
VQQDExZDZXJ0dW0gVHJ1c3RlZCBSb290IENBMB4XDTI1MDUyODA3NDUzNVoXDTM1
MDUxNjA3NDUzNVowRzELMAkGA1UEBhMCUEwxFTATBgNVBAoMDGhvbWUucGwgUy5B
LjEhMB8GA1UEAwwYaG9tZSBwbCBEViBUTFMgRzIgUjM1IENBMIICIjANBgkqhkiG
9w0BAQEFAAOCAg8AMIICCgKCAgEAkIReXfj7TlQdqR1smGIbAKjbe9X0ebas8hPm
gZj0zJpTGQI3bWj37rFWRoDBI/CDwmxWgwiUXlsTaLn0pYMtfTmJcC1CcRioLMoC
gCR3V/WM3SNW9pZoP8IeeyXCd866vi4HRqN5OwurqsRjHJmxhPzWsh6j1aQPduvq
y+xLs8pY+w5mQc5jUbBzWEDGoOa4xFIyUdiq72c7Ff3KGr4FPou2Y0vBVDT0SHXW
aHb3cqOLyQfNetSpfpmihNdjFSaQH56OxFjIGe49WWxne/4/vbQVT51md6T0alBM
eBsEacrEKroSkGyzF3o0SAF15iKX1juclpiNPc+9XdtIZhuJSmSUxao7QNBLLjb2
i25r3yAN82ilBaTaT+HtpGyxdvO2AO5Sl5ez6wkLxTLdCCUleWeTkwdl+hJ86Uq7
RsS2Kxwgitx50WRTtW/uBLMKzpTUa2JU0hzDIe+A1aGreenHqnI13LOHtUIbELfP
b1E6tvDQndVVsLQ6hEgJGSfQYPe6VovrIauFp6Pb+F2IVhFC6RTBa431jyBdgnRT
IXKImK5z4Hnca6y0Y4hZtH6/y1hwVJuiaz+JyafQwUgz46ml0vWon4mBw04O7LNj
DjyPDURdk8OiS57Eolf6cZxfSM5CaZV9Cz53Ncq/CJZ3BfXVuY1I4fEsS4mfzC1t
cSHSkYsCAwEAAaOCATowggE2MHEGCCsGAQUFBwEBBGUwYzA3BggrBgEFBQcwAoYr
aHR0cDovL3N1YmNhLnJlcG9zaXRvcnkuY2VydHVtLnBsL2N0cmNhLmNlcjAoBggr
BgEFBQcwAYYcaHR0cDovL3N1YmNhLm9jc3AtY2VydHVtLmNvbTAfBgNVHSMEGDAW
gBSM+xx1vALTn04uSNn5YFSqxLNP+jASBgNVHRMBAf8ECDAGAQH/AgEAMDUGA1Ud
HwQuMCwwKqAooCaGJGh0dHA6Ly9zdWJjYS5jcmwuY2VydHVtLnBsL2N0cmNhLmNy
bDATBgNVHSUEDDAKBggrBgEFBQcDATAOBgNVHQ8BAf8EBAMCAQYwEQYDVR0gBAow
CDAGBgRVHSAAMB0GA1UdDgQWBBTOSy2J3h/Ueb3uTTfCSqCvoUc4WjANBgkqhkiG
9w0BAQ0FAAOCAgEAy5IRM6x6p4Sta+7TLWk3KwHjKEKVo0M7bAmc2P1iKBEye/Gy
ohwnnAwPULUXnL4YkMdCqcCZS4S8fmygHYMQydzDx5DcvfUlEwNUalaU8mK9rIYs
l/ADZnMOQBG8adNyGSnyIQ0N5Z6uhr8o6wQ1EXZeyUEODhpkOKoQwF6zsH3yoKA3
Jggz27AvvQm5keFy/OjVNVX1xiEw8t5b5453TLUN+hR8Eo5IZV2zpGmEiRMqXkck
GQKwdv8WWkx2wMzJ+uTMPu38upv2FV/8waz8whzb1Onh6iWDFr6px39BG89O4Mrt
/bNyl3wgNNwI5E4iwoTDijxe7Z23ZZNc0k4bwHSmKUtNvYnNpBLKBAvKOncyz8bI
2COHy3WrGoTtfA8i+ltqfzK8dcxCWY3M6C6MEjqBL6iPxD2TntcjaAdtrhHatXJj
uW4vi8DcTXJQ2ohiAeXy8mpDiWmAOFRYRIf3kisqJXCJawlXaTiRr2+gJJxQ5CV4
1I2wpOg1xSIIFFtuGx0pU6wN8kIjM0eoEJb7s7v7+D15Z0f8VDetPjx3yCsPpr/U
EtQNFBR837IzDjfXyTUYtUT8v/CTdG0ESUwtVEAErmSQftulTpRTd6aERNGSrt2E
umQSfDiq3IXIhzZeiJ46Q8F/O6hQAZn0+03aeX38rM6E9SNXNKrKjmFsnQE=
-----END CERTIFICATE-----`;
/** anwis.home.pl (the ANWIS price list PDF) is hosted by home.pl too and leaves out the same intermediate (15.12). */
const KNOWN_INTERMEDIATES: Record<string, string[]> = {
  "dborders.com": [HOME_PL_DV_TLS_G2_R35],
  "anwis.home.pl": [HOME_PL_DV_TLS_G2_R35],
};
export const knownIntermediateHosts = () => Object.keys(KNOWN_INTERMEDIATES);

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
  let extra = KNOWN_INTERMEDIATES[host] ?? [];
  if (!extra.length) {
    const url = await issuerUrl(host);
    if (!url) throw new Error(`no intermediate for ${host} (no AIA address)`);
    extra = [new X509Certificate(await download(url)).toString()];
  }
  const agent = new https.Agent({ keepAlive: true, ca: [...tls.rootCertificates, ...extra] });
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
