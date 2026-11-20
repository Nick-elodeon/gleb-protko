import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { SCRIPT_TEMPLATE, filledScript } from "@/lib/ads/google-script/template";

describe("шаблон скрипта Google Ads", () => {
  it("совпадает с docs/runbooks/google-ads-script.js", () => {
    expect(SCRIPT_TEMPLATE).toBe(readFileSync("docs/runbooks/google-ads-script.js", "utf8"));
  });
  it("вписывает адрес и ключ", () => {
    const s = filledScript("https://panel.example.com/", "k".repeat(64));
    expect(s).toContain("var PANEL_URL = 'https://panel.example.com';");
    expect(s).toContain(`var INGEST_KEY = '${"k".repeat(64)}';`);
    expect(s).not.toContain("ВСТАВЬТЕ_СЕКРЕТ");
  });
});
