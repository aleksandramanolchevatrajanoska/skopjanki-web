import type { Event, Prisma, PrismaClient, Reservation, User } from "@prisma/client";
import { sendMail, type Mail } from "../email";
import { hasCaptainSeat, pricesFor, splitPrices, type Prices } from "../pricing";
import { isMember } from "../membership";
import { HOUR } from "../time";

export type Tx = Prisma.TransactionClient;
export type Db = PrismaClient;
export type Outbox = Mail[];

export class AppError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

export async function flush(out: Outbox) {
  for (const m of out) await sendMail(m);
}

/** Row lock so two girls cannot take the last seat at the same time. */
export async function lockEventRow(tx: Tx, eventId: string) {
  await tx.$queryRaw`SELECT id FROM "Event" WHERE id = ${eventId} FOR UPDATE`;
}

export function seatTakenWhere(eventId: string, now: Date): Prisma.ReservationWhereInput {
  return {
    eventId,
    OR: [
      { status: "CONFIRMED" },
      { status: "OFFERED", offeredUntil: { gt: now } },
      { status: "PENDING_PAYMENT", holdUntil: { gt: now } },
    ],
  };
}

export async function seatsTaken(tx: Tx, eventId: string, now: Date) {
  return tx.reservation.count({ where: seatTakenWhere(eventId, now) });
}

export function earlyAccessEnds(e: Pick<Event, "publishedAt" | "memberEarlyHours">) {
  return e.publishedAt ? new Date(e.publishedAt.getTime() + e.memberEarlyHours * HOUR) : null;
}

export function lockTime(e: Pick<Event, "startsAt" | "lockHours">) {
  return new Date(e.startsAt.getTime() - e.lockHours * HOUR);
}

/** Paying = confirmed girls except the captain (she plays free). */
export function payingCounts(e: Pick<Event, "captainId" | "kind">, rs: Pick<Reservation, "userId" | "isMember" | "status" | "attended">[], onlyAttended = false) {
  let members = 0;
  let nonMembers = 0;
  for (const r of rs) {
    if (r.status !== "CONFIRMED") continue;
    if (hasCaptainSeat(e) && r.userId === e.captainId) continue;
    if (onlyAttended && r.attended !== true) continue;
    if (r.isMember) members++;
    else nonMembers++;
  }
  return { members, nonMembers };
}

/** The frozen price, or today's split if more girls joined since and it came out lower. */
export function lockedLower(locked: Prices, current: Prices | null): Prices {
  if (!current) return locked;
  return { member: Math.min(locked.member, current.member), nonMember: Math.min(locked.nonMember, current.nonMember) };
}

export function priceForGirl(p: Prices, member: boolean) {
  return member ? p.member : p.nonMember;
}

/**
 * Freezes the cash price for a weekly-type event (48h before by default). After that the price
 * never goes up (someone leaving does not make it dearer), but it goes down when more girls join.
 */
export async function lockPrices(tx: Tx, event: Event, now: Date): Promise<{ event: Event; prices: Prices }> {
  if (event.lockedAt && event.lockedPriceMember != null && event.lockedPriceNonMember != null) {
    const locked = { member: event.lockedPriceMember, nonMember: event.lockedPriceNonMember };
    const rs = await tx.reservation.findMany({ where: { eventId: event.id, status: "CONFIRMED" } });
    const c = payingCounts(event, rs);
    const nowPrices = event.pricingMode === "SPLIT" && c.members + c.nonMembers > 0 ? pricesFor(event, c.nonMembers, c.members) : null;
    const lower = lockedLower(locked, nowPrices);
    if (lower.member === locked.member && lower.nonMember === locked.nonMember) return { event, prices: locked };
    const updated = await tx.event.update({ where: { id: event.id }, data: { lockedPriceMember: lower.member, lockedPriceNonMember: lower.nonMember } });
    return { event: updated, prices: lower };
  }
  const rs = await tx.reservation.findMany({ where: { eventId: event.id, status: "CONFIRMED" }, include: { user: true } });
  for (const r of rs) {
    const m = isMember(r.user, now);
    if (m !== r.isMember) await tx.reservation.update({ where: { id: r.id }, data: { isMember: m } });
    r.isMember = m;
  }
  const c = payingCounts(event, rs);
  const prices =
    pricesFor(event, c.nonMembers, c.members) ??
    (event.totalCost != null ? splitPrices(event.totalCost, 1, 0, event.memberDiscountPct) : null) ?? { member: 0, nonMember: 0 };
  const updated = await tx.event.update({
    where: { id: event.id },
    data: { lockedAt: now, lockedPriceMember: prices.member, lockedPriceNonMember: prices.nonMember },
  });
  return { event: updated, prices };
}

/**
 * A girl who signed up as a non-member and has since become a member pays the member price on her
 * coming terms, even after the price is locked (the locked member price applies to her).
 * Fusion is paid online at sign-up, so it is left as it is.
 */
export async function upgradeNewMembers(db: Tx | Db, now: Date, userId?: string) {
  const res = await db.reservation.updateMany({
    where: {
      isMember: false,
      status: { in: ["CONFIRMED", "OFFERED", "PENDING_PAYMENT"] },
      event: { kind: { not: "FUSION" }, startsAt: { gt: now } },
      user: { ...(userId ? { id: userId } : {}), OR: [{ isOwner: true }, { memberUntil: { gt: now } }] },
    },
    data: { isMember: true },
  });
  return res.count;
}

export type ReservationWithUser = Reservation & { user: User };

export async function ownerEmailsFromDb(db: Tx | Db) {
  const owners = await db.user.findMany({ where: { isOwner: true }, select: { email: true } });
  const env = (process.env.OWNER_EMAILS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return Array.from(new Set([...owners.map((o) => o.email), ...env]));
}

/** A short email to the organiser about something a girl did on the site (never about the organiser's own actions). */
export async function tellOwner(db: Tx | Db, actor: { isOwner: boolean } | null, subject: string, text: string) {
  if (actor?.isOwner) return;
  const to = await ownerEmailsFromDb(db);
  if (to.length) await sendMail({ to, subject, text });
}

/**
 * How many of her 4 free events (without a membership) she has used: every event she is in as a
 * non-member (signed up, offered a seat or paying), past or coming, unless she cancelled or was marked absent.
 */
export async function trialEventsUsed(db: Tx | Db, userId: string) {
  return db.reservation.count({
    where: { userId, isMember: false, status: { in: ["CONFIRMED", "OFFERED", "PENDING_PAYMENT"] }, OR: [{ attended: null }, { attended: true }] },
  });
}
