import { hasCaptainSeat, hasPrice, pricesFor, type Prices } from "../pricing";
import { appUrl } from "../email";
import { isMember } from "../membership";
import { DAY, HOUR, formatDateTime } from "../time";
import { flush, lockPrices, lockTime, ownerEmailsFromDb, payingCounts, upgradeNewMembers, type Db, type Outbox } from "./common";
import { partnerListMail } from "./notifications";
import { expireStale, releaseEarlyWaitlists } from "./reservations";
import { notifyStampWinners } from "./club";
import { autoSendMidweek, autoSendWeekly } from "./weekly";

/** Runs every ~15 minutes (Vercel Cron → /api/cron). Safe to run any number of times. */
export async function runLifecycle(db: Db, now = new Date()) {
  await expireStale(db, now);
  await upgradeNewMembers(db, now);
  await releaseEarlyWaitlists(db, now);
  await notifyStampWinners(db, now);

  // The weekly letter goes by itself on Monday at 10:00 to everyone; on Wednesday at 10:00 members get a reminder of the plans.
  await autoSendWeekly(db, now);
  await autoSendMidweek(db, now);

  // 1. Lock cash prices 48h before weekly-type terms; tell girls, partner, and the organiser if the minimum is not reached.
  const toLock = await db.event.findMany({
    where: { status: "APPROVED", kind: { not: "FUSION" }, lockedAt: null, startsAt: { gt: now } },
  });
  for (const e of toLock) {
    if (now < lockTime(e)) continue;
    if (!hasPrice(e)) continue; // no price yet: nothing to lock or announce
    const out: Outbox = [];
    await db.$transaction(async (tx) => {
      const { prices } = await lockPrices(tx, e, now);
      const rs = await tx.reservation.findMany({ where: { eventId: e.id, status: "CONFIRMED" }, include: { user: true } });
      for (const r of rs) {
        const captain = r.userId === e.captainId;
        const debts = await tx.debt.findMany({ where: { userId: r.userId, paidAt: null, waivedAt: null } });
        const owed = debts.reduce((s, d) => s + d.amount, 0);
        const price = captain ? 0 : r.isMember ? prices.member : prices.nonMember;
        out.push({
          to: r.user.email,
          subject: `${e.title}: bring ${price + owed} MKD in cash`,
          text: `${e.title}, ${formatDateTime(e.startsAt, "en")}.\nYour price is now fixed: ${captain ? "you're the captain, you play free" : `${price} MKD`}.${owed ? `\nPlus ${owed} MKD from a missed term, so ${price + owed} MKD in total.` : ""}\nIf you cancel now or don't come, you still owe your part.\n${appUrl(`/app/events/${e.id}`)}`,
        });
      }
      await partnerListMail(tx, e.id, out, "locked");
      if (rs.length < e.minSpots && !e.minimumAlertSentAt) {
        await tx.event.update({ where: { id: e.id }, data: { minimumAlertSentAt: now } });
        out.push({
          to: await ownerEmailsFromDb(tx),
          subject: `Minimum not reached: ${e.title}`,
          text: `${e.title} (${formatDateTime(e.startsAt, "en")}) has ${rs.length} girls, minimum is ${e.minSpots}.\nCancel it or keep it: ${appUrl(`/admin/events/${e.id}`)}`,
        });
      }
    });
    await flush(out);
  }

  // 2. Captain must still be a paying member.
  const withCaptains = await db.event.findMany({
    where: { status: "APPROVED", captainId: { not: null }, captainAlertSentAt: null, startsAt: { gt: now, lt: new Date(now.getTime() + 7 * DAY) } },
    include: { captain: true },
  });
  for (const e of withCaptains) {
    if (e.captain && !isMember(e.captain, e.startsAt)) {
      await db.event.update({ where: { id: e.id }, data: { captainAlertSentAt: now } });
      await flush([{
        to: await ownerEmailsFromDb(db),
        subject: `Captain's membership ends before ${e.title}`,
        text: `${e.captain.name}'s membership ends before ${e.title} (${formatDateTime(e.startsAt, "en")}). Choose another captain: ${appUrl(`/admin/events/${e.id}`)}`,
      }]);
    }
  }

  // 3. Reminder 12 hours before, to every girl who is in: when, where, how many, and her own price.
  const soon = await db.event.findMany({
    where: { status: "APPROVED", reminderSentAt: null, startsAt: { gt: now, lte: new Date(now.getTime() + 12 * HOUR) } },
    include: {
      reservations: { where: { status: { in: ["CONFIRMED", "WAITLIST"] } }, include: { user: true } },
      captain: true,
      partner: { select: { name: true, address: true, mapsUrl: true } },
      business: { select: { name: true } },
      _count: { select: { guests: true } },
    },
  });
  for (const e of soon) {
    await db.event.update({ where: { id: e.id }, data: { reminderSentAt: now } });
    const waiting = e.reservations.filter((r) => r.status === "WAITLIST");
    e.reservations = e.reservations.filter((r) => r.status === "CONFIRMED");
    const out: Outbox = [];
    const people = e.reservations.length + e._count.guests;
    const c = payingCounts(e, e.reservations);
    const prices: Prices | null =
      e.lockedAt && e.lockedPriceMember != null && e.lockedPriceNonMember != null
        ? { member: e.lockedPriceMember, nonMember: e.lockedPriceNonMember }
        : pricesFor(e, c.nonMembers, c.members);
    const where = [e.place, e.partner?.name ?? e.business?.name, e.partner?.address].filter(Boolean).join(", ");
    const girls = new Map(e.reservations.map((r) => [r.userId, { email: r.user.email, isMember: r.isMember }]));
    if (e.captain && !girls.has(e.captain.id)) girls.set(e.captain.id, { email: e.captain.email, isMember: true });
    for (const [id, g] of girls) {
      const price =
        e.kind === "FUSION" || e.pricingMode === "ONLINE"
          ? "платено онлајн"
          : id === e.captainId && hasCaptainSeat(e)
            ? "0 ден. (капитенка си, учествуваш бесплатно)"
            : prices
              ? `${g.isMember ? prices.member : prices.nonMember} ден.${g.isMember ? " (членска цена)" : ""}, во готово кај партнерот`
              : "";
      out.push({
        to: g.email,
        subject: `Потсетник: ${e.title} · ${formatDateTime(e.startsAt, "mk")}`,
        text: [
          `Здраво!`,
          ``,
          `Те потсетуваме за „${e.title}“.`,
          ``,
          `Кога: ${formatDateTime(e.startsAt, "mk")}`,
          where ? `Каде: ${where}` : "",
          e.partner?.mapsUrl ? `Мапа: ${e.partner.mapsUrl}` : "",
          `Пријавени: ${people} ${people === 1 ? "девојка" : "девојки"}`,
          price ? `Твојата цена: ${price}` : "",
          ``,
          `Ако нешто се смени, пиши во чатот на настанот:`,
          appUrl(`/app/events/${e.id}#notes`),
          ``,
          `Skopjanki`,
        ].filter((l, i, a) => l !== "" || (a[i - 1] ?? "") !== "").join("\n"),
      });
    }
    // Girls still on the waiting list hear it straight: no seat opened, so don't come.
    for (const w of waiting) {
      const mk = w.user.locale !== "en";
      out.push({
        to: w.user.email,
        subject: mk ? `Не се ослободи место: ${e.title}` : `No seat opened: ${e.title}`,
        text: mk
          ? `Здраво ${w.user.name}!\n\nЗа жал, на „${e.title}“ (${formatDateTime(e.startsAt, "mk")}) не се ослободи место, па остануваш на листата на чекање и овој пат немаш место. Ако некоја откаже во последен момент, ќе ти пишеме.\n\nСе гледаме следниот пат!\nСкопјанки`
          : `Hi ${w.user.name}!\n\nSorry, no seat opened for "${e.title}" (${formatDateTime(e.startsAt, "en")}), so you stay on the waiting list and don't have a seat this time. If someone cancels at the last minute, we'll email you.\n\nSee you next time!\nSkopjanki`,
      });
    }
    await flush(out);
  }
}
