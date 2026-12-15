/**
 * Blinds said in a description (owner 15.12, смета №433: «Жалюзи плиссе, ткань simple charcoal» became a curtain «simple charcoal»
 * with tape / pair / cornice questions AND a blind without a price). Pure; both parse paths (model and simple) go through
 * `applyBlindRequests`:
 *  - a blind request — жалюзи, плиссе, рулонные, рольшторы, день-ночь, зебра, кассетные, горизонтальные / вертикальные / деревянные
 *    жалюзи; LV žalūzijas, plisē, rullo, diena-nakts, kasešu, koka žalūzijas; EN blinds, pleated, roller — with the fabric / colour
 *    said next to it is ONE blind per window carrying that text; a fabric name next to a blind word is the blind's fabric, never
 *    a curtain («римские …» stay roman blinds — sewn by us);
 *  - the curtain blocks the model made of that fabric are dropped (all of them when the text says nothing about curtains), blind
 *    extras merge into the blind, the cornice goes unless the text names one; a line of the text with the blind but no size
 *    (simple parser) is the request for the windows that have sizes.
 */
import type { BlindType } from "./smart/types";
import type { EstimateParseOutput } from "./parse";

export type BlindRequest = { kind: BlindType; fabric: string; system: string; said: string; at: number };

const W = String.raw`(?<![\p{L}])`;
const E = String.raw`(?![\p{L}])`;
/** One blind word (a request is a run of them: «рулонные жалюзи день-ночь», «plisē žalūzijas»). */
const BLIND_WORD = String.raw`(?:жалюз\p{L}*|плисс?е\p{L}*|рулонн\p{L}*\s+штор\p{L}*|рулонн\p{L}*|рольштор\p{L}*|день[\s-]*ночь|зебр\p{L}*|кассетн\p{L}*|горизонтальн\p{L}*|вертикальн\p{L}*|деревянн\p{L}*|бамбуков\p{L}*|алюминиев\p{L}*|žalūzij\p{L}*|zaluzij\p{L}*|plis[eēé]\p{L}*|rullo\p{L}*|rulo\p{L}*|diena[\s-]*nakts|dienas[\s/-]*nakts|d\/n|zebra\p{L}*|kase[šs]\p{L}*|koka|vertikāl\p{L}*|horizontāl\p{L}*|alumīnij\p{L}*|blinds?|pleated|roller|day[\s-]*night)`;
const RUN = new RegExp(String.raw`${W}${BLIND_WORD}${E}(?:[\s,-]+(?:и\s+|un\s+)?${BLIND_WORD}${E})*`, "giu");
/** A run is a blind only with a blind noun or a word that is a blind on its own («плиссе», «rullo», «день-ночь», «зебра»). */
const STANDALONE = /рулонн\p{L}*\s+штор|жалюз|плисс?е|рольштор|день[\s-]*ночь|зебр|žalūzij|zaluzij|plis[eēé]|rullo|diena|dienas|d\/n|zebra|blind|pleated|day[\s-]*night/iu;
const ROMAN_BEFORE = /(?:римск\p{L}*|romieš\p{L}*|roman)\s*$/iu;

/** The kind of a run of blind words (day-night before roller: «рулонные жалюзи день-ночь» is a D/N blind). */
export function blindKindOfWords(s: string): BlindType {
  if (/день[\s-]*ночь|зебр|diena[\s-]*nakts|dienas[\s/-]*nakts|d\/n|zebra|day[\s-]*night|duolight/iu.test(s)) return "zebra";
  if (/плисс?е|plis[eēé]|pleat/iu.test(s)) return "plise";
  if (/кассетн|kase[šs]|cassette/iu.test(s)) return "kasete";
  if (/рулонн|рольштор|rullo|rulo|roller/iu.test(s)) return "rullo";
  if (/деревянн|бамбук|koka|bambu|wood/iu.test(s)) return "koka";
  if (/вертикал|vertikāl|vertical/iu.test(s)) return "vert";
  if (/горизонт|алюмин|horizontāl|alumīnij|venetian|alu/iu.test(s)) return "alu";
  return "other";
}

/** Words after which the fabric name ends (the next instruction of the description). */
const STOP = /(?:^|[\s,])(?:на|в|во|для|под|с|со|размер\p{L}*|ширин\p{L}*|высот\p{L}*|окн\p{L}*|окон|монтаж\p{L}*|доставк\p{L}*|уточн\p{L}*|комнат\p{L}*|кухн\p{L}*|спальн\p{L}*|гостин\p{L}*|детск\p{L}*|карниз\p{L}*|тюл\p{L}*|штор\p{L}*|uz|logs|logi|logu|montāž\p{L}*|piegād\p{L}*|virtuv\p{L}*|guļam\p{L}*|systēm\p{L}*|система|управлен\p{L}*|vadīb\p{L}*|цен\p{L}*|скидк\p{L}*)(?![\p{L}]).*$/iu;
const LABEL = String.raw`(?:ткан\p{L}*|цвет\p{L}*|материал\p{L}*|audum\p{L}*|krās\p{L}*|fabric|colou?r)`;

/** A fabric phrase as said: «simple charcoal», «Eris 101 vanilla», «Munchen BO grey» (no size numbers, no next instruction). */
function cleanFabric(s: string): string {
  return s.replace(STOP, "").replace(/\d+(?:[.,]\d+)?\s*(?:[x×х*]|на)\s*\d+(?:[.,]\d+)?.*$/iu, "").replace(/^[\s,:—–-]+|[\s,.:;—–-]+$/gu, "").replace(/\s+/g, " ").slice(0, 80);
}

/** Where the sentence holding `at` starts: after the last new line, «;» or a full stop that is not a decimal point. */
function sentenceStart(text: string, at: number): number {
  for (let i = at - 1; i >= 0; i--) {
    const ch = text[i];
    if (ch === "\n" || ch === ";" || (ch === "." && !/\d/.test(text[i + 1] ?? ""))) return i + 1;
  }
  return 0;
}

/** Every blind request of the text (roman blinds excluded), with the fabric / colour said with it. */
export function blindRequestsOf(text: string): BlindRequest[] {
  const out: BlindRequest[] = [];
  for (const m of text.matchAll(RUN)) {
    const said = m[0];
    const at = m.index ?? 0;
    if (!STANDALONE.test(said)) continue;
    if (ROMAN_BEFORE.test(text.slice(Math.max(0, at - 20), at))) continue;
    // the sentence the run is in: the fabric is said in it («Жалюзи плиссе, ткань simple charcoal.», «Ткань Eris 101 — плиссе»)
    const start = sentenceStart(text, at);
    const rest = text.slice(at + said.length);
    const endM = /[;\n]|\.(?!\d)/u.exec(rest);
    const sentence = text.slice(start, at) + " " + said + " " + (endM ? rest.slice(0, endM.index) : rest);
    const after = endM ? rest.slice(0, endM.index) : rest;
    const labelled = new RegExp(String.raw`${W}${LABEL}\s*[:—–-]?\s*([\p{L}\d][\p{L}\d.'’\- ]{0,60})`, "iu").exec(sentence);
    // a name right after the blind words: «рулонные жалюзи Munchen BO grey», «plisē Eris 101» (Latin or a code)
    const right = /^[\s,:—–-]*([A-Za-z\d][\p{L}\d.'’\- ]{0,60})/u.exec(after);
    let fabric = labelled ? cleanFabric(labelled[1]) : right ? cleanFabric(right[1]) : "";
    // a blind word inside the phrase is not a fabric («ткань плиссе»)
    if (new RegExp(String.raw`^${BLIND_WORD}$`, "iu").test(fabric)) fabric = "";
    // «плиссе Vegas PV2, ткань Eris 101»: the name right after the blind words is the system when the fabric is labelled
    const system = labelled && right ? cleanFabric(right[1]) : "";
    out.push({ kind: blindKindOfWords(said), fabric, system: system && !sameFabric(system, fabric) ? system : "", said: said.trim(), at });
  }
  return out;
}

type Pos = EstimateParseOutput["positions"][number];
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]+/gu, " ").trim();
const sameFabric = (a: string, b: string) => { const x = norm(a), y = norm(b); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };
const isBlindExtra = (e: Pos["extras"][number]) => new RegExp(BLIND_WORD, "iu").test(`${e.name} ${e.variant}`);
/** Curtain words left in the text once the blind requests are taken out: the text also orders curtains. */
const CURTAIN_WORDS = /тюл|вуал|портьер|штор|плотн|блэкаут|затемн|бархат|на\s+ленте|aizkar|tills|samt|curtain|tulle/iu;
const CORNICE_WORDS = /карниз|шин[аеуы]|karnīz|sliede|cornice|rail/iu;

/**
 * The parse output with every blind request of the text as one blind per window (see the module comment). Idempotent; a text
 * without a blind request comes back unchanged.
 */
export function applyBlindRequests(text: string, out: EstimateParseOutput): EstimateParseOutput {
  const reqs = blindRequestsOf(text);
  if (!reqs.length) return out;
  // the text without its blind requests (and «рулонные / римские шторы»): what is left says whether curtains are ordered too
  let rest = text.replace(/(?:рулонн|римск|roman|romieš)\p{L}*\s+(?:штор|aizkar)\p{L}*/giu, " ");
  for (const r of reqs) { rest = rest.replace(r.said, " "); if (r.fabric.length > 2) rest = rest.replace(r.fabric, " "); }
  const curtains = CURTAIN_WORDS.test(rest);
  const cornice = CORNICE_WORDS.test(text);
  const o = structuredClone(out);
  const sized = (p: Pos) => p.widthM !== null || p.heightM !== null;
  // simple parser: «Жалюзи плиссе, ткань …» on its own line and the sizes on the next lines — the request is for the sized windows
  const onlyRequest = (p: Pos) => !sized(p) && !p.room && p.windows === 1 && p.productType !== "roman"
    && p.blocks.every((b) => b.kind !== "roman" && (!curtains || reqs.some((r) => sameFabric(b.fabric, r.fabric))))
    && p.extras.every(isBlindExtra);
  if (o.positions.some(sized)) o.positions = o.positions.filter((p) => !onlyRequest(p));
  o.positions.forEach((p, i) => {
    if (p.productType === "roman" || p.blocks.some((b) => b.kind === "roman")) return;
    // which request is this window's: its fabric on a block / extra, else the i-th of as many, else the only / first one
    const said = [...p.blocks.map((b) => b.fabric), ...p.extras.map((e) => `${e.name} ${e.variant}`), p.blind?.fabric ?? ""];
    const req = reqs.find((r) => r.fabric && said.some((s) => sameFabric(s, r.fabric))) ?? (reqs.length === o.positions.length ? reqs[i] : reqs[0]);
    const mine = p.productType === "blinds" || !!p.blind || p.extras.some(isBlindExtra) || p.blocks.some((b) => sameFabric(b.fabric, req.fabric)) || !curtains;
    if (!mine) return;
    // a fabric next to a blind word is the blind's: curtain blocks of that fabric go (all of them when no curtain is ordered)
    p.blocks = p.blocks.filter((b) => b.kind === "roman" || (curtains && !sameFabric(b.fabric, req.fabric) && !(req.fabric === "" && !b.fabric)));
    const fromExtra = p.extras.find(isBlindExtra);
    p.extras = p.extras.filter((e) => !isBlindExtra(e));
    p.blind = { kind: p.blind && p.blind.kind !== "other" ? p.blind.kind : req.kind !== "other" ? req.kind : blindKindOfWordsSafe(fromExtra), fabric: p.blind?.fabric?.trim() || req.fabric, system: p.blind?.system?.trim() || req.system };
    if (!p.blocks.length) {
      p.productType = "blinds";
      if (!cornice) { p.cornice = false; p.corniceM = null; }
      p.romanTape = null;
    }
    // curtain questions the model added for the blind's fabric are not questions any more
    p.toCheck = p.toCheck.filter((c) => !/сборк|лент|полотн|карниз|ткан/iu.test(c) || curtains);
  });
  return o;
}

const blindKindOfWordsSafe = (e: Pos["extras"][number] | undefined): BlindType => (e ? blindKindOfWords(`${e.name} ${e.variant}`) : "other");
