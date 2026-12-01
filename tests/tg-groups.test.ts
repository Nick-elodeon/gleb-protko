import { describe, it, expect } from "vitest";
import { businessFromText, materialsCommand } from "@/lib/pool/tg-groups";

describe("группа материалов", () => {
  it("бренд из подписи", () => {
    expect(businessFromText("Объект на Пурвциемсе #homestory")).toBe("homestory");
    expect(businessFromText("#HS шторы")).toBe("homestory");
    expect(businessFromText("купель утром #polar")).toBe("polar");
    expect(businessFromText("#поляр")).toBe("polar");
    expect(businessFromText("#polarbear")).toBeNull();
    expect(businessFromText("просто фото")).toBeNull();
  });
  it("команда /materials", () => {
    expect(materialsCommand("/materials")).toBe("ask");
    expect(materialsCommand("/materials@prc_bot polar")).toBe("polar");
    expect(materialsCommand("/materials homestory")).toBe("homestory");
    expect(materialsCommand("/материалы off")).toBe("off");
    expect(materialsCommand("/start")).toBeNull();
    expect(materialsCommand("materials")).toBeNull();
  });
});
