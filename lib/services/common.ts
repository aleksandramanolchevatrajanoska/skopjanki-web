import type { Event, Prisma, PrismaClient, Reservation, ReservationStatus, User } from "@prisma/client";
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

/** Seats taken: girls signed up (or holding a seat) plus the girls the organiser added by hand. */
export async function seatsTaken(tx: Tx, eventId: string, now: Date) {
  const [signed, guests] = await Promise.all([tx.reservation.count({ where: seatTakenWhere(eventId, now) }), tx.eventGuest.count({ where: { eventId } })]);
  return signed + guests;
}

/** The girls added by hand to an event, for the price split. */
export function guestsOf(db: Tx | Db, eventId: string) {
  return db.eventGuest.findMany({ where: { eventId }, select: { isMember: true, attended: true } });
}

/** End of the members' first hours. A member's own plan has none: everyone can join straight away. */
export function earlyAccessEnds(e: Pick<Event, "publishedAt" | "memberEarlyHours" | "kind"> & { pickWaitlist?: boolean }) {
  if (!e.publishedAt) return null;
  if (e.pickWaitlist) return null; // the owner picks who comes: no members-first window
  return new Date(e.publishedAt.getTime() + (e.kind === "MEMBER_PLAN" ? 0 : e.memberEarlyHours) * HOUR);
}

export function lockTime(e: Pick<Event, "startsAt" | "lockHours">) {
  return new Date(e.startsAt.getTime() - e.lockHours * HOUR);
}

/** Paying = confirmed girls except the captain (she plays free). */
export type GuestCount = { isMember: boolean; attended?: boolean | null };
/** Girls who pay a share: those signed up (not a free captain) plus the girls the organiser added by hand. */
export function payingCounts(e: Pick<Event, "captainId" | "kind"> & { captainPays?: boolean }, rs: Pick<Reservation, "userId" | "isMember" | "status" | "attended">[], onlyAttended = false, guests: GuestCount[] = []) {
  let members = 0;
  let nonMembers = 0;
  for (const g of guests) {
    if (onlyAttended && g.attended !== true) continue;
    if (g.isMember) members++;
    else nonMembers++;
  }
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
 * Freezes the cash price for a weekly-type event (48h before by default). After that it goes down
 * when more girls join, and is shared again (up) when a girl leaves: the court is paid in full on the day.
 */
export async function lockPrices(tx: Tx, event: Event, now: Date): Promise<{ event: Event; prices: Prices }> {
  if (event.lockedAt && event.lockedPriceMember != null && event.lockedPriceNonMember != null) {
    const locked = { member: event.lockedPriceMember, nonMember: event.lockedPriceNonMember };
    const rs = await tx.reservation.findMany({ where: { eventId: event.id, status: "CONFIRMED" } });
    const c = payingCounts(event, rs, false, await guestsOf(tx, event.id));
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
  const c = payingCounts(event, rs, false, await guestsOf(tx, event.id));
  const prices =
    pricesFor(event, c.nonMembers, c.members) ??
    (event.totalCost != null ? splitPrices(event.totalCost, 1, 0, 0) : null) ?? { member: 0, nonMember: 0 };
  const updated = await tx.event.update({
    where: { id: event.id },
    data: { lockedAt: now, lockedPriceMember: prices.member, lockedPriceNonMember: prices.nonMember },
  });
  return { event: updated, prices };
}

/**
 * A girl who signed up as a non-member and has since become a member pays the member price on her
 * coming terms, even after the price is locked; a locked split is then shared again among everyone.
 * Fusion is paid online at sign-up, so it is left as it is.
 */
export async function upgradeNewMembers(db: Tx | Db, now: Date, userId?: string) {
  const where = {
    isMember: false,
    status: { in: ["CONFIRMED", "OFFERED", "PENDING_PAYMENT"] as ReservationStatus[] },
    event: { kind: { not: "FUSION" as const }, startsAt: { gt: now } },
    user: { ...(userId ? { id: userId } : {}), OR: [{ isOwner: true }, { memberUntil: { gt: now } }] },
  };
  const found = await db.reservation.findMany({ where, select: { id: true, eventId: true } });
  if (!found.length) return 0;
  await db.reservation.updateMany({ where: { id: { in: found.map((r) => r.id) } }, data: { isMember: true } });
  // A locked split price is shared again: one more member means less money in, so the shares move.
  for (const eventId of new Set(found.map((r) => r.eventId))) await reshareLocked(db, eventId);
  return found.length;
}

/**
 * Shares a locked split price again among the girls on the list now, up or down. Used when the
 * list changes with nobody owing anything: the organiser takes a girl off, approves her leaving,
 * removes the captain, or a girl becomes a member.
 */
export async function reshareLocked(db: Tx | Db, eventId: string) {
  const e = await db.event.findUniqueOrThrow({ where: { id: eventId } });
  if (!e.lockedAt || e.pricingMode !== "SPLIT") return;
  const rs = await db.reservation.findMany({ where: { eventId, status: "CONFIRMED" } });
  const c = payingCounts(e, rs, false, await guestsOf(db, eventId));
  const p = c.members + c.nonMembers > 0 ? pricesFor(e, c.nonMembers, c.members) : null;
  // It only ever goes down: when a girl leaves, the club pays the partner for her seat, not the others.
  if (p && e.lockedPriceMember != null && e.lockedPriceNonMember != null) {
    const lower = lockedLower({ member: e.lockedPriceMember, nonMember: e.lockedPriceNonMember }, p);
    await db.event.update({ where: { id: eventId }, data: { lockedPriceMember: lower.member, lockedPriceNonMember: lower.nonMember } });
  }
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

/**
 * The organiser fixes the price now, from the girls signed up at this moment. After that it only
 * goes down (if more girls join), never up. `false` lets it follow the sign-ups again.
 */
export async function fixPriceNow(db: Db, eventId: string, fix: boolean, now = new Date()) {
  const e = await db.event.findUniqueOrThrow({ where: { id: eventId } });
  if (!fix) {
    await db.event.update({ where: { id: eventId }, data: { lockedPriceMember: null, lockedPriceNonMember: null } });
    return null;
  }
  const rs = await db.reservation.findMany({ where: { eventId, status: "CONFIRMED" } });
  const c = payingCounts(e, rs, false, await guestsOf(db, eventId));
  const p = c.members + c.nonMembers > 0 ? pricesFor(e, c.nonMembers, c.members) : pricesFor(e, 1, 0);
  if (!p) throw new AppError("PRICE_NOT_SET");
  await db.event.update({ where: { id: eventId }, data: { lockedAt: e.lockedAt ?? now, lockedPriceMember: p.member, lockedPriceNonMember: p.nonMember } });
  return p;
}
