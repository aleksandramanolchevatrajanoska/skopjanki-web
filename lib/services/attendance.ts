import { pricesFor, type Prices } from "../pricing";
import { AppError, flush, lockEventRow, lockPrices, payingCounts, type Db, type Outbox } from "./common";

async function assertCaptainOrOwner(db: Db, actorId: string, eventId: string) {
  const [actor, e] = await Promise.all([
    db.user.findUniqueOrThrow({ where: { id: actorId } }),
    db.event.findUniqueOrThrow({ where: { id: eventId } }),
  ]);
  if (!actor.isOwner && e.captainId !== actorId) throw new AppError("FORBIDDEN");
  return e;
}

/**
 * The captain marks who came. Nobody owes anything for not coming (the club pays the partner for
 * empty seats); the girls who came pay the locked price, or less if more girls came.
 */
export async function saveAttendance(db: Db, actorId: string, eventId: string, attendedUserIds: string[], now = new Date()): Promise<Prices | null> {
  const e0 = await assertCaptainOrOwner(db, actorId, eventId);
  if (e0.kind === "FUSION") throw new AppError("NO_CASH_FOR_FUSION");
  if (now.getTime() < e0.startsAt.getTime() - 3 * 3600_000) throw new AppError("TOO_EARLY");
  const came = new Set(attendedUserIds);
  const out: Outbox = [];
  const prices = await db.$transaction(async (tx) => {
    await lockEventRow(tx, eventId);
    const e = await tx.event.findUniqueOrThrow({ where: { id: eventId } });
    const { prices: locked } = await lockPrices(tx, e, now);
    const rs = await tx.reservation.findMany({ where: { eventId, status: "CONFIRMED" } });
    for (const r of rs) {
      const attended = r.userId === e.captainId ? true : came.has(r.userId);
      await tx.reservation.update({ where: { id: r.id }, data: { attended } });
      r.attended = attended;
      if (r.userId === e.captainId) continue; // she always counts as came
      // Nobody owes for not coming: the club settles empty seats with the partner.
      if (attended) await tx.debt.deleteMany({ where: { userId: r.userId, eventId, reason: "NO_SHOW", paidAt: null } });
    }
    // Girls the captain added by hand ("guest:<id>") count like everyone else who came.
    const guests = await tx.eventGuest.findMany({ where: { eventId } });
    for (const g of guests) {
      g.attended = came.has(`guest:${g.id}`);
      await tx.eventGuest.update({ where: { id: g.id }, data: { attended: g.attended } });
    }
    await tx.event.update({ where: { id: eventId }, data: { attendanceClosedAt: now } });
    const c = payingCounts(e, rs, true);
    const gm = guests.filter((g) => g.attended && g.isMember).length;
    const gn = guests.filter((g) => g.attended && !g.isMember).length;
    // Girls who came pay the locked price, or less if more came than signed up; never more.
    const now2 = pricesFor(e, c.nonMembers + gn, c.members + gm);
    return now2 ? { member: Math.min(now2.member, locked.member), nonMember: Math.min(now2.nonMember, locked.nonMember) } : locked;
  });
  await flush(out);
  return prices;
}

/** Captain (of a term where she is signed up) or organiser marks an old debt as paid. */
export async function markDebtPaid(db: Db, actorId: string, debtId: string, now = new Date()) {
  const [actor, debt] = await Promise.all([
    db.user.findUniqueOrThrow({ where: { id: actorId } }),
    db.debt.findUniqueOrThrow({ where: { id: debtId } }),
  ]);
  if (!actor.isOwner) {
    const shared = await db.event.findFirst({
      where: { captainId: actorId, reservations: { some: { userId: debt.userId, status: "CONFIRMED" } } },
    });
    if (!shared) throw new AppError("FORBIDDEN");
  }
  return db.debt.update({ where: { id: debtId }, data: { paidAt: now, collectedById: actorId } });
}

export async function openDebts(db: Db, userId: string) {
  return db.debt.findMany({ where: { userId, paidAt: null, waivedAt: null }, include: { event: true }, orderBy: { createdAt: "asc" } });
}
