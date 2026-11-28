import { describe, it, expect } from "vitest";
import { objectResponse, putObject } from "@/lib/storage";
import { env } from "@/lib/env";

describe("отдача файлов с Range (видео играет и перематывается, Safari тоже)", () => {
  it("целиком, кусок, хвост и ошибка диапазона", async () => {
    if (env().STORAGE_DRIVER !== "local") return;
    const key = `vid/test-range-${Date.now()}.mp4`;
    await putObject(key, Buffer.from("0123456789"), "video/mp4");
    const get = (range?: string) => objectResponse(new Request("http://x/", { headers: range ? { range } : {} }), key, { "content-type": "video/mp4" });
    const all = await get();
    expect(all.status).toBe(200);
    expect(all.headers.get("accept-ranges")).toBe("bytes");
    expect(await all.text()).toBe("0123456789");
    const part = await get("bytes=2-5");
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await part.text()).toBe("2345");
    const open = await get("bytes=7-");
    expect(await open.text()).toBe("789");
    const tail = await get("bytes=-3");
    expect(await tail.text()).toBe("789");
    expect((await get("bytes=20-30")).status).toBe(416);
  });
});
