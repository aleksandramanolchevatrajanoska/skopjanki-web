import { NextResponse, type NextRequest } from "next/server";
import { currentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { dicts } from "@/lib/i18n";
import { AppError } from "@/lib/services/common";
import { addWeeklyImage } from "@/lib/services/weekly";

/** A picture for the weekly letter: the organiser only. */
export async function POST(req: NextRequest) {
  const user = await currentUser();
  const t = dicts[user?.locale === "mk" ? "mk" : "en"];
  if (!user || !user.isOwner) return NextResponse.json({ message: t.errors.FORBIDDEN }, { status: 403 });
  const form = await req.formData();
  const file = form.get("photo");
  if (!(file instanceof Blob)) return NextResponse.json({ message: t.errors.BAD_INPUT }, { status: 400 });
  try {
    await addWeeklyImage(prisma, String(form.get("week") ?? ""), file.type, Buffer.from(await file.arrayBuffer()));
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof AppError) return NextResponse.json({ message: t.errors[err.code] ?? t.errors.BAD_INPUT }, { status: 400 });
    throw err;
  }
}
