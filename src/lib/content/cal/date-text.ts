// Latvian date text in the accusative, for «uz {date}» (from Social Assist date-text).
// Accusative for "uz …" (to a date): the month and the weekday change their endings ("uz 8. decembri", "uz ceturtdienu").
const LV_ACCUSATIVE: Record<string, string> = {
  janvāris: 'janvāri', februāris: 'februāri', marts: 'martu', aprīlis: 'aprīli', maijs: 'maiju', jūnijs: 'jūniju', jūlijs: 'jūliju',
  augusts: 'augustu', septembris: 'septembri', oktobris: 'oktobri', novembris: 'novembri', decembris: 'decembri',
  pirmdiena: 'pirmdienu', otrdiena: 'otrdienu', trešdiena: 'trešdienu', ceturtdiena: 'ceturtdienu', piektdiena: 'piektdienu', sestdiena: 'sestdienu', svētdiena: 'svētdienu',
};
const LV_ACCUSATIVE_PATTERN = new RegExp(`(?<![\\p{L}])(${Object.keys(LV_ACCUSATIVE).join('|')})(?![\\p{L}])`, 'giu');
/** Latvian date text from Intl in the accusative, for "uz {date}". Text with no full month or weekday name is unchanged. */
export function lvDateAccusative(text: string): string {
  return text.replace(LV_ACCUSATIVE_PATTERN, word => {
    const form = LV_ACCUSATIVE[word.toLowerCase()];
    return word[0] !== word[0].toLowerCase() ? form[0].toUpperCase() + form.slice(1) : form;
  });
}

