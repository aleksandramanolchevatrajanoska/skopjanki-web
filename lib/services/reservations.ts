import type { Event } from "@prisma/client";
import { appUrl } from "../email";
import { isMember, isMembersOnly, TRIAL_EVENTS } from "../membership";
import { hasPrice, pricesFor } from "../pricing";
import { DAY, HOUR, formatDateTime } from "../time";
import {
  AppError, payingCounts, reshareLocked, flush, lockEventRow, lockPrices, lockTime, earlyAccessEnds, seatsTaken, ownerEmailsFromDb, trialEventsUsed,
  type Db, type Outbox, type Tx,
} from "./common";

const HOLD_MINUTES = 30; // Stripe Checkout sessions last at least 30 minutes
const OFFER_HOURS = 12;
const FUSION_REFUND_DAYS = 7;
/** In the last 24 hours nothing changes by itself: no new sign-ups, and leaving needs approval. */
export const CHANGE_LOCK_HOURS = 24;
// Girls come and go freely until the start: leaving never needs approval any more.
export const changesLocked = (_e: { startsAt: Date }, _now: Date) => false;

export type ReserveResult = {
  reservationId: string;
  status: "CONFIRMED" | "WAITLIST" | "PENDING_PAYMENT";
  amountDue?: number;
};

function fusionPrice(e: Event, member: boolean) {
  const p = pricesFor(e, 0, 0);
  if (!p) return 0; // no price: a plain sign-up, nothing to pay on the site
  return member ? p.member : p.nonMember;
}

/** Reserve a seat. Members can book from publication; everyone else after the members-first window. */
export async function reserve(db: Db, userId: string, eventId: string, now = new Date()): Promise<ReserveResult> {
  const out: Outbox = [];
  const res = await db.$transaction(async (tx) => {
    await lockEventRow(tx, eventId);
    const event = await tx.event.findUnique({ where: { id: eventId } });
    if (!event || event.status !== "APPROVED") throw new AppError("EVENT_NOT_OPEN");
    if (event.startsAt <= now) throw new AppError("EVENT_STARTED");
    // Announced terms open once they have a price; fusion events can take sign-ups with no price at all.
    if (event.kind !== "FUSION" && !hasPrice(event)) throw new AppError("PRICE_NOT_SET");
    // Sign-ups stay open until the start; only leaving in the last 24 hours needs approval.
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.status !== "APPROVED") throw new AppError("NOT_APPROVED");
    const member = isMember(user, now);
    const early = earlyAccessEnds(event);
    if (!member && isMembersOnly(event)) throw new AppError("MEMBERS_ONLY_EVENT");
    if (!member && (await trialEventsUsed(tx, userId)) >= TRIAL_EVENTS) throw new AppError("TRIAL_OVER"); // her 4 free events are used: time to become a member
    // During the members' first 48 hours, a non-member goes on the waiting list; when the window
    // ends she gets a seat if there is one left (releaseEarlyWaitlists).
    const earlyWait = !member && early != null && now < early;

    const existing = await tx.reservation.findUnique({ where: { eventId_userId: { eventId, userId } } });
    if (existing && existing.status !== "CANCELLED") throw new AppError("ALREADY_RESERVED");

    const full = (await seatsTaken(tx, eventId, now)) >= event.maxSpots;
    let status: ReserveResult["status"] = "CONFIRMED";
    let holdUntil: Date | null = null;
    let creditUsed = 0;
    let amountDue: number | undefined;

    if (full || earlyWait || event.pickWaitlist) status = "WAITLIST";
    else if (event.kind === "FUSION") {
      const price = fusionPrice(event, member);
      creditUsed = Math.min(user.creditBalance, price);
      amountDue = price - creditUsed;
      if (amountDue > 0) {
        status = "PENDING_PAYMENT";
        holdUntil = new Date(now.getTime() + HOLD_MINUTES * 60_000);
      }
      if (creditUsed > 0) await tx.user.update({ where: { id: userId }, data: { creditBalance: { decrement: creditUsed } } });
    }

    const data = {
      status, isMember: member, holdUntil, creditUsed, offeredUntil: null, paidAmount: 0, attended: null,
      lateCancel: false, cancelledAt: null, stripeSessionId: null, stripePaymentIntentId: null, replacedAt: null,
    };
    const r = existing
      ? await tx.reservation.update({ where: { id: existing.id }, data })
      : await tx.reservation.create({ data: { ...data, eventId, userId } });

    if (status === "CONFIRMED") await handleReplacement(tx, event, now, out);
    await tellOrganiser(tx, event, user, status === "CONFIRMED" ? "Нова пријава" : status === "WAITLIST" ? "На листа на чекање" : "Пријава, чека плаќање", now, out);
    if (status === "WAITLIST") {
      // Say it plainly: she has NO seat yet. Girls read "signed up" as "I'm in".
      const place = await tx.reservation.count({ where: { eventId, status: "WAITLIST", createdAt: { lte: r.createdAt } } });
      const mk = user.locale !== "en";
      const link = appUrl(`/app/events/${eventId}`);
      const picked = event.pickWaitlist;
      const why = picked
        ? mk
          ? `На овој настан сите одат прво на листа на чекање, а ние избираме кои доаѓаат. Ако влезеш, ќе добиеш email „Влезе“.`
          : `For this event everyone goes on the waiting list first, and we choose who comes. If you get a seat, you'll get a "You're in" email.`
        : earlyWait
        ? mk
          ? `Првите 48 часа настанот е само за членки (до ${formatDateTime(early!, "mk")}). Тогаш, ако остане место, влегуваш по редот на пријавување и ќе добиеш email „Влезе“.`
          : `For the first 48 hours this event is for members only (until ${formatDateTime(early!, "en")}). Then, if a seat is left, you're in, in the order you joined, and you'll get a "You're in" email.`
        : mk
          ? `Сите места се пополнети. Ако некоја откаже, местото оди на следната од листата и ќе добиеш email.`
          : `All seats are taken. If someone cancels, the seat goes to the next girl on the list and you'll get an email.`;
      out.push({
        to: user.email,
        subject: picked
          ? mk ? `Листа на чекање: ${event.title} · уште немаш место` : `Waiting list: ${event.title} · no seat yet`
          : mk ? `Листа на чекање (#${place}): ${event.title} · уште немаш место` : `Waiting list (#${place}): ${event.title} · no seat yet`,
        text: mk
          ? `Здраво ${user.name}!\n\nНа листа на чекање си за „${event.title}“ (${formatDateTime(event.startsAt, "mk")}).${picked ? "" : ` Си #${place} на листата.`}\n\nВАЖНО: ова НЕ е потврдено место. Не доаѓај додека не добиеш email „Влезе“.\n\n${why}\n\n${link}\n\nСкопјанки`
          : `Hi ${user.name}!\n\nYou're on the waiting list for "${event.title}" (${formatDateTime(event.startsAt, "en")}).${picked ? "" : ` You're #${place} on the list.`}\n\nIMPORTANT: this is NOT a confirmed seat. Don't come unless you get a "You're in" email.\n\n${why}\n\n${link}\n\nSkopjanki`,
      });
    }
    return { reservationId: r.id, status, amountDue };
  });
  await flush(out);
  return res;
}

/**
 * A girl leaves in the last 24 hours (her request approved, or the organiser takes her off).
 * Kept for the callers; it always returns 0 now: nobody owes anything for leaving.
 */
/** Leaving never creates a debt: Skopjanki pays the partner for seats left empty. */
const NO_DEBTS = true;

export async function chargeLateLeave(tx: Tx, event: Event, r: { userId: string; isMember: boolean }, now: Date) {
  // Nobody owes anything for leaving any more: the club settles empty seats with the partner.
  if (NO_DEBTS) return 0;
  if (event.kind === "FUSION" || event.pricingMode === "ONLINE" || event.captainId === r.userId) return 0;
  if (!changesLocked(event, now)) return 0;
  const { prices } = await lockPrices(tx, event, now);
  const debt = r.isMember ? prices.member : prices.nonMember;
  if (debt > 0)
    await tx.debt.upsert({
      where: { userId_eventId: { userId: r.userId, eventId: event.id } },
      create: { userId: r.userId, eventId: event.id, amount: debt, reason: "LATE_CANCEL" },
      update: { amount: debt, reason: "LATE_CANCEL", waivedAt: null, paidAt: null },
    });
  return debt;
}

/** When a free seat is taken again after a late cancellation, the late canceller is let off. */
async function handleReplacement(tx: Tx, event: Event, now: Date, out: Outbox) {
  const late = await tx.reservation.findFirst({
    where: { eventId: event.id, status: "CANCELLED", lateCancel: true, replacedAt: null },
    orderBy: { cancelledAt: "asc" },
    include: { user: true },
  });
  if (!late) return;
  await tx.reservation.update({ where: { id: late.id }, data: { replacedAt: now } });
  if (event.kind === "FUSION") {
    const credit = late.paidAmount + late.creditUsed;
    if (credit > 0) {
      await tx.user.update({ where: { id: late.userId }, data: { creditBalance: { increment: credit } } });
      out.push({
        to: late.user.email,
        subject: `Your seat at ${event.title} was taken`,
        text: `Good news: someone took your seat at ${event.title}. ${credit} MKD is saved as credit for your next fusion event.`,
      });
    }
  } else {
    await tx.debt.updateMany({ where: { userId: late.userId, eventId: event.id, paidAt: null }, data: { waivedAt: now } });
    out.push({
      to: late.user.email,
      subject: `Your place at ${event.title} was taken`,
      text: `Someone took your place at ${event.title}, so you owe nothing for it.`,
    });
  }
}

/** Gives free seats to the first girls on the waiting list (12 hours to confirm). */
export async function offerNext(tx: Tx, event: Event, now: Date, out: Outbox) {
  if (event.status !== "APPROVED" || event.startsAt <= now) return;
  if (event.pickWaitlist) return; // the owner picks who comes: nobody moves up by herself
  // While the members' first 48 hours run, only members on the waiting list get a freed seat.
  const early = earlyAccessEnds(event);
  const membersOnlyNow = early != null && now < early;
  let free = event.maxSpots - (await seatsTaken(tx, event.id, now));
  while (free > 0) {
    const next = await tx.reservation.findFirst({
      where: { eventId: event.id, status: "WAITLIST", ...(membersOnlyNow ? { isMember: true } : {}) },
      orderBy: { createdAt: "asc" },
      include: { user: true },
    });
    if (!next) break;
    const until = new Date(Math.min(now.getTime() + OFFER_HOURS * HOUR, event.startsAt.getTime()));
    await tx.reservation.update({ where: { id: next.id }, data: { status: "OFFERED", offeredUntil: until } });
    out.push({
      to: next.user.email,
      subject: `A place opened up: ${event.title}`,
      text: `A place opened up at ${event.title} (${formatDateTime(event.startsAt, "en")}).\nConfirm within ${OFFER_HOURS} hours, otherwise it goes to the next girl:\n${appUrl(`/app/events/${event.id}`)}`,
    });
    free--;
  }
}

export type CancelResult = { late: boolean; debt: number; credit: number };

export async function cancelReservation(db: Db, userId: string, eventId: string, now = new Date()): Promise<CancelResult> {
  const out: Outbox = [];
  const res = await db.$transaction(async (tx) => {
    await lockEventRow(tx, eventId);
    const event = await tx.event.findUniqueOrThrow({ where: { id: eventId } });
    const r = await tx.reservation.findUnique({ where: { eventId_userId: { eventId, userId } } });
    if (!r || r.status === "CANCELLED") throw new AppError("NOT_RESERVED");
    if (event.captainId === userId && event.kind !== "FUSION") throw new AppError("CAPTAIN_CANNOT_CANCEL");
    if (event.startsAt <= now) throw new AppError("EVENT_STARTED");
    if (r.status === "CONFIRMED" && changesLocked(event, now)) throw new AppError("LEAVE_NEEDS_APPROVAL");

    let late = false;
    let debt = 0;
    let credit = 0;
    if (r.status === "CONFIRMED") {
      if (event.kind === "FUSION") {
        if (now.getTime() <= event.startsAt.getTime() - FUSION_REFUND_DAYS * DAY) credit = r.paidAmount + r.creditUsed;
        else late = true;
      } else if (now >= lockTime(event)) {
        late = true; // only noted: she owes nothing and the price is not fixed
      }
    } else if (r.status === "PENDING_PAYMENT") {
      credit = r.creditUsed;
    }
    await tx.reservation.update({
      where: { id: r.id },
      data: { status: "CANCELLED", cancelledAt: now, lateCancel: late, holdUntil: null, offeredUntil: null },
    });
    if (credit > 0) await tx.user.update({ where: { id: userId }, data: { creditBalance: { increment: credit } } });
    if (late && event.kind !== "FUSION") await reshareLocked(tx, eventId);
    if (r.status !== "WAITLIST") await offerNext(tx, event, now, out);
    const who = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    await tellOrganiser(tx, event, who, late ? `Откажа доцна${debt ? ` (должи ${debt} ден.)` : ""}` : r.status === "WAITLIST" ? "Се тргна од листата на чекање" : "Откажа", now, out);
    return { late, debt, credit };
  });
  await flush(out);
  return res;
}

export async function acceptOffer(db: Db, userId: string, eventId: string, now = new Date()): Promise<ReserveResult> {
  const out: Outbox = [];
  const res = await db.$transaction(async (tx) => {
    await lockEventRow(tx, eventId);
    const event = await tx.event.findUniqueOrThrow({ where: { id: eventId } });
    const r = await tx.reservation.findUnique({ where: { eventId_userId: { eventId, userId } }, include: { user: true } });
    if (!r || r.status !== "OFFERED" || !r.offeredUntil || r.offeredUntil <= now) throw new AppError("OFFER_EXPIRED");
    const member = isMember(r.user, now);
    if (event.kind === "FUSION") {
      const price = fusionPrice(event, member);
      const creditUsed = Math.min(r.user.creditBalance, price);
      const amountDue = price - creditUsed;
      if (creditUsed > 0) await tx.user.update({ where: { id: userId }, data: { creditBalance: { decrement: creditUsed } } });
      if (amountDue > 0) {
        await tx.reservation.update({
          where: { id: r.id },
          data: { status: "PENDING_PAYMENT", isMember: member, creditUsed, holdUntil: new Date(now.getTime() + HOLD_MINUTES * 60_000), offeredUntil: null },
        });
        return { reservationId: r.id, status: "PENDING_PAYMENT" as const, amountDue };
      }
      await tx.reservation.update({ where: { id: r.id }, data: { status: "CONFIRMED", isMember: member, creditUsed, offeredUntil: null } });
    } else {
      await tx.reservation.update({ where: { id: r.id }, data: { status: "CONFIRMED", isMember: member, offeredUntil: null } });
    }
    await handleReplacement(tx, event, now, out);
    await tellOrganiser(tx, event, r.user, "Го прифати местото од листата на чекање", now, out);
    return { reservationId: r.id, status: "CONFIRMED" as const };
  });
  await flush(out);
  return res;
}

/** Stripe webhook: the fusion seat is confirmed only once the payment succeeded. */
export async function confirmPayment(db: Db, stripeSessionId: string, paymentIntentId: string | null, amountPaid: number, now = new Date()) {
  const out: Outbox = [];
  const res = await db.$transaction(async (tx) => {
    const r0 = await tx.reservation.findUnique({ where: { stripeSessionId } });
    if (!r0) return "UNKNOWN" as const;
    await lockEventRow(tx, r0.eventId);
    const r = await tx.reservation.findUniqueOrThrow({ where: { id: r0.id }, include: { user: true, event: true } });
    if (r.status === "CONFIRMED") return "ALREADY" as const;
    const others = await tx.reservation.count({
      where: { eventId: r.eventId, id: { not: r.id }, OR: [{ status: "CONFIRMED" }, { status: "OFFERED", offeredUntil: { gt: now } }, { status: "PENDING_PAYMENT", holdUntil: { gt: now } }] },
    });
    if (r.status === "PENDING_PAYMENT" && others < r.event.maxSpots) {
      await tx.reservation.update({
        where: { id: r.id },
        data: { status: "CONFIRMED", paidAmount: amountPaid, stripePaymentIntentId: paymentIntentId, holdUntil: null },
      });
      await handleReplacement(tx, r.event, now, out);
      await tellOrganiser(tx, r.event, r.user, `Плати ${amountPaid} ден. онлајн`, now, out);
      out.push({
        to: r.user.email,
        subject: `You're in: ${r.event.title}`,
        text: `Payment received. See you at ${r.event.title} on ${formatDateTime(r.event.startsAt, "en")}!\n${appUrl(`/app/events/${r.eventId}`)}`,
      });
      return "CONFIRMED" as const;
    }
    // Seat no longer held: keep the money as credit so nothing is lost.
    await tx.user.update({ where: { id: r.userId }, data: { creditBalance: { increment: amountPaid } } });
    await tx.reservation.update({ where: { id: r.id }, data: { stripePaymentIntentId: paymentIntentId } });
    out.push({
      to: r.user.email,
      subject: `Payment saved as credit: ${r.event.title}`,
      text: `Your payment came in after your seat hold ended and the event was full. ${amountPaid} MKD is saved as credit for your next fusion event.`,
    });
    return "CREDITED" as const;
  });
  await flush(out);
  return res;
}

/** Ends expired waiting-list offers and unpaid holds, and passes the seats on. */
export async function expireStale(db: Db, now = new Date()) {
  const stale = await db.reservation.findMany({
    where: {
      OR: [
        { status: "OFFERED", offeredUntil: { lte: now } },
        { status: "PENDING_PAYMENT", holdUntil: { lte: now } },
      ],
    },
    select: { eventId: true },
    distinct: ["eventId"],
  });
  for (const { eventId } of stale) {
    const out: Outbox = [];
    await db.$transaction(async (tx) => {
      await lockEventRow(tx, eventId);
      const event = await tx.event.findUniqueOrThrow({ where: { id: eventId } });
      const rs = await tx.reservation.findMany({
        where: { eventId, OR: [{ status: "OFFERED", offeredUntil: { lte: now } }, { status: "PENDING_PAYMENT", holdUntil: { lte: now } }] },
      });
      for (const r of rs) {
        await tx.reservation.update({ where: { id: r.id }, data: { status: "CANCELLED", cancelledAt: now, holdUntil: null, offeredUntil: null } });
        if (r.status === "PENDING_PAYMENT" && r.creditUsed > 0) {
          await tx.user.update({ where: { id: r.userId }, data: { creditBalance: { increment: r.creditUsed } } });
        }
      }
      await offerNext(tx, event, now, out);
    });
    await flush(out);
  }
}

/**
 * When the members' first 48 hours end, the girls waiting (non-members who joined during the window)
 * get a seat in the order they joined, while seats last. Weekly terms: straight in. Fusion: an offer to pay.
 * The rest stay on the waiting list and hear so. Runs once per event.
 */
export async function releaseEarlyWaitlists(db: Db, now = new Date()) {
  const events = await db.event.findMany({
    where: { status: "APPROVED", startsAt: { gt: now }, earlyReleasedAt: null, publishedAt: { not: null }, reservations: { some: { status: "WAITLIST" } } },
  });
  for (const e of events) {
    const early = earlyAccessEnds(e);
    if (!early || now < early) continue;
    const out: Outbox = [];
    await db.$transaction(async (tx) => {
      await lockEventRow(tx, e.id);
      const ev = await tx.event.findUniqueOrThrow({ where: { id: e.id } });
      if (ev.earlyReleasedAt) return;
      if (ev.pickWaitlist) return; // the owner picks who comes
      await tx.event.update({ where: { id: ev.id }, data: { earlyReleasedAt: now } });
      if (ev.kind === "FUSION") {
        await offerNext(tx, ev, now, out);
        return;
      }
      let free = ev.maxSpots - (await seatsTaken(tx, ev.id, now));
      const waiting = await tx.reservation.findMany({ where: { eventId: ev.id, status: "WAITLIST" }, orderBy: { createdAt: "asc" }, include: { user: true } });
      const link = appUrl(`/app/events/${ev.id}`);
      for (const r of waiting) {
        const mk = r.user.locale !== "en";
        if (free > 0) {
          await tx.reservation.update({ where: { id: r.id }, data: { status: "CONFIRMED", isMember: isMember(r.user, now) } });
          free--;
          await tellOrganiser(tx, ev, r.user, "Влезе од листата на чекање (по 48 ч за членки)", now, out);
          out.push({
            to: r.user.email,
            subject: mk ? `Влезе: ${ev.title}` : `You're in: ${ev.title}`,
            text: mk
              ? `Здраво ${r.user.name}! Имаше место, па сега си пријавена на „${ev.title}“, ${formatDateTime(ev.startsAt, "mk")}.\nАко не можеш да дојдеш, откажи навреме на страницата на настанот:\n${link}\n\nСкопјанки`
              : `Hi ${r.user.name}! There was a seat, so you're now signed up for "${ev.title}", ${formatDateTime(ev.startsAt, "en")}.\nIf you can't come, cancel in time on the event page:\n${link}\n\nSkopjanki`,
          });
        } else {
          out.push({
            to: r.user.email,
            subject: mk ? `Листа на чекање: ${ev.title}` : `Waiting list: ${ev.title}`,
            text: mk
              ? `Здраво ${r.user.name}! Членките ги пополнија местата на „${ev.title}“. Остануваш на листата на чекање: ако се ослободи место, ќе ти јавиме.\n${link}\n\nСкопјанки`
              : `Hi ${r.user.name}! Members filled the seats for "${ev.title}". You stay on the waiting list: if a seat opens up, we'll let you know.\n${link}\n\nSkopjanki`,
          });
        }
      }
    });
    await flush(out);
  }
}

/** In the last 24 hours a girl asks to leave; the organiser and the captain get an email. */
export async function requestLeave(db: Db, userId: string, eventId: string, reason: string, now = new Date()) {
  const r = await db.reservation.findUnique({ where: { eventId_userId: { eventId, userId } }, include: { user: true, event: { include: { captain: true } } } });
  if (!r || r.status !== "CONFIRMED") throw new AppError("NOT_RESERVED");
  if (r.event.startsAt <= now) throw new AppError("EVENT_STARTED");
  await db.reservation.update({ where: { id: r.id }, data: { leaveRequestedAt: now, leaveReason: reason.trim().slice(0, 300) || null } });
  const to = await ownerEmailsFromDb(db);
  if (r.event.captain && !to.includes(r.event.captain.email)) to.push(r.event.captain.email);
  await flush([{
    to,
    subject: `Барање за откажување: ${r.user.name} · ${r.event.title}`,
    text: `${r.user.name} бара да се откаже од „${r.event.title}“, ${formatDateTime(r.event.startsAt, "mk")}.${reason.trim() ? `\nПричина: ${reason.trim()}` : ""}\nОдобри или одбиј на страницата на настанот:\n${appUrl(`/app/events/${eventId}#desk`)}`,
  }]);
}

/**
 * The organiser or the captain decides. Approved: she is off the list, her part is a debt to the club
 * (paid next time) and the court is shared among the girls left; the seat goes to the waiting list.
 */
export async function decideLeave(db: Db, actorId: string, reservationId: string, approve: boolean, now = new Date()) {
  const out: Outbox = [];
  let approvedDebt = 0;
  await db.$transaction(async (tx) => {
    const r = await tx.reservation.findUniqueOrThrow({ where: { id: reservationId }, include: { user: true } });
    await lockEventRow(tx, r.eventId);
    const [event, actor] = await Promise.all([tx.event.findUniqueOrThrow({ where: { id: r.eventId } }), tx.user.findUniqueOrThrow({ where: { id: actorId } })]);
    if (!actor.isOwner && event.captainId !== actorId) throw new AppError("FORBIDDEN");
    if (!r.leaveRequestedAt || r.status !== "CONFIRMED") throw new AppError("NOT_FOUND");
    const mk = r.user.locale !== "en";
    if (approve) {
      const owes = await chargeLateLeave(tx, event, r, now);
      await tx.reservation.update({ where: { id: r.id }, data: { status: "CANCELLED", cancelledAt: now, lateCancel: owes > 0, leaveRequestedAt: null } });
      await reshareLocked(tx, event.id); // the girls left share the whole court
      await offerNext(tx, event, now, out);
      approvedDebt = owes;
    } else {
      await tx.reservation.update({ where: { id: r.id }, data: { leaveRequestedAt: null } });
    }
    // Declined: tell her plainly that her part stays hers if she does not come (cash terms only).
    let share: number | null = null;
    if (!approve && event.kind !== "FUSION" && event.pricingMode !== "ONLINE") {
      const rs = await tx.reservation.findMany({ where: { eventId: event.id, status: "CONFIRMED" } });
      const c = payingCounts(event, rs);
      const p =
        event.lockedPriceMember != null && event.lockedPriceNonMember != null
          ? { member: event.lockedPriceMember, nonMember: event.lockedPriceNonMember }
          : pricesFor(event, c.nonMembers, c.members);
      share = p ? (r.isMember ? p.member : p.nonMember) : null;
    }
    const oweMk = `\n\nМестото е резервирано за тебе, те чекаме. Скопјанки го плаќа целиот термин кај партнерот, затоа ни значи кога доаѓате.`;
    const oweEn = `\n\nYour place is kept for you, we're expecting you. Skopjanki pays the partner for the whole court, so it means a lot when you come.`;
    out.push({
      to: r.user.email,
      subject: mk ? `${approve ? "Откажувањето е одобрено" : "Откажувањето не е одобрено"}: ${event.title}` : `${approve ? "You're off the list" : "Leave not approved"}: ${event.title}`,
      text: mk
        ? approve
          ? `Здраво ${r.user.name}, те тргнавме од „${event.title}“.${approvedDebt ? ` Бидејќи е во последните 24 часа, твојот дел (${approvedDebt} ден.) го плаќаш следниот пат. Ако некоја го земе твоето место, не должиш ништо.` : " Не должиш ништо."} Се гледаме следниот пат!`
          : `Здраво ${r.user.name}, барањето да се откажеш од „${event.title}“ не е одобрено, па и понатаму си на листата.${oweMk}\n\nАко имаш прашање, пиши ни.\n${appUrl(`/app/events/${event.id}`)}`
        : approve
          ? `Hi ${r.user.name}, you're off the list for "${event.title}".${approvedDebt ? ` As it's the last 24 hours, your part (${approvedDebt} MKD) is yours to pay next time. If someone takes your place, you owe nothing.` : " You owe nothing."} See you next time!`
          : `Hi ${r.user.name}, your request to leave "${event.title}" was not approved, so you're still on the list.${oweEn}\n\nWrite to us with any question.\n${appUrl(`/app/events/${event.id}`)}`,
    });
  });
  await flush(out);
}

/** An email to the organiser when a girl signs up (not for her own sign-ups; cancellations send none). */
async function tellOrganiser(tx: Tx, event: Event, user: { name: string; email: string; isOwner: boolean; memberUntil: Date | null }, what: string, now: Date, out: Outbox) {
  if (user.isOwner) return;
  const [going, waiting] = await Promise.all([
    tx.reservation.count({ where: { eventId: event.id, status: "CONFIRMED" } }),
    tx.reservation.count({ where: { eventId: event.id, status: "WAITLIST" } }),
  ]);
  out.push({
    to: await ownerEmailsFromDb(tx),
    subject: `${what}: ${user.name} · ${event.title}`,
    text: `${what}: ${user.name}${isMember(user, now) ? " (членка ♛)" : ""}, ${user.email}\n${event.title}, ${formatDateTime(event.startsAt, "mk")}\n\nДоаѓаат: ${going} / ${event.maxSpots}${waiting ? ` · на листа на чекање: ${waiting}` : ""}\n${appUrl(`/admin/events/${event.id}`)}`,
  });
  // The captain hears it too (not about herself), with a link to the event page she can open.
  if (event.captainId) {
    const captain = await tx.user.findUnique({ where: { id: event.captainId }, select: { email: true, isOwner: true } });
    if (captain && !captain.isOwner && captain.email !== user.email)
      out.push({
        to: captain.email,
        subject: `${what}: ${user.name} · ${event.title}`,
        text: `Здраво капитенке!\n\n${what}: ${user.name}${isMember(user, now) ? " (членка ♛)" : ""}\n${event.title}, ${formatDateTime(event.startsAt, "mk")}\n\nДоаѓаат: ${going} / ${event.maxSpots}${waiting ? ` · на листа на чекање: ${waiting}` : ""}\n${appUrl(`/app/events/${event.id}`)}\n\nСкопјанки`,
      });
  }
}

/** The secret link in the reminder: one per seat, made when the reminder goes out. */
export async function rsvpLink(db: Db | Tx, reservationId: string) {
  const { randomBytes } = await import("node:crypto");
  const r = await db.reservation.findUniqueOrThrow({ where: { id: reservationId }, select: { rsvpToken: true } });
  const token = r.rsvpToken ?? randomBytes(18).toString("base64url");
  if (!r.rsvpToken) await db.reservation.update({ where: { id: reservationId }, data: { rsvpToken: token } });
  return appUrl(`/potvrdi/${token}`);
}

/**
 * Her answer from the reminder link. "Coming" is noted for the organiser and the captain;
 * "can't come" frees her seat (no approval, nothing owed) and the next girl on the list gets it.
 */
export async function answerRsvp(db: Db, token: string, coming: boolean, now = new Date()) {
  const r = await db.reservation.findUnique({ where: { rsvpToken: token }, include: { event: true } });
  if (!r) throw new AppError("NOT_RESERVED");
  if (r.status !== "CONFIRMED") return { coming: false, already: true };
  if (r.event.startsAt <= now) throw new AppError("EVENT_STARTED");
  if (coming) {
    await db.reservation.update({ where: { id: r.id }, data: { confirmedAt: now } });
    return { coming: true, already: false };
  }
  await cancelReservation(db, r.userId, r.eventId, now);
  return { coming: false, already: false };
}
