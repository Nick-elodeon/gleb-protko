/** A DataForSEO «live advanced» answer, shortened: two ads above, organic, one ad below, a local pack, a malformed item. */
export const DFS_ANSWER = {
  status_code: 20000, status_message: "Ok.",
  tasks: [{
    status_code: 20000, cost: 0.0021,
    result: [{ keyword: "ледяная ванна рига", items: [
      { type: "paid", rank_group: 1, rank_absolute: 1, domain: "www.miers.lv", url: "https://www.miers.lv/ledus?utm=x", title: "Ledus vanna Rīgā", description: "Pasūti jau šodien" },
      { type: "paid", rank_group: 2, rank_absolute: 2, domain: "icebath.lv", url: "https://icebath.lv/", title: "Ice bath", description: "Rent" },
      { type: "organic", rank_group: 1, rank_absolute: 3, domain: "polar.lv", url: "https://polar.lv/ledus", title: "Polar", description: "Ledus kublas" },
      { type: "organic", rank_group: 2, rank_absolute: 4, domain: "wiki.org", url: "https://wiki.org/x", title: "Wiki", description: "" },
      { type: "paid", rank_group: 3, rank_absolute: 5, domain: "late.lv", url: "https://late.lv/", title: "Late", description: "" },
      { type: "local_pack", rank_group: 1, rank_absolute: 6, domain: "local.lv", url: "https://local.lv/", title: "Local" },
      { type: "paid", rank_group: 9, rank_absolute: 9, domain: "", url: "", title: "no domain" },
      { type: "images", rank_group: 1, rank_absolute: 10, domain: "img.lv", url: "https://img.lv/" },
    ] }],
  }],
};
export const DFS_NO_ADS = { status_code: 20000, tasks: [{ status_code: 20000, cost: 0.002, result: [{ items: [{ type: "organic", rank_group: 1, rank_absolute: 1, domain: "polar.lv", url: "https://polar.lv/", title: "P" }] }] }] };
export const DFS_AUTH_ERR = { status_code: 40100, status_message: "Authentication failed.", tasks: [{ status_code: 40100, status_message: "Authentication failed." }] };
