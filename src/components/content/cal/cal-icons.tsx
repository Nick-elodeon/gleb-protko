import type { ReactNode, SVGProps } from "react";

/** The calendar's icons (the same 24-pixel outlines Social Assist draws), written here because the panel has no icon package. */
export type IconProps = Omit<SVGProps<SVGSVGElement>, "ref"> & { size?: number | string; strokeWidth?: number | string };

function make(name: string, body: ReactNode) {
  const Icon = ({ size = 24, strokeWidth = 2, ...rest }: IconProps) => (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" {...rest}>{body}</svg>
  );
  Icon.displayName = name;
  return Icon;
}

export const ChevronLeft = make("ChevronLeft", <path d="m15 18-6-6 6-6"/>);
export const ChevronRight = make("ChevronRight", <path d="m9 18 6-6-6-6"/>);
export const Plus = make("Plus", <><path d="M5 12h14"/><path d="M12 5v14"/></>);
export const X = make("X", <><path d="M18 6 6 18"/><path d="m6 6 12 12"/></>);
export const Check = make("Check", <path d="M20 6 9 17l-5-5"/>);
export const Circle = make("Circle", <circle cx="12" cy="12" r="10"/>);
export const CircleCheck = make("CircleCheck", <><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></>);
export const Clock = make("Clock", <><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></>);
export const ArrowUpRight = make("ArrowUpRight", <><path d="M7 7h10v10"/><path d="M7 17 17 7"/></>);
export const ArrowRight = make("ArrowRight", <><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></>);
export const AtSign = make("AtSign", <><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/></>);
export const CalendarDays = make("CalendarDays", <><path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/><path d="M8 18h.01"/><path d="M12 18h.01"/><path d="M16 18h.01"/></>);
export const Clapperboard = make("Clapperboard", <><path d="M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3Z"/><path d="m6.2 5.3 3.1 3.9"/><path d="m12.4 3.4 3.1 4"/><path d="M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></>);
export const Ellipsis = make("Ellipsis", <><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></>);
export const FileText = make("FileText", <><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></>);
export const Image = make("Image", <><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></>);
export const Images = make("Images", <><path d="M18 22H4a2 2 0 0 1-2-2V6"/><path d="m22 13-1.296-1.296a2.41 2.41 0 0 0-3.408 0L11 18"/><circle cx="12" cy="8" r="2"/><rect width="16" height="16" x="6" y="2" rx="2"/></>);
export const ListFilter = make("ListFilter", <><path d="M3 6h18"/><path d="M7 12h10"/><path d="M10 18h4"/></>);
export const List = make("List", <><path d="M3 12h.01"/><path d="M3 18h.01"/><path d="M3 6h.01"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M8 6h13"/></>);
export const LoaderCircle = make("LoaderCircle", <path d="M21 12a9 9 0 1 1-6.219-8.56"/>);
export const Lock = make("Lock", <><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></>);
export const Pencil = make("Pencil", <><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/></>);
export const RectangleVertical = make("RectangleVertical", <rect width="12" height="20" x="6" y="2" rx="2"/>);
export const TriangleAlert = make("TriangleAlert", <><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></>);
export const Copy = make("Copy", <><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></>);
export const Download = make("Download", <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/></>);
export const Minus = make("Minus", <path d="M5 12h14"/>);
export const Sparkles = make("Sparkles", <><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/></>);
export const Repeat = make("Repeat", <><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></>);
