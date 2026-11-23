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
  it("Word/Excel с правильным типом файла принимаются везде (тип содержит «openxml», это не XML-разметка)", () => {
    const xlsx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("xl/workbook.xml"), Buffer.alloc(32)]);
    expect(validateUpload({ buf: xlsx, name: "report.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })).toMatchObject({ ext: "xlsx" });
  });
  it("в переносе: CSV в старой кодировке и XML-счёт — только скачивание", () => {
    expect(validateUpload({ buf: Buffer.from([0x41, 0x3b, 0xe2, 0xe8, 0x0a]), name: "Bite_Inv.csv", archive: true })).toMatchObject({ ext: "csv", inline: false });
    expect(validateUpload({ buf: Buffer.from("<?xml version=\"1.0\"?><Invoice/>"), name: "OUTGOING_INVOICE1.xml", mime: "text/xml", archive: true })).toMatchObject({ ext: "xml", mime: "application/octet-stream", inline: false });
    expect(() => validateUpload({ buf: Buffer.from("<?xml version=\"1.0\"?><a/>"), name: "a.xml", mime: "text/xml" })).toThrow();
  });
  it("скрипты и HTML не проходят и в переносе", () => {
    expect(() => validateUpload({ buf: Buffer.from("<html><script>x</script></html>"), name: "a.html", archive: true })).toThrow();
  });
});
