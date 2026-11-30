import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import { consumeLoginToken, readNext, safeNext, setSessionCookie } from "@/lib/auth";
import { appUrl } from "@/lib/email";

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("token") ?? "";
  const session = token ? await consumeLoginToken(token) : null;
  if (!session) return NextResponse.redirect(appUrl("/login?bad=1"));
  await setSessionCookie(session);
  // Back to the page she came from (e.g. a shared event), if any.
  const next = safeNext(req.nextUrl.searchParams.get("next")) ?? (await readNext());
  (await cookies()).delete("sk_next");
  // On a phone the link may have opened inside Gmail or Instagram: offer to open it in the real browser too.
  const phone = req.nextUrl.searchParams.get("ext") !== "1" && /iPhone|iPad|Android/i.test(req.headers.get("user-agent") ?? "");
  if (phone) return NextResponse.redirect(appUrl(`/auth/ok?token=${encodeURIComponent(token)}${next ? `&next=${encodeURIComponent(next)}` : ""}`));
  return NextResponse.redirect(appUrl(next ?? "/"));
}
