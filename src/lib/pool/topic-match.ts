/**
 * Does a pool photo fit a topic? Used by every AUTOMATIC photo pick (the plan idea's own pool fallback, the brand-photo stand-in for a
 * picture the image model could not draw). Pool descriptions and tags are written in Russian, the topic arrives in the post's language
 * (lv / ru / en), so a plain word overlap says «nothing in common» for every Latvian post and then «the newest photo» was taken: an awning
 * for a curtain-cleaning carousel. Here the domain words of both brands fold into one concept each (any language), and a photo is taken ONLY
 * when it shares at least one concept or word with the topic. No match = no photo (the slide stays typography), never an unrelated photo.
 */
const CONCEPTS: [string, RegExp][] = [
  // curtains and their fabric are one subject for a photo: «блэкаут», «ткань», «audums» describe a curtain photo as well
  ["curtain", /штор|занавес|тюл|карниз|ламбрекен|жалюзи|блэкаут|блекаут|ткан|текстил|aizkar|tīkl|karniz|žalūz|audum|aptum|tekstil|curtain|drape|blind|sheer|fabric|textile|blackout/iu],
  ["cleaning", /чист|стирк|химчист|стира|tīr|mazg|ķīmisk|clean|wash|laundr/iu],
  ["awning", /маркиз|навес|markīz|nojum|awning|canopy/iu],
  ["sewing", /пошив|шить|шьют|швей|ателье|мастерск|šūš|šuv|darbnīc|sew|tailor|atelier|workshop/iu],
  // «монтаж» alone is also video montage: only the installation of curtains / rods counts
  ["measure", /замер|установк|монтаж\s+(?:штор|карниз|жалюз)|mērīj|uzstād|aizkaru\s+montāž|karnīz\w*\s+montāž|measure|install/iu],
  ["interior", /интерьер|гостин|спальн|окн|комнат|квартир|(?<![\p{L}])дом(?![\p{L}])|interjer|dzīvoj|guļam|istab|logs|mājs|interior|living|bedroom|window|\bhome\b(?!\s*story)/iu],
  ["sauna", /саун|парн|бан[яиь]|pirts|saun|steam/iu],
  ["plunge", /купел|ледян|холодн|проруб|\bice\b|plunge|cold|aukst|ledus|dzesē|kubls|купан/iu],
  ["breath", /дыхан|elpoš|breath/iu],
  ["tea", /чай|tēj|\btea\b/iu],
  ["team", /команд|мастер|сотрудник|komand|meistar|team|staff|master/iu],
];

const words = (t: string) => new Set((t.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).map((w) => w.slice(0, 5)));

export function topicConcepts(text: string): Set<string> {
  const out = new Set<string>();
  for (const [name, re] of CONCEPTS) if (re.test(text)) out.add(name);
  return out;
}

/** 0 = nothing in common (do not use as a picture); concept hits weigh more than shared word stems. */
export function topicScore(topic: string, photoText: string | null | undefined): number {
  if (!photoText) return 0;
  const tc = topicConcepts(topic), pc = topicConcepts(photoText);
  let s = 0;
  for (const c of tc) if (pc.has(c)) s += 3;
  const tw = words(topic);
  for (const w of words(photoText)) if (tw.has(w)) s += 1;
  return s;
}
