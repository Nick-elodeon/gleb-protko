import { describe, expect, it } from "vitest";
import { validateUpload } from "@/lib/files/validate";

const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)]);
const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("some/file.txt"), Buffer.alloc(32)]);
const rar = Buffer.concat([Buffer.from("Rar!\x1a\x07\x00", "latin1"), Buffer.alloc(32)]);

describe("перенос архива Bitrix: старые Word/Excel и архивы — только скачивание", () => {
  it("обычная загрузка их по-прежнему не принимает", () => {
    expect(() => validateUpload({ buf: ole, name: "smeta.xls" })).toThrow();
    expect(() => validateUpload({ buf: zip, name: "foto.zip" })).toThrow();
  });
  it("перенос принимает и не показывает в браузере", () => {
    expect(validateUpload({ buf: ole, name: "smeta.xls", archive: true })).toMatchObject({ ext: "xls", inline: false });
    expect(validateUpload({ buf: ole, name: "dogovor.doc", archive: true })).toMatchObject({ ext: "doc", inline: false });
    expect(validateUpload({ buf: zip, name: "foto.zip", archive: true })).toMatchObject({ ext: "zip", inline: false });
    expect(validateUpload({ buf: rar, name: "a.rar", archive: true })).toMatchObject({ ext: "rar", inline: false });
  });
  it("скрипты и HTML не проходят и в переносе", () => {
    expect(() => validateUpload({ buf: Buffer.from("<html><script>x</script></html>"), name: "a.html", archive: true })).toThrow();
  });
});
