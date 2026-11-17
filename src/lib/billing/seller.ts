/** Seller details printed on invoices (one SIA for both businesses, Q11): `money.seller`, falling back to «Реквизиты» (homestory.company). */
import { getSetting } from "../settings";
import type { InvoiceParty } from "../db/schema";

export const SELLER_WARNING = "Заполните реквизиты";

export async function sellerDetails(): Promise<{ seller: InvoiceParty; missing: string[]; warning: string | null }> {
  const [own, legacy, vat] = await Promise.all([getSetting("money.seller"), getSetting("homestory.company"), getSetting("money.vat")]);
  const src = own.name.trim() ? own : { name: legacy.name, regNo: legacy.regNo, vatNo: legacy.vatNo, address: legacy.address, phone: legacy.phone, email: legacy.email, iban: legacy.iban, bank: legacy.bank };
  const seller: InvoiceParty = {
    name: src.name.trim(), regNo: src.regNo.trim(), vatNo: src.vatNo.trim(), address: src.address.trim(),
    phone: src.phone.trim(), email: src.email.trim(), iban: src.iban.replace(/\s+/g, "").toUpperCase(), bank: src.bank.trim(),
  };
  const missing = [
    !seller.name && "название компании", !seller.regNo && "рег. номер", !seller.address && "юридический адрес",
    !seller.iban && "IBAN", vat.mode !== "off" && !seller.vatNo && "номер плательщика PVN",
  ].filter(Boolean) as string[];
  return { seller, missing, warning: missing.length ? `${SELLER_WARNING}: ${missing.join(", ")}. Без них счёт нельзя считать готовым к отправке.` : null };
}
