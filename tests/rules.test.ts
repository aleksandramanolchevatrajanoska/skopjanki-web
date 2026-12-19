import { beforeEach, describe, expect, it } from "vitest";
import { db, girl, hours, reset, T0, weekly } from "./helpers";
import { reserve, cancelReservation, acceptOffer, confirmPayment, expireStale, releaseEarlyWaitlists } from "@/lib/services/reservations";
import { proposePlan, decidePlan, cancelEvent, createEvent } from "@/lib/services/events";
import { applyCaptain, decideCaptain } from "@/lib/services/captains";
import { saveAttendance, openDebts } from "@/lib/services/attendance";
import { requestJoin, decideUser } from "@/lib/services/users";
import { runLifecycle } from "@/lib/services/lifecycle";
import { DAY } from "@/lib/time";

const code = (p: Promise<unknown>) => p.then(() => "OK", (e) => e.code ?? String(e));

beforeEach(reset);

describe("access", () => {
  it("join requests wait for the organiser; only approved girls can reserve", async () => {
    const owner = await girl({ owner: true });
    const e = await weekly(owner.id);
    await requestJoin(db, { name: "Ana Test", email: "Ana@Mail.mk", levels: { padel: "Beginner" } });
    const ana = await db.user.findUniqueOrThrow({ where: { email: "ana@mail.mk" } });
    expect(ana.status).toBe("PENDING");
    expect(await code(reserve(db, ana.id, e.id, T0))).toBe("NOT_APPROVED");
    await decideUser(db, ana.id, true, T0);
    expect(await code(reserve(db, ana.id, e.id, T0))).toBe("OK");
    const mails = await db.emailLog.findMany();
    expect(mails.some((m) => m.subject.startsWith("New join request"))).toBe(true);
    expect(mails.some((m) => m.subject.startsWith("Welcome"))).toBe(true);
  });
});

describe("members first, then everyone", () => {
  it("non-members wait during the first 48h, then get a seat if there is one", async () => {
    const owner = await girl({ owner: true });
    const e = await weekly(owner.id, { minSpots: 1, maxSpots: 2 }, T0);
    const member = await girl({ member: true });
    const [a, b] = [await girl(), await girl()];
    expect((await reserve(db, member.id, e.id, hours(1))).status).toBe("CONFIRMED");
    expect((await reserve(db, a.id, e.id, hours(10))).status).toBe("WAITLIST");
    expect((await reserve(db, b.id, e.id, hours(20))).status).toBe("WAITLIST");
    // She is told plainly that she has no seat yet, and her place in line.
    const told = (await db.emailLog.findMany()).map((m) => m.subject);
    expect(told.some((s) => /\(#1\).*no seat yet|\(#1\).*уште немаш место/.test(s))).toBe(true);
    expect(told.some((s) => /\(#2\)/.test(s))).toBe(true);
    await releaseEarlyWaitlists(db, hours(47));
    expect((await db.reservation.findFirstOrThrow({ where: { userId: a.id } })).status).toBe("WAITLIST"); // not yet
    await releaseEarlyWaitlists(db, hours(48));
    const st = async (id: string) => (await db.reservation.findFirstOrThrow({ where: { userId: id, eventId: e.id } })).status;
    expect(await st(a.id)).toBe("CONFIRMED"); // first in line gets the last seat
    expect(await st(b.id)).toBe("WAITLIST"); // full: stays waiting
    // 12 hours before, whoever is still waiting hears that no seat opened.
    await runLifecycle(db, new Date(e.startsAt.getTime() - 11 * 3600_000));
    expect((await db.emailLog.findMany()).some((m) => /No seat opened|Не се ослободи место/.test(m.subject))).toBe(true);
  });
});

describe("waiting list", () => {
  it("full term -> waiting list; a freed seat is offered for 12h, then goes to the next girl", async () => {
    const owner = await girl({ owner: true });
    const e = await weekly(owner.id, { minSpots: 1, maxSpots: 2 });
    const [a, b, c, d] = [await girl(), await girl(), await girl(), await girl()];
    await reserve(db, a.id, e.id, T0);
    await reserve(db, b.id, e.id, T0);
    expect((await reserve(db, c.id, e.id, T0)).status).toBe("WAITLIST");
    expect((await reserve(db, d.id, e.id, hours(1))).status).toBe("WAITLIST");
    await cancelReservation(db, a.id, e.id, hours(2));
    const rc = await db.reservation.findFirstOrThrow({ where: { userId: c.id } });
    expect(rc.status).toBe("OFFERED");
    await expireStale(db, hours(15));
    expect((await db.reservation.findFirstOrThrow({ where: { userId: c.id } })).status).toBe("CANCELLED");
    expect((await db.reservation.findFirstOrThrow({ where: { userId: d.id } })).status).toBe("OFFERED");
    expect((await acceptOffer(db, d.id, e.id, hours(16))).status).toBe("CONFIRMED");
  });
});

describe("weekly cash rules", () => {
  async function tenGirls() {
    const owner = await girl({ owner: true });
    const e = await weekly(owner.id);
    const captain = await girl({ member: true });
    await applyCaptain(db, captain.id, e.id, T0);
    const app = await db.captainApplication.findFirstOrThrow();
    await decideCaptain(db, app.id, true, T0);
    const members = [];
    for (let i = 0; i < 6; i++) { const g = await girl({ member: true }); await reserve(db, g.id, e.id, T0); members.push(g); }
    const non = [];
    for (let i = 0; i < 3; i++) { const g = await girl(); await reserve(db, g.id, e.id, T0); non.push(g); }
    return { owner, e, captain, members, non };
  }

  it("48h before nothing is fixed and nobody is told they owe: the court is split equally, captain free", async () => {
    const { e } = await tenGirls();
    await runLifecycle(db, new Date(e.startsAt.getTime() - 47 * 3600_000));
    const ev = await db.event.findUniqueOrThrow({ where: { id: e.id } });
    expect([ev.lockedPriceNonMember, ev.lockedPriceMember]).toEqual([null, null]);
    expect(await db.emailLog.count({ where: { subject: { contains: "bring" } } })).toBe(0);
    const { loadEventCards } = await import("@/lib/views");
    const [card] = await loadEventCards({ id: e.id }, null);
    expect(card.range!.member[1]).toBe(270); // 2400 / 9 paying
    expect(card.range!.nonMember[1]).toBe(270);
  });

  it("the price drops as girls join and goes back up if one leaves; she owes nothing", async () => {
    const { loadEventCards } = await import("@/lib/views");
    const { e, non } = await tenGirls();
    const extra = await girl({ member: true });
    await reserve(db, extra.id, e.id, new Date(e.startsAt.getTime() - 40 * 3600_000));
    expect((await loadEventCards({ id: e.id }, null))[0].range!.member[1]).toBe(240); // 2400 / 10
    await cancelReservation(db, non[0].id, e.id, new Date(e.startsAt.getTime() - 2 * 3600_000));
    expect((await loadEventCards({ id: e.id }, null))[0].range!.member[1]).toBe(270);
    expect(await db.debt.count()).toBe(0);
  });

  it("the regular check also moves girls who became members to the member price", async () => {
    const { upgradeNewMembers } = await import("@/lib/services/common");
    const { e, non } = await tenGirls();
    await db.user.update({ where: { id: non[1].id }, data: { memberUntil: new Date(e.startsAt.getTime() + 30 * DAY) } });
    expect(await upgradeNewMembers(db, T0)).toBe(1);
    expect((await db.reservation.findUniqueOrThrow({ where: { eventId_userId: { eventId: e.id, userId: non[1].id } } })).isMember).toBe(true);
  });

  it("cancelling, even an hour before, needs no approval and costs nothing", async () => {
    const { e, members } = await tenGirls();
    const late = await cancelReservation(db, members[0].id, e.id, new Date(e.startsAt.getTime() - 3600_000));
    expect(late.debt).toBe(0);
    expect(await openDebts(db, members[0].id)).toHaveLength(0);
  });

  it("late canceller is let off if a girl takes her seat", async () => {
    const { e, members } = await tenGirls();
    await cancelReservation(db, members[0].id, e.id, new Date(e.startsAt.getTime() - 30 * 3600_000));
    const newGirl = await girl({ member: true });
    await reserve(db, newGirl.id, e.id, new Date(e.startsAt.getTime() - 29 * 3600_000));
    expect(await openDebts(db, members[0].id)).toHaveLength(0);
  });

  it("no-show: she owes nothing and the girls who came pay the same as before", async () => {
    const { e, captain, members, non } = await tenGirls();
    const came = [captain, ...members.slice(1), ...non].map((g) => g.id);
    const prices = await saveAttendance(db, captain.id, e.id, came, e.startsAt);
    expect(prices).toEqual({ nonMember: 270, member: 270 });
    expect(await openDebts(db, members[0].id)).toHaveLength(0);
  });

  it("only the captain or the organiser can mark attendance", async () => {
    const { e, members } = await tenGirls();
    expect(await code(saveAttendance(db, members[0].id, e.id, [], e.startsAt))).toBe("FORBIDDEN");
  });

  it("cancelled for too few girls: nobody owes anything", async () => {
    const { e, members } = await tenGirls();
    await cancelReservation(db, members[0].id, e.id, new Date(e.startsAt.getTime() - 30 * 3600_000));
    await cancelEvent(db, e.id, "minimum not reached", new Date(e.startsAt.getTime() - 29 * 3600_000));
    expect(await openDebts(db, members[0].id)).toHaveLength(0);
  });
});

describe("captains", () => {
  it("only paying members can apply; approval gives a seat and rejects the others", async () => {
    const owner = await girl({ owner: true });
    const e = await weekly(owner.id);
    const free = await girl();
    expect(await code(applyCaptain(db, free.id, e.id, T0))).toBe("MEMBERS_ONLY");
    const m1 = await girl({ member: true });
    const m2 = await girl({ member: true });
    await applyCaptain(db, m1.id, e.id, T0);
    await applyCaptain(db, m2.id, e.id, T0);
    const app1 = await db.captainApplication.findFirstOrThrow({ where: { userId: m1.id } });
    await decideCaptain(db, app1.id, true, T0);
    expect((await db.event.findUniqueOrThrow({ where: { id: e.id } })).captainId).toBe(m1.id);
    expect((await db.reservation.findFirstOrThrow({ where: { userId: m1.id } })).status).toBe("CONFIRMED");
    expect((await db.captainApplication.findFirstOrThrow({ where: { userId: m2.id } })).status).toBe("REJECTED");
  });
});

describe("member plans", () => {
  const plan = (startsAt: Date) => ({ title: "Running in City Park", startsAt, minSpots: 2, maxSpots: 8, pricingMode: "PER_PERSON" as const, priceNonMember: 0 });

  it("one plan per member per week, needs approval; rejecting frees the week", async () => {
    await girl({ owner: true });
    const m = await girl({ member: true });
    const free = await girl();
    expect(await code(proposePlan(db, free.id, plan(new Date(T0.getTime() + 2 * DAY)), T0))).toBe("MEMBERS_ONLY");
    const p1 = await proposePlan(db, m.id, plan(new Date(T0.getTime() + 2 * DAY)), T0);
    expect(p1.status).toBe("PENDING");
    expect(await code(proposePlan(db, m.id, plan(new Date(T0.getTime() + 4 * DAY)), T0))).toBe("ONE_PLAN_PER_WEEK");
    expect(await code(proposePlan(db, m.id, plan(new Date(T0.getTime() + 7 * DAY)), T0))).toBe("OK");
    const other = await girl({ member: true });
    expect(await code(reserve(db, other.id, p1.id, T0))).toBe("EVENT_NOT_OPEN");
    await decidePlan(db, p1.id, false, T0);
    expect(await code(proposePlan(db, m.id, plan(new Date(T0.getTime() + 4 * DAY)), T0))).toBe("OK");
  });

  it("the database itself refuses a second plan in the same week", async () => {
    const m = await girl({ member: true });
    const base = { kind: "MEMBER_PLAN" as const, title: "x", startsAt: T0, weekKey: "2026-W49", maxSpots: 5, pricingMode: "PER_PERSON" as const, createdById: m.id, status: "PENDING" as const };
    await db.event.create({ data: base });
    await expect(db.event.create({ data: base })).rejects.toThrow();
  });
});

describe("fusion (online, Stripe)", () => {
  async function fusion() {
    const owner = await girl({ owner: true });
    return createEvent(db, owner.id, { kind: "FUSION", title: "Sip & Serve", startsAt: new Date(T0.getTime() + 20 * DAY), minSpots: 1, maxSpots: 2, pricingMode: "ONLINE", priceNonMember: 1800, priceMember: 1500 }, new Date(T0.getTime() - 3 * DAY));
  }

  it("seat confirmed only after payment; members pay 1500; trial non-members pay 1800 after the 48h", async () => {
    const e = await fusion();
    const m = await girl({ member: true });
    const r = await reserve(db, m.id, e.id, T0);
    expect(r).toMatchObject({ status: "PENDING_PAYMENT", amountDue: 1500 });
    await db.reservation.update({ where: { id: r.reservationId }, data: { stripeSessionId: "cs_1" } });
    expect(await confirmPayment(db, "cs_1", "pi_1", 1500, T0)).toBe("CONFIRMED");
    const g = await girl();
    expect((await reserve(db, g.id, e.id, T0)).amountDue).toBe(1800); // fusion: members first 48h, then trial girls too
  });

  it("pick mode: everyone goes on the waiting list, nobody moves up alone, the owner lets her in to pay", async () => {
    const e = await fusion();
    const owner = await db.user.findFirstOrThrow({ where: { isOwner: true } });
    await db.event.update({ where: { id: e.id }, data: { pickWaitlist: true } });
    const m = await girl({ member: true });
    expect((await reserve(db, m.id, e.id, T0)).status).toBe("WAITLIST"); // even a member, with seats free
    await expireStale(db, new Date(T0.getTime() + DAY));
    await releaseEarlyWaitlists(db, new Date(T0.getTime() + 3 * DAY));
    expect((await db.reservation.findFirstOrThrow({ where: { userId: m.id } })).status).toBe("WAITLIST");
    const { addParticipant } = await import("@/lib/services/eventdesk");
    await addParticipant(db, owner.id, e.id, m.id, T0);
    expect((await db.reservation.findFirstOrThrow({ where: { userId: m.id } })).status).toBe("OFFERED");
    expect(await acceptOffer(db, m.id, e.id, T0)).toMatchObject({ status: "PENDING_PAYMENT", amountDue: 1500 });
  });

  it("owner moves everyone who is in back to the waiting list", async () => {
    const owner = await girl({ owner: true });
    const e = await createEvent(db, owner.id, { kind: "FUSION", title: "Coffee", startsAt: new Date(T0.getTime() + 20 * DAY), minSpots: 1, maxSpots: 5, pricingMode: "ONLINE" }, new Date(T0.getTime() - 3 * DAY));
    const [a, b] = [await girl({ member: true }), await girl({ member: true })];
    await reserve(db, a.id, e.id, T0);
    await reserve(db, b.id, e.id, T0);
    const { moveToWaitlist } = await import("@/lib/services/eventdesk");
    await expect(moveToWaitlist(db, a.id, e.id, null, T0)).rejects.toThrow();
    expect(await moveToWaitlist(db, owner.id, e.id, null, T0)).toBe(2);
    expect(await db.reservation.count({ where: { eventId: e.id, status: "WAITLIST" } })).toBe(2);
  });

  it("unpaid holds expire after 30 minutes and the seat is free again", async () => {
    const e = await fusion();
    const [a, b, c] = [await girl({ member: true }), await girl({ member: true }), await girl({ member: true })];
    await reserve(db, a.id, e.id, T0);
    await reserve(db, b.id, e.id, T0);
    expect((await reserve(db, c.id, e.id, T0)).status).toBe("WAITLIST");
    await expireStale(db, new Date(T0.getTime() + 31 * 60_000));
    expect((await db.reservation.findFirstOrThrow({ where: { userId: c.id } })).status).toBe("OFFERED");
  });

  it("cancel 7+ days before: amount kept as credit and used for the next fusion", async () => {
    const e = await fusion();
    const m = await girl({ member: true });
    const r = await reserve(db, m.id, e.id, T0);
    await db.reservation.update({ where: { id: r.reservationId }, data: { stripeSessionId: "cs_2" } });
    await confirmPayment(db, "cs_2", "pi_2", 1500, T0);
    expect((await cancelReservation(db, m.id, e.id, T0)).credit).toBe(1500);
    expect((await reserve(db, m.id, e.id, T0)).status).toBe("CONFIRMED");
    expect((await db.user.findUniqueOrThrow({ where: { id: m.id } })).creditBalance).toBe(0);
  });

  it("organiser cancels a fusion: payments listed for full refund", async () => {
    const e = await fusion();
    const m = await girl({ member: true });
    const r = await reserve(db, m.id, e.id, T0);
    await db.reservation.update({ where: { id: r.reservationId }, data: { stripeSessionId: "cs_3" } });
    await confirmPayment(db, "cs_3", "pi_3", 1500, T0);
    expect(await cancelEvent(db, e.id, "rain", T0)).toEqual([{ paymentIntentId: "pi_3", amount: 1500 }]);
  });
});

describe("partner applications", () => {
  it("anyone can apply; accepting creates a partner with the deal in the notes", async () => {
    const { submitPartnerApplication, decidePartnerApplication } = await import("@/lib/services/partners");
    await girl({ owner: true });
    const base = { business: "Pointer", kind: "Спортски терен", person: "Marko", phone: "070", email: "p@x.mk", sports: ["Тенис", "Падел"], offers: [], hostWeekly: true, hostFusion: true, days: [], consent: true };
    expect(await code(submitPartnerApplication(db, base))).toBe("OFFER_REQUIRED");
    expect(await code(submitPartnerApplication(db, { ...base, offers: ["discount_session"], consent: false }))).toBe("CONSENT_REQUIRED");
    const a = await submitPartnerApplication(db, { ...base, offers: ["discount_session", "hack"], discountPct: 20, priceRegular: 1600, priceGroup: 1300, perUnit: 4 });
    expect(a.offers).toEqual(["discount_session"]);
    await decidePartnerApplication(db, a.id, true);
    const p = await db.partner.findFirstOrThrow({ where: { name: "Pointer" } });
    expect(p.notes).toContain("Skopjanki 1300 MKD");
    expect(await code(decidePartnerApplication(db, a.id, true))).toBe("NOT_PENDING");
  });
});

describe("last 24 hours", () => {
  it("girls join and leave freely until the start: no approval, nothing owed", async () => {
    const owner = await girl({ owner: true });
    const e = await weekly(owner.id, { minSpots: 1, maxSpots: 4 });
    const [a, b] = [await girl(), await girl()];
    await reserve(db, a.id, e.id, T0);
    const in2h = new Date(e.startsAt.getTime() - 2 * 3600_000);
    expect((await reserve(db, b.id, e.id, in2h)).status).toBe("CONFIRMED");
    expect(await code(cancelReservation(db, a.id, e.id, in2h))).toBe("OK");
    expect(await db.debt.count()).toBe(0);
  });

  it("the organiser taking a girl off at the last moment: nothing owed", async () => {
    const { removeParticipant } = await import("@/lib/services/eventdesk");
    const owner = await girl({ owner: true });
    const e = await weekly(owner.id, { minSpots: 1, maxSpots: 10 });
    const g = await girl();
    await reserve(db, g.id, e.id, T0);
    await removeParticipant(db, owner.id, e.id, g.id, new Date(e.startsAt.getTime() - 3600_000));
    expect(await db.debt.count()).toBe(0);
  });
});

describe("captain is told", () => {
  it("gets an email when a girl signs up or cancels, but not about herself", async () => {
    const owner = await girl({ owner: true });
    const e = await weekly(owner.id);
    const cap = await girl({ member: true });
    await db.event.update({ where: { id: e.id }, data: { captainId: cap.id } });
    const a = await girl();
    await db.emailLog.deleteMany();
    await reserve(db, cap.id, e.id, T0);
    await reserve(db, a.id, e.id, T0);
    await cancelReservation(db, a.id, e.id, hours(1));
    const toCap = (await db.emailLog.findMany()).filter((m) => m.to.includes(cap.email));
    expect(toCap.length).toBe(2);
    expect(toCap.every((m) => m.subject.includes(a.name))).toBe(true);
  });
});

describe("reminder asks: are you coming?", () => {
  it("12h before each girl gets a link; 'coming' is noted, 'can't come' frees the seat for the next girl", async () => {
    const { answerRsvp } = await import("@/lib/services/reservations");
    const owner = await girl({ owner: true });
    const e = await weekly(owner.id, { minSpots: 1, maxSpots: 2 });
    const [a, b, c] = [await girl(), await girl(), await girl()];
    for (const g of [a, b, c]) await reserve(db, g.id, e.id, T0);
    await runLifecycle(db, new Date(e.startsAt.getTime() - 11 * 3600_000));
    const mail = await db.emailLog.findFirstOrThrow({ where: { to: { contains: a.email }, subject: { startsWith: "Потсетник" } } });
    const token = /\/potvrdi\/([\w-]+)/.exec(mail.body)![1];
    await answerRsvp(db, token, true, new Date(e.startsAt.getTime() - 10 * 3600_000));
    expect((await db.reservation.findFirstOrThrow({ where: { userId: a.id, eventId: e.id } })).confirmedAt).not.toBeNull();
    const rb = await db.reservation.findFirstOrThrow({ where: { userId: b.id, eventId: e.id } });
    await answerRsvp(db, rb.rsvpToken!, false, new Date(e.startsAt.getTime() - 9 * 3600_000));
    expect((await db.reservation.findUniqueOrThrow({ where: { id: rb.id } })).status).toBe("CANCELLED");
    expect((await db.reservation.findFirstOrThrow({ where: { userId: c.id, eventId: e.id } })).status).toBe("OFFERED");
    expect(await db.debt.count()).toBe(0);
  });
});

describe("captain pays on one event", () => {
  it("ticked: the total is split among all 7, the captain included; other events unchanged", async () => {
    const { loadEventCards } = await import("@/lib/views");
    const owner = await girl({ owner: true });
    const e = await weekly(owner.id, { minSpots: 1, maxSpots: 7 });
    const cap = await girl({ member: true });
    await db.event.update({ where: { id: e.id }, data: { captainId: cap.id, totalCost: 2100 } });
    await reserve(db, cap.id, e.id, T0);
    for (let i = 0; i < 6; i++) await reserve(db, (await girl()).id, e.id, T0);
    expect((await loadEventCards({ id: e.id }, null))[0].range!.member[1]).toBe(350); // 2100 / 6, captain free
    await db.event.update({ where: { id: e.id }, data: { captainPays: true } });
    expect((await loadEventCards({ id: e.id }, null))[0].range!.member[1]).toBe(300); // 2100 / 7
  });
});

describe("organiser fixes the price now", () => {
  it("fixed from the girls signed up; does not go up when one leaves, goes down when more join; can be unfixed", async () => {
    const { fixPriceNow } = await import("@/lib/services/common");
    const { loadEventCards } = await import("@/lib/views");
    const owner = await girl({ owner: true });
    const e = await weekly(owner.id, { minSpots: 1, maxSpots: 10 });
    await db.event.update({ where: { id: e.id }, data: { totalCost: 2100 } });
    const gs = [];
    for (let i = 0; i < 7; i++) { const g = await girl(); await reserve(db, g.id, e.id, T0); gs.push(g); }
    expect(await fixPriceNow(db, e.id, true, T0)).toEqual({ member: 300, nonMember: 300 });
    await cancelReservation(db, gs[0].id, e.id, T0);
    expect((await loadEventCards({ id: e.id }, null))[0].range!.member[1]).toBe(300);
    for (let i = 0; i < 3; i++) await reserve(db, (await girl()).id, e.id, T0);
    expect((await loadEventCards({ id: e.id }, null))[0].range!.member[1]).toBe(240); // 2100 / 9
    await fixPriceNow(db, e.id, false);
    expect((await db.event.findUniqueOrThrow({ where: { id: e.id } })).lockedPriceMember).toBeNull();
  });
});

describe("last 24 hours show one price", () => {
  it("one price for the girls signed up now, still moving with sign-ups", async () => {
    const { loadEventCards } = await import("@/lib/views");
    const owner = await girl({ owner: true });
    const e = await weekly(owner.id, { minSpots: 4, maxSpots: 10 });
    await db.event.update({ where: { id: e.id }, data: { totalCost: 2100, startsAt: new Date(Date.now() + 20 * 3600_000), publishedAt: new Date(Date.now() - 5 * DAY) } });
    const gs = [];
    for (let i = 0; i < 7; i++) { const g = await girl(); await reserve(db, g.id, e.id); gs.push(g); }
    const r1 = (await loadEventCards({ id: e.id }, null))[0].range!;
    expect(r1.member).toEqual([300, 300]);
    expect(r1.fixed).toBe(true);
    expect(r1.canDrop).toBe(true); // 7 of 10: more girls can still join
    await cancelReservation(db, gs[0].id, e.id);
    expect((await loadEventCards({ id: e.id }, null))[0].range!.member).toEqual([350, 350]);
  });
});

describe("organiser removes a membership", () => {
  it("ends it now, quietly: no email, coming sign-ups become non-member ones", async () => {
    const { endMembership } = await import("@/lib/services/users");
    const { isMember } = await import("@/lib/membership");
    const owner = await girl({ owner: true });
    const e = await weekly(owner.id);
    const m = await girl({ member: true });
    await reserve(db, m.id, e.id, T0);
    await db.emailLog.deleteMany();
    await endMembership(db, m.id, T0);
    expect(isMember(await db.user.findUniqueOrThrow({ where: { id: m.id } }), T0)).toBe(false);
    expect((await db.reservation.findFirstOrThrow({ where: { userId: m.id } })).isMember).toBe(false);
    expect(await db.emailLog.count({ where: { to: { contains: m.email } } })).toBe(0);
  });
});

describe("girls added by hand", () => {
  it("count in the seats, the card's 10 / 10 and the price split", async () => {
    const owner = await girl({ owner: true });
    const e = await weekly(owner.id, { minSpots: 1, maxSpots: 3, totalCost: 1200 });
    const { addGuest } = await import("@/lib/services/eventdesk");
    const { loadEventCards } = await import("@/lib/views");
    await addGuest(db, owner.id, e.id, { name: "Ана" });
    await addGuest(db, owner.id, e.id, { name: "Мила" });
    const a = await girl({ member: true });
    expect((await reserve(db, a.id, e.id, T0)).status).toBe("CONFIRMED");
    const b = await girl({ member: true });
    expect((await reserve(db, b.id, e.id, T0)).status).toBe("WAITLIST"); // 2 by hand + 1 signed up = full
    const [card] = await loadEventCards({ id: e.id }, null);
    expect(card.confirmed).toBe(3);
    expect(card.range?.member[0]).toBe(400); // 1200 shared by the 3 girls
  });
});
