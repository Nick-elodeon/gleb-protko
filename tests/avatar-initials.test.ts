import { describe, it, expect } from "vitest";
import { avatarInitials } from "@/components/ui";

describe("avatarInitials", () => {
  it("без скобок и знаков", () => {
    expect(avatarInitials("Анна (админ Polar)")).toBe("А");
    expect(avatarInitials("Илзе (менеджер HomeStory)")).toBe("И");
    expect(avatarInitials("Глеб Протько")).toBe("ГП");
    expect(avatarInitials("\"Ольга\" - швея")).toBe("ОШ");
    expect(avatarInitials("gleb@local")).toBe("G");
    expect(avatarInitials("  ")).toBe("?");
  });
});
