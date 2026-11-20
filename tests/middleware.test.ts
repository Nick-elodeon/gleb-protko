import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { middleware, safeNext } from "@/middleware";

const go = async (url: string) => middleware(new NextRequest(`http://localhost${url}`));
const loc = (r: Response) => new URL(r.headers.get("location")!);

describe("middleware: возврат после входа", () => {
  it("разлогиненный /decisions?open=ID уходит на /login?next=… с query", async () => {
    const id = "0b6f6a4e-6f4a-4c0e-9d0e-0a1b2c3d4e5f";
    const r = await go(`/decisions?open=${id}`);
    expect(r.status).toBe(307);
    const u = loc(r);
    expect(u.pathname).toBe("/login");
    expect(u.searchParams.get("next")).toBe(`/decisions?open=${id}`);
    expect([...u.searchParams.keys()]).toEqual(["next"]);
  });
  it("несколько параметров и кириллица не теряются", async () => {
    const u = loc(await go("/finance?month=2026-10&q=%D0%90"));
    expect(u.searchParams.get("next")).toBe("/finance?month=2026-10&q=%D0%90");
  });
  it("без query — только путь", async () => { expect(loc(await go("/inbox")).searchParams.get("next")).toBe("/inbox"); });
  it("API без сессии отвечает 401, не редиректом", async () => { expect((await go("/api/decisions")).status).toBe(401); });
  it("страница входа и публичные пути не трогаются", async () => {
    expect((await go("/login?next=%2Fdecisions")).headers.get("location")).toBeNull();
    expect((await go("/api/health")).headers.get("location")).toBeNull();
  });
});

describe("safeNext: только свой адрес", () => {
  it("свой путь с query проходит", () => { expect(safeNext("/decisions", "?open=1")).toBe("/decisions?open=1"); expect(safeNext("/", "")).toBe("/"); });
  it("чужой хост и обходы превращаются в /", () => {
    expect(safeNext("//evil.example", "")).toBe("/");
    expect(safeNext("//evil.example", "?a=1")).toBe("/");
    expect(safeNext("/\\evil.example", "")).toBe("/");
    expect(safeNext("evil", "")).toBe("/");
  });
});
