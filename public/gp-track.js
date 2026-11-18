/*! GP Track (M6-1). First-party source capture for the panel «Gleb Protko». ~2 KB, no dependencies.
 * Cookies gp_vid / gp_ft / gp_lt ONLY after consent (ad_storage or analytics_storage granted in the CMP / Consent Mode);
 * without consent the source lives in page memory and goes only with a click or a form. Never reads form values except
 * on submit of a form marked data-gp-lead (name, phone, email, note, the unticked ad_matching box). No fingerprinting.
 * <script src="https://PANEL/gp-track.js" data-site="gpk_…" data-api="https://PANEL" defer></script>
 * Consent: window.gpConsent = {ad_storage, analytics_storage, ad_user_data, ad_personalization, cmp_version}; call gpTrack.consent(obj) on change.
 */
(function () {
  var s = document.currentScript; if (!s) return;
  var KEY = s.getAttribute("data-site"), API = (s.getAttribute("data-api") || "").replace(/\/$/, "");
  if (!KEY || !API) return;
  var Q = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "utm_id", "gclid", "gbraid", "wbraid", "fbclid", "gp_c", "gp_as", "gp_ad"];
  var mem = {}, consent = window.gpConsent || {};
  var granted = function (k) { return consent[k] === "granted" || consent[k] === true; };
  var mayStore = function () { return granted("ad_storage") || granted("analytics_storage"); };
  function uuid() { return (crypto.randomUUID && crypto.randomUUID()) || "10000000-1000-4000-8000-100000000000".replace(/[018]/g, function (c) { return (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16); }); }
  function getC(n) { var m = document.cookie.match(new RegExp("(?:^|; )" + n + "=([^;]*)")); try { return m ? JSON.parse(decodeURIComponent(m[1])) : null; } catch (e) { return null; } }
  function setC(n, v, days) { if (!mayStore()) return; document.cookie = n + "=" + encodeURIComponent(JSON.stringify(v)) + "; Max-Age=" + days * 86400 + "; Path=/; SameSite=Lax; Secure"; }
  function delC(n) { document.cookie = n + "=; Max-Age=0; Path=/; SameSite=Lax; Secure"; }
  var p = new URLSearchParams(location.search), src = {}, has = false;
  for (var i = 0; i < Q.length; i++) { var v = p.get(Q[i]); if (v) { src[Q[i]] = v.slice(0, 300); has = true; } }
  var ref = document.referrer ? (function () { try { var h = new URL(document.referrer).hostname; return h === location.hostname ? "" : h; } catch (e) { return ""; } })() : "";
  if (ref) { src.ref = ref; has = true; }
  src.path = location.pathname; src.ts = Date.now();
  mem.cur = has ? src : null;
  function persist() {
    if (!mayStore()) return;
    mem.vid = (getC("gp_vid") || {}).v || mem.vid || uuid(); setC("gp_vid", { v: mem.vid }, 390);
    if (mem.cur) { if (!getC("gp_ft")) setC("gp_ft", mem.cur, 90); setC("gp_lt", mem.cur, 90); }
  }
  function post(path, body, cb) {
    body.k = KEY; body.consent = consent; body.q = mem.cur || {}; body.path = location.pathname; body.ref = ref;
    if (mayStore()) { body.vid = mem.vid; body.ft = getC("gp_ft"); body.lt = getC("gp_lt"); }
    var x = new XMLHttpRequest(); x.open("POST", API + path); x.setRequestHeader("content-type", "application/json"); x.timeout = 1500;
    x.onload = function () { var j = null; try { j = JSON.parse(x.responseText); } catch (e) { } cb && cb(x.status, j); };
    x.onerror = x.ontimeout = function () { cb && cb(0, null); };
    x.send(JSON.stringify(body));
  }
  persist();
  if (mem.cur && mayStore()) post("/api/t/intent", { kind: "page", eid: uuid() });
  // clicks: WhatsApp / Telegram (neutral ref code), tel:, Altegio
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest("a[href]") : null; if (!a) return;
    var h = a.href, kind = /wa\.me|api\.whatsapp\.com/.test(h) ? "wa_click" : /t\.me\//.test(h) ? "tg_click" : /^tel:/.test(h) ? "tel_click" : /altegio\.me|alteg\.io/.test(h) ? "booking_click" : null;
    if (!kind) return;
    if (kind !== "wa_click" && kind !== "tg_click") { post("/api/t/intent", { kind: kind, eid: uuid() }); return; }
    e.preventDefault();
    var go = function (code) {
      var u = new URL(h);
      if (code && kind === "wa_click") u.searchParams.set("text", ((u.searchParams.get("text") || "").trim() + " [ref:" + code + "]").trim());
      if (code && kind === "tg_click") u.searchParams.set("start", code);
      location.href = u.toString();
    };
    post("/api/t/intent", { kind: kind, eid: uuid() }, function (st, j) { go(st === 200 && j && j.ref ? j.ref : null); });
  }, true);
  // forms marked data-gp-lead: send to the panel (or fill hidden fields gp_* for a CMS form)
  var started = Date.now();
  document.addEventListener("submit", function (e) {
    var f = e.target; if (!f || !f.hasAttribute || !f.hasAttribute("data-gp-lead")) return;
    var eid = uuid(), fd = new FormData(f), get = function (n) { var v = fd.get(n); return v ? String(v) : ""; };
    if (f.getAttribute("data-gp-lead") === "hidden") {
      var put = function (n, v) { var i = f.querySelector("input[name='" + n + "']") || document.createElement("input"); i.type = "hidden"; i.name = n; i.value = v; f.appendChild(i); };
      put("gp_event_id", eid); put("gp_consent", JSON.stringify(consent)); put("gp_lt", JSON.stringify(mayStore() ? getC("gp_lt") : mem.cur));
      return;
    }
    e.preventDefault();
    post("/api/t/lead", { eid: eid, name: get("name"), phone: get("phone"), email: get("email"), note: get("note"), lang: document.documentElement.lang || "lv",
      consent_processing: !!fd.get("consent"), ad_matching: !!fd.get("ad_matching"), website: get("website"), t_ms: Date.now() - started, turnstile: get("cf-turnstile-response") },
      function (st, j) { f.dispatchEvent(new CustomEvent(st === 200 ? "gp:lead:ok" : "gp:lead:error", { detail: { status: st, eventId: j && j.event_id, error: j && j.error } })); if (st === 200 && window.fbq && j && j.event_id && granted("ad_storage")) window.fbq("track", "Lead", {}, { eventID: j.event_id }); });
  }, true);
  window.gpTrack = { consent: function (c) { consent = c || {}; if (mayStore()) persist(); else { delC("gp_vid"); delC("gp_ft"); delC("gp_lt"); } } };
})();
