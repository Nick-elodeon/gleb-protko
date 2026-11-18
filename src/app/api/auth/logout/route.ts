import { panelUrl } from "@/lib/http";
import { NextResponse } from "next/server";
import { destroySession } from "@/lib/auth";

export async function POST(req: Request) {
  await destroySession();
  return NextResponse.redirect(panelUrl("/login", req), 303);
}
