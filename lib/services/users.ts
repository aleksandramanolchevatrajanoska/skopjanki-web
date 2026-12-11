import { addMonths } from "../time";
import { BACKGROUNDS } from "../i18n";
import { appUrl } from "../email";
import { isOwnerEmail } from "../membership";
import { normalizeEmailPlain } from "./util";
import { AppError, flush, ownerEmailsFromDb, upgradeNewMembers, type Db, type Outbox } from "./common";

export type JoinInput = {
  name: string;
  email: string;
  phone?: string;
  instagram?: string;
  howHeard?: string;
  topics?: string[];
  skills?: string;
  background?: string;
  businessNote?: string;
  levels: Record<string, string>;
  locale?: string;
};

/** Public "I want to join" form. The organiser approves every girl. */
export async function requestJoin(db: Db, input: JoinInput) {
  const email = normalizeEmailPlain(input.email);
  if (!input.name.trim() || !/^\S+@\S+\.\S+$/.test(email)) throw new AppError("BAD_INPUT");
  if (input.name.trim().split(/\s+/).length < 2) throw new AppError("NAME_SURNAME");
  const existing = await db.user.findUnique({ where: { email } });
  if (existing) {
    if (existing.status === "REJECTED") throw new AppError("REQUEST_CLOSED");
    return { status: existing.status };
  }
  const owner = isOwnerEmail(email);
  const out: Outbox = [];
  const user = await db.user.create({
    data: {
      email,
      name: input.name.trim(),
      phone: input.phone?.trim() || null,
      instagram: input.instagram?.trim().replace(/^@/, "") || null,
      howHeard: input.howHeard?.trim() || null,
      topics: input.topics ?? [],
      skills: input.skills?.trim().slice(0, 200) || null,
      background: input.background && BACKGROUNDS.includes(input.background) ? input.background : null,
      businessNote: input.businessNote?.trim().slice(0, 300) || null,
      levels: input.levels,
      locale: input.locale === "mk" ? "mk" : "en",
      status: owner ? "APPROVED" : "PENDING",
      isOwner: owner,
      approvedAt: owner ? new Date() : null,
    },
  });
  if (!owner) {
    out.push({
      to: await ownerEmailsFromDb(db),
      subject: `New join request: ${user.name}`,
      text: `${user.name} (${user.email}${user.instagram ? `, @${user.instagram}` : ""}) wants to join.\nHow she heard about us: ${user.howHeard ?? "-"}\nApprove: ${appUrl("/admin/girls")}`,
    });
  }
  await flush(out);
  return { status: user.status };
}

export async function decideUser(db: Db, userId: string, approve: boolean, now = new Date()) {
  const u = await db.user.update({
    where: { id: userId },
    data: approve ? { status: "APPROVED", approvedAt: now } : { status: "REJECTED" },
  });
  if (approve) {
    await flush([
      {
        to: u.email,
        subject: u.locale === "mk" ? "Добредојде во Skopjanki!" : "Welcome to Skopjanki!",
        text:
          u.locale === "mk"
            ? `Здраво ${u.name},\n\nПримена си! Најави се со твојот email тука:\n${appUrl("/login")}\n\nSkopjanki`
            : `Hi ${u.name},\n\nYou're in! Sign in with your email here:\n${appUrl("/login")}\n\nSkopjanki`,
      },
    ]);
  }
  return u;
}

/** Membership paid in cash or given by the organiser. `until` null ends it. */
export async function setMembership(db: Db, userId: string, until: Date | null, now = new Date()) {
  const u = await db.user.findUniqueOrThrow({ where: { id: userId } });
  let memberNumber = u.memberNumber;
  if (until && memberNumber == null) memberNumber = await nextMemberNumber(db);
  const updated = await db.user.update({
    where: { id: userId },
    data: { memberUntil: until, memberNumber, ...(until ? { membershipRequestedAt: null } : {}) },
  });
  if (until) await upgradeNewMembers(db, now, userId);
  return updated;
}

/** The organiser corrects a girl's profile: name, email, phone, Instagram, short bio, skills, background. */
export async function adminUpdateProfile(
  db: Db,
  id: string,
  input: { name: string; email: string; phone?: string; instagram?: string; bio?: string; skills?: string; background?: string; showInCommunity: boolean },
) {
  const email = normalizeEmailPlain(input.email);
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name || !/^\S+@\S+\.\S+$/.test(email)) throw new AppError("BAD_INPUT");
  const clash = await db.user.findUnique({ where: { email } });
  if (clash && clash.id !== id) throw new AppError("EMAIL_TAKEN");
  return db.user.update({
    where: { id },
    data: {
      name: name.slice(0, 80), email,
      phone: input.phone?.trim() || null,
      instagram: input.instagram?.trim().replace(/^@/, "") || null,
      bio: input.bio?.trim().slice(0, 300) || null,
      skills: input.skills?.trim().slice(0, 300) || null,
      background: BACKGROUNDS.includes(input.background?.trim() ?? "") ? input.background!.trim() : null,
      showInCommunity: input.showInCommunity,
    },
  });
}

/**
 * She asks to become a member. The organiser gets an email with her contact details and sends
 * her a payment link by hand; asking again within a day sends no second email.
 */
export async function requestMembership(db: Db, userId: string, now = new Date()) {
  const u = await db.user.findUniqueOrThrow({ where: { id: userId } });
  if (u.status !== "APPROVED") throw new AppError("NOT_APPROVED");
  if (u.isOwner || (u.memberUntil && u.memberUntil > now)) return u;
  const recent = u.membershipRequestedAt && now.getTime() - u.membershipRequestedAt.getTime() < 86_400_000;
  const updated = await db.user.update({ where: { id: userId }, data: { membershipRequestedAt: now } });
  if (!recent) {
    await flush([{
      to: await ownerEmailsFromDb(db),
      subject: `Нова членка: ${u.name} сака членство`,
      text: [
        `${u.name} сака да стане членка на Скопјанки.`,
        "",
        `Мејл: ${u.email}`,
        u.phone ? `Телефон: ${u.phone}` : "",
        u.instagram ? `Instagram: @${u.instagram}` : "",
        "",
        "Прати ѝ Stripe линк за плаќање. Кога ќе плати, означи ја како членка тука:",
        appUrl("/admin/girls?requests=1"),
      ].filter((l) => l !== "").join("\n"),
    }]);
  }
  return updated;
}

export async function nextMemberNumber(db: Db) {
  const max = await db.user.aggregate({ _max: { memberNumber: true } });
  return (max._max.memberNumber ?? 100) + 1;
}

/**
 * The organiser adds a girl herself: she is approved at once, can get months of membership,
 * and receives a welcome email with the sign-in link. An existing girl is approved and her
 * membership extended instead.
 */
export async function addGirl(
  db: Db,
  input: { name: string; email: string; phone?: string; instagram?: string; months: number; welcome: boolean },
  now = new Date(),
) {
  const email = normalizeEmailPlain(input.email);
  if (!input.name.trim() || !/^\S+@\S+\.\S+$/.test(email)) throw new AppError("BAD_INPUT");
  const existing = await db.user.findUnique({ where: { email } });
  const u = existing
    ? await db.user.update({ where: { id: existing.id }, data: { status: "APPROVED", approvedAt: existing.approvedAt ?? now } })
    : await db.user.create({
        data: {
          email, name: input.name.trim().slice(0, 80), phone: input.phone?.trim() || null,
          instagram: input.instagram?.trim().replace(/^@/, "") || null, status: "APPROVED", approvedAt: now, locale: "mk", levels: {},
        },
      });
  if (input.months > 0) {
    const base = u.memberUntil && u.memberUntil > now ? u.memberUntil : now;
    await setMembership(db, u.id, addMonths(base, input.months)); // same date, n months later
  }
  if (input.welcome) {
    await flush([{
      to: u.email,
      subject: "Добредојде во Skopjanki!",
      text: `Здраво ${u.name},\n\nОрганизаторката те додаде во Скопјанки${input.months > 0 ? " како членка" : ""}. Најави се со твојот мејл тука:\n${appUrl("/login")}\n\nПрвиот мејл од нас може да заврши во Spam или Promotions; означи го како „Не е спам“.\n\nSkopjanki`,
    }]);
  }
  return db.user.findUniqueOrThrow({ where: { id: u.id } });
}

/**
 * A member asks to stop her membership. The organiser gets an email and cancels the subscription
 * on Stripe; the membership stays valid until the end of the paid month.
 */
export async function requestMembershipCancel(db: Db, userId: string, now = new Date()) {
  const u = await db.user.findUniqueOrThrow({ where: { id: userId } });
  if (u.membershipCancelRequestedAt) return u;
  const updated = await db.user.update({ where: { id: userId }, data: { membershipCancelRequestedAt: now } });
  await flush([{
    to: await ownerEmailsFromDb(db),
    subject: `Откажување членство: ${u.name}`,
    text: [
      `${u.name} сака да ја откаже членарината.`,
      "",
      `Мејл: ${u.email}`,
      u.phone ? `Телефон: ${u.phone}` : "",
      u.memberUntil ? `Членството важи до: ${u.memberUntil.toLocaleDateString("mk-MK", { timeZone: "Europe/Skopje" })}` : "",
      "",
      "Откажи ја претплатата во Stripe (Customers → Subscriptions → Cancel), па означи тука:",
      appUrl("/admin/girls"),
    ].filter((l) => l !== "").join("\n"),
  }]);
  return updated;
}

/** The organiser cancelled it on Stripe: the request is done, and the membership can end now or at its date. */
export async function closeCancelRequest(db: Db, userId: string, endNow: boolean) {
  return db.user.update({
    where: { id: userId },
    data: { membershipCancelRequestedAt: null, ...(endNow ? { memberUntil: null } : {}) },
  });
}

/** Member places left out of MEMBER_SPOTS (the organiser does not take one). */
export async function memberSpotsLeft(db: Db, now = new Date()) {
  const { MEMBER_SPOTS } = await import("../membership");
  const taken = await db.user.count({ where: { isOwner: false, memberUntil: { gt: now } } });
  return { total: MEMBER_SPOTS, taken, left: Math.max(0, MEMBER_SPOTS - taken) };
}

/**
 * The organiser ends a girl's membership now, quietly: no email from us. A Stripe subscription is
 * cancelled at once (marked so the webhook doesn't give the paid month back), and her coming
 * sign-ups count as a non-member's.
 */
export async function endMembership(db: Db, userId: string, now = new Date()) {
  const u = await db.user.findUniqueOrThrow({ where: { id: userId } });
  if (u.stripeSubscriptionId) {
    const { stripe } = await import("../stripe");
    const s = stripe();
    try {
      await s.subscriptions.update(u.stripeSubscriptionId, { metadata: { userId: u.id, endedByClub: "1" } });
      await s.subscriptions.cancel(u.stripeSubscriptionId, { prorate: false, invoice_now: false });
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code !== "resource_missing") throw new AppError("STRIPE_CANCEL_FAILED"); // already gone is fine
    }
  }
  await db.user.update({ where: { id: userId }, data: { memberUntil: null, membershipCancelRequestedAt: null } });
  await db.reservation.updateMany({
    where: { userId, isMember: true, status: { in: ["CONFIRMED", "WAITLIST", "OFFERED"] }, event: { startsAt: { gt: now }, kind: { not: "FUSION" } } },
    data: { isMember: false },
  });
}
