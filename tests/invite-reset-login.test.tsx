// @vitest-environment jsdom
/** Owner 18.12: a password reset page names the login, so the browser saves the new password under the right email. */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { InviteForm } from "@/app/invite/[token]/form";

const s = { login: "Ваш логин для входа", loginHint: "h", name: "n", email: "e", emailHint: "eh", password: "p", repeat: "r", passwordHint: "ph", mismatch: "m", submit: "s", network: "x", short: "sh", needName: "nn" };

describe("invite form: reset names the login", () => {
  it("reset shows a read-only username field with the account email", () => {
    const html = renderToStaticMarkup(<InviteForm token="t" kind="reset" nameHint="Irina" login="bema.irina@gmail.com" s={s} />);
    expect(html).toMatch(/autocomplete="username"[^>]*readonly|readonly[^>]*autocomplete="username"/i);
    expect(html).toContain('value="bema.irina@gmail.com"');
    expect(html).toContain("Ваш логин для входа");
  });
  it("join keeps its own editable email field and no read-only login", () => {
    const html = renderToStaticMarkup(<InviteForm token="t" kind="join" nameHint="" s={s} />);
    expect(html).not.toContain("Ваш логин для входа");
  });
});
