import type { Event, Partner, Prisma, Reservation, User } from "@prisma/client";
import { prisma } from "./db";
import { hasCaptainSeat, priceRange, pricesFor, type PriceRange } from "./pricing";
import { earlyAccessEnds, lockedLower, payingCounts } from "./services/common";

export type EventCard = Event & {
  partner: Partner | null;
  business: { id: string; name: string; category: string } | null;
  captain: User | null;
  confirmed: number;
  waiting: number;
  range: PriceRange | null;
  mine: Reservation | null;
  earlyUntil: Date | null;
  hasPoster: boolean;
  posterVersion: number | null;
  /** Picture for cards: poster, picture link, first photo, or null (cards then draw a coloured cover). */
  cover: string | null;
};

/** The cover picture of an event, in the same order the event page uses. */
/** Link to an event's poster; the version makes a replaced picture show at once instead of a cached one. */
export function posterUrl(id: string, updatedAt?: Date | number | null) {
  const v = updatedAt == null ? "" : `?v=${typeof updatedAt === "number" ? updatedAt : updatedAt.getTime()}`;
  return `/posters/${id}${v}`;
}

export function coverOf(e: { id: string; imageUrl: string | null; hasPoster: boolean; posterVersion?: number | null; firstPhotoId?: string | null }) {
  if (e.hasPoster) return posterUrl(e.id, e.posterVersion);
  if (e.imageUrl) return e.imageUrl;
  if (e.firstPhotoId) return `/photos/${e.firstPhotoId}`;
  return null;
}

/** Less than 24 hours to the start. */
function lastDay(startsAt: Date, now = new Date()) {
  return now.getTime() >= startsAt.getTime() - 24 * 3600_000 && now < startsAt;
}

export async function loadEventCards(where: Prisma.EventWhereInput, userId: string | null, order: "asc" | "desc" = "asc") {
  const events = await prisma.event.findMany({
    where,
    orderBy: { startsAt: order },
    include: {
      partner: true,
      business: { select: { id: true, name: true, category: true } },
      captain: true,
      reservations: true,
      guests: { select: { isMember: true, attended: true } },
      poster: { select: { eventId: true, updatedAt: true } },
      photos: { select: { id: true }, orderBy: { createdAt: "asc" }, take: 1 },
    },
    take: 60,
  });
  return events.map((e): EventCard => {
    const c = payingCounts(e, e.reservations, false, e.guests);
    const range =
      e.lockedPriceMember != null && e.lockedPriceNonMember != null
        ? (() => {
            // Frozen 48h before, but lower if more girls joined since.
            const p = lockedLower(
              { member: e.lockedPriceMember, nonMember: e.lockedPriceNonMember },
              e.pricingMode === "SPLIT" && c.members + c.nonMembers > 0 ? pricesFor(e, c.nonMembers, c.members) : null,
            );
            return { nonMember: [p.nonMember, p.nonMember] as [number, number], member: [p.member, p.member] as [number, number], fixed: true };
          })()
        : lastDay(e.startsAt) && e.pricingMode === "SPLIT" && c.members + c.nonMembers > 0
          ? (() => {
              // The last 24 hours show one price, for the girls signed up now. Only the display: it still
              // follows the sign-ups (down if a girl joins, up if one leaves).
              const p = pricesFor(e, c.nonMembers, c.members)!;
              return { nonMember: [p.nonMember, p.nonMember] as [number, number], member: [p.member, p.member] as [number, number], fixed: true, canDrop: c.members + c.nonMembers + (hasCaptainSeat(e) && e.captainId ? 1 : 0) < e.maxSpots };
            })()
          : priceRange(e, c.nonMembers, c.members);
    const { reservations, poster, photos, guests, ...rest } = e;
    return {
      ...rest,
      // Girls added by hand count too: 10 / 10 means 10 girls, whoever put them on the list.
      confirmed: reservations.filter((r) => r.status === "CONFIRMED").length + guests.length,
      waiting: reservations.filter((r) => r.status === "WAITLIST").length,
      range,
      mine: userId ? reservations.find((r) => r.userId === userId && r.status !== "CANCELLED") ?? null : null,
      earlyUntil: earlyAccessEnds(e),
      hasPoster: poster != null,
      posterVersion: poster?.updatedAt.getTime() ?? null,
      cover: coverOf({ id: e.id, imageUrl: e.imageUrl, hasPoster: poster != null, posterVersion: poster?.updatedAt.getTime(), firstPhotoId: photos[0]?.id }),
    };
  });
}

export function fmtRange(r: [number, number]) {
  return r[0] === r[1] ? `${r[0]}` : `${r[0]}–${r[1]}`;
}

/** Everyone pays the same (a shared court split equally): show one price, not member / non-member. */
export function samePrice(r: { nonMember: [number, number]; member: [number, number] }) {
  return r.member[0] === r.nonMember[0] && r.member[1] === r.nonMember[1];
}

/** An event is free when nobody pays anything for it. */
export function isFree(r: { nonMember: [number, number]; member: [number, number] } | null) {
  return Boolean(r && r.nonMember[1] === 0 && r.member[1] === 0);
}

/** "500 MKD", "400–500 MKD", or the word for free when it costs nothing. */
export function fmtPrice(r: [number, number], free: string) {
  return r[1] === 0 ? free : `${fmtRange(r)} MKD`;
}

/** An agenda line for display; also mends lines saved before time ranges were read ("13:30" + "14:00 Yoga"). */
export function agendaRow([time, label]: [string, string]): [string, string] {
  const m = time && !time.includes("–") ? /^(\d{1,2}:\d{2})\s+(.*)$/.exec(label) : null;
  return m ? [`${time}–${m[1]}`, m[2]] : [time, label];
}
