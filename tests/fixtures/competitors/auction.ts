/** Auction Insights exports as the three interface languages produce them (hand-made from the layout of Google's report; real exports to be compared on first upload, L15). */
export const EN_CSV = [
  "Auction insights report",
  '"November 10, 2026 - November 16, 2026"',
  "Campaign: prc_google_search_ledus_lv_2611",
  "",
  "Display URL domain,Impr. share,Overlap rate,Position above rate,Top of page rate,Abs. Top of page rate,Outranking share",
  "You,41.2%,--,--,72.5%,31.0%,--",
  "miers.lv,28.5%,45.1%,60.2%,55.0%,20.3%,38.4%",
  "www.icebath.lv,< 10%,< 10%,--,--,--,--",
  "Total: --,--,--,--,--,--,--",
].join("\r\n");

export const RU_CSV = [
  "Статистика аукционов",
  "10 нояб. 2026 г. – 16 нояб. 2026 г.",
  "Кампания: prc_google_search_ledus_lv_2611",
  "",
  "Домен URL для показа;Доля показов;Коэффициент пересечения;Доля позиций выше;Доля показов вверху страницы;Доля показов в самом верху страницы;Доля превосходства",
  "Вы;41,2 %;--;--;72,5 %;31,0 %;--",
  "miers.lv;28,5 %;45,1 %;60,2 %;55,0 %;20,3 %;38,4 %",
  "https://www.icebath.lv/;< 10 %;< 10 %;--;--;--;--",
].join("\n");

export const LV_CSV = [
  "Izsoles statistika",
  '"2026. gada 10. nov. – 2026. gada 16. nov."',
  "Kampaņa: prc_google_search_ledus_lv_2611",
  "",
  "Parādāmā URL domēns,Rādījumu daļa,Pārklāšanās rādītājs,Augstākas pozīcijas rādītājs,Lapas augšdaļas rādītājs,Absolūtās lapas augšdaļas rādītājs,Pārspēšanas daļa",
  'Jūs,"41,2 %",--,--,"72,5 %","31,0 %",--',
  'miers.lv,"28,5 %","45,1 %","60,2 %","55,0 %","20,3 %","38,4 %"',
  "icebath.lv,< 10%,< 10%,--,--,--,--",
].join("\r\n");

/** Tab-separated UTF-16LE with BOM: what «Download → Excel .csv» gives in some accounts. */
export const EN_UTF16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(EN_CSV.replace(/,(?=[^"]*(?:"[^"]*"[^"]*)*$)/g, "\t").replace('"November 10\t 2026 - November 16\t 2026"', '"November 10, 2026 - November 16, 2026"'), "utf16le")]);
