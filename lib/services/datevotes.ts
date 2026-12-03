import { appUrl, sendMail } from "../email";
import { isMember } from "../membership";
import { formatDateTime, isDateTba, weekKey } from "../time";
import { AppError, tellOwner, type Db } from "./common";

/**
 * "Date soon" events can carry a few proposed dates. Members say which suit them (several allowed),
 * the organiser sees the counts and picks one.
 */

const same = (a: Date, b: Date) => a.getTime() === b.getTime();

export async function voteDates(db: Db, userId: string, eventId: string, picked: Date[], now = new Date()) {
  const [user, e] = await Promise.all([
    db.user.findUniqueOrThrow({ where: { id: userId } }),
    db.event.findUniqueOrThrow({ where: { id: eventId } }),
  ]);
  if (!isMember(user, now)) throw new AppError("MEMBERS_ONLY");
  if (e.status !== "APPROVED" || !isDateTba(e.startsAt) || e.dateOptions.length === 0) throw new AppError("EVENT_NOT_OPEN");
  const options = e.dateOptions.filter((o) => picked.some((p) => same(p, o)));
  await db.$transaction([
    db.dateVote.deleteMany({ where: { eventId, userId } }),
    db.dateVote.createMany({ data: options.map((option) => ({ eventId, userId, option })) }),
  ]);
  await tellOwner(
    db,
    user,
    `${user.name} voted: ${e.title}`,
    `${user.name} can come on: ${options.length ? options.map((o) => formatDateTime(o, "mk")).join(", ") : "none of the dates"}.\n${appUrl(`/app/events/${eventId}#dates`)}`,
  );
  return options;
}

/** Each proposed date with the members who can come, most votes first is up to the page. */
export async function dateTally(db: Db, eventId: string) {
  const e = await db.event.findUniqueOrThrow({ where: { id: eventId }, select: { dateOptions: true } });
  const votes = await db.dateVote.findMany({ where: { eventId }, include: { user: { select: { id: true, name: true } } }, orderBy: { createdAt: "asc" } });
  return e.dateOptions.map((option) => {
    const who = votes.filter((v) => same(v.option, option)).map((v) => v.user);
    return { option, count: who.length, who };
  });
}

/** The organiser picks the date: the event moves to it and everyone who signed up or voted hears about it. */
export async function pickDate(db: Db, actorId: string, eventId: string, option: Date) {
  const [actor, e] = await Promise.all([
    db.user.findUniqueOrThrow({ where: { id: actorId } }),
    db.event.findUniqueOrThrow({ where: { id: eventId } }),
  ]);
  if (!actor.isOwner) throw new AppError("FORBIDDEN");
  if (!e.dateOptions.some((o) => same(o, option))) throw new AppError("BAD_INPUT");
  await db.event.update({ where: { id: eventId }, data: { startsAt: option, weekKey: weekKey(option) } });
  const [going, voters] = await Promise.all([
    db.reservation.findMany({ where: { eventId, status: { in: ["CONFIRMED", "WAITLIST", "OFFERED", "PENDING_PAYMENT"] } }, include: { user: { select: { email: true } } } }),
    db.dateVote.findMany({ where: { eventId }, include: { user: { select: { email: true } } } }),
  ]);
  const to = [...new Set([...going.map((r) => r.user.email), ...voters.map((v) => v.user.email)])];
  if (to.length)
    await sendMail({
      to,
      subject: `Датумот е избран: ${e.title}`,
      text: `${e.title} ќе биде на ${formatDateTime(option, "mk")}.\nПријави се или види ги деталите:\n${appUrl(`/app/events/${eventId}`)}`,
    });
}
