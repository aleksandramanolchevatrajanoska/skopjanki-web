import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { formatDateTime } from "@/lib/time";
import { answerRsvp } from "@/lib/services/reservations";

export const metadata: Metadata = { title: "Доаѓаш? · Скопјанки", robots: { index: false } };

async function answer(form: FormData) {
  "use server";
  const token = String(form.get("token"));
  const coming = form.get("coming") === "1";
  let done = coming ? "yes" : "no";
  try {
    await answerRsvp(prisma, token, coming);
  } catch {
    done = "late";
  }
  redirect(`/potvrdi/${token}?done=${done}`);
}

/**
 * Opened from the reminder email, no sign-in needed: the secret link is her key for this one seat.
 * The answer is a button (POST), so mail scanners that open links can't answer for her.
 */
export default async function Rsvp({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ done?: string }> }) {
  const { token } = await params;
  const { done } = await searchParams;
  const r = await prisma.reservation.findUnique({
    where: { rsvpToken: token },
    include: { user: { select: { name: true } }, event: { include: { partner: { select: { name: true, address: true } } } } },
  });
  if (!r) notFound();
  const e = r.event;
  const first = r.user.name.split(/\s+/)[0];
  const where = [e.place, e.partner?.name, e.partner?.address].filter(Boolean).join(", ");
  const started = e.startsAt <= new Date();

  let body: React.ReactNode;
  if (done === "yes" || (!done && r.status === "CONFIRMED" && r.confirmedAt)) {
    body = <p className="notice ok">Супер, те чекаме! ✓ Потврдено дека доаѓаш.</p>;
  } else if (done === "no" || r.status === "CANCELLED") {
    body = <p className="notice">Во ред, те тргнавме од листата и местото оди на следната девојка. Ништо не должиш. Се гледаме следниот пат 💛</p>;
  } else if (done === "late" || started) {
    body = <p className="notice">Настанот веќе започна, па не може да се промени преку овој линк.</p>;
  } else if (r.status !== "CONFIRMED") {
    body = <p className="notice">Немаш потврдено место на овој настан.</p>;
  } else {
    body = (
      <form action={answer} className="row" style={{ gap: 12, flexWrap: "wrap" }}>
        <input type="hidden" name="token" value={token} />
        <button className="btn pink" type="submit" name="coming" value="1">✓ Доаѓам</button>
        <button className="btn ghost" type="submit" name="coming" value="0">Не можам да дојдам</button>
      </form>
    );
  }

  return (
    <div className="standalone" style={{ maxWidth: 520, margin: "0 auto", padding: "0 16px 48px" }}>
      <header className="standalone-head">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.png" alt="Скопјанки – Active Girls Club" />
      </header>
      <h1 style={{ marginBottom: 4 }}>Здраво {first}, доаѓаш?</h1>
      <p className="lead" style={{ marginTop: 0 }}>{e.title}</p>
      <p className="meta">{formatDateTime(e.startsAt, "mk")}{where ? ` · ${where}` : ""}</p>
      <div style={{ marginTop: 20 }}>{body}</div>
      <p className="meta" style={{ marginTop: 28 }}><a href={`/app/events/${e.id}`}>Отвори го настанот</a></p>
    </div>
  );
}
