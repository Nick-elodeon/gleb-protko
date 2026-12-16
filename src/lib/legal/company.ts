/** The legal entity behind the public pages /privacy, /terms and /data-deletion (shown in the footer of each). */
export const COMPANY = {
  name: "SIA «Homestory»",
  regNo: "44103132266",
  vat: "LV44103132266",
  address: "Brīvības iela 148A-2, Rīga, Latvia",
  email: "homestoryriga@gmail.com",
} as const;

/** Days within which a deletion request is completed (also the default `requestDays` of the data-request journal). */
export const DELETION_DAYS = 30;
