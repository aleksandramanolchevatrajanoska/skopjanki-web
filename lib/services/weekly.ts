import { appUrl, sendMail } from "../email";
import { dicts, type Locale } from "../i18n";
import { DAY, dateToSkopjeLocal, formatDateTime, weekKey } from "../time";
import { fmtRange, loadEventCards, samePrice } from "../views";
import { AppError, type Db } from "./common";
import { looksLikeImage, PHOTO_TYPES, POSTER_MAX_BYTES } from "./club";
import { isMember } from "../membership";

/** Events in the next 7 days, as the letter lists them. */
export async function weekEvents(now: Date) {
  return loadEventCards({ status: "APPROVED", startsAt: { gte: now, lt: new Date(now.getTime() + 7 * DAY) } }, null);
}

const C = { bg: "#FFF9ED", card: "#FFFDF6", plum: "#432344", muted: "#7B627C", line: "#EBDDD0", pink: "#F49BBC", soft: "#F2D3E2", court: "#DCE5B3" };
const SERIF = "Newsreader,Georgia,'Times New Roman',serif";
const SANS = "'Hanken Grotesk',Helvetica,Arial,sans-serif";

function esc(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
/** Light formatting: **bold**, *italic*, "# " / "## " headings, "- " lists, links. Everything else is escaped. */
function inline(s: string) {
  return esc(s)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, (u) => `<a href="${u}" style="color:${C.plum};text-decoration:underline">${u.replace(/^https?:\/\//, "")}</a>`);
}
export function formatLetter(s: string) {
  return s
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((block) => {
      const lines = block.split("\n");
      if (lines.every((l) => /^\s*[-•]\s+/.test(l)))
        return `<ul style="margin:0 0 12px;padding-left:20px">${lines.map((l) => `<li style="margin:0 0 6px">${inline(l.replace(/^\s*[-•]\s+/, ""))}</li>`).join("")}</ul>`;
      const h = /^(#{1,2})\s+(.*)$/.exec(lines[0]);
      if (h) {
        const size = h[1].length === 1 ? 26 : 20;
        const head = `<p style="margin:6px 0 10px;font:400 ${size}px/1.2 ${SERIF};color:${C.plum}">${inline(h[2])}</p>`;
        const rest = lines.slice(1).join("\n");
        return head + (rest ? `<p style="margin:0 0 12px">${inline(rest).replace(/\n/g, "<br>")}</p>` : "");
      }
      return `<p style="margin:0 0 12px">${inline(block).replace(/\n/g, "<br>")}</p>`;
    })
    .join("");
}
/** The same text for the plain-text version of the email: the marks are taken out. */
function plain(s: string) {
  return s.replace(/\r\n?/g, "\n").replace(/\*\*(.+?)\*\*/g, "$1").replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, "$1$2").replace(/^#{1,2}\s+/gm, "");
}
const paras = formatLetter;

/**
 * The weekly letter. Members get the week's plans, the tips and the thought of the week;
 * everyone else gets the plans and a line about what members get.
 */
export async function composeWeekly(db: Db, locale: Locale, now = new Date(), member = true, midweek = false) {
  const t0 = dicts[locale];
  // Wednesday's reminder to members: only the plans, no tips or thought (those came on Monday).
  const t = midweek ? { ...t0, weeklyHello: t0.midweekHello } : t0;
  const wk = weekKey(now);
  const [letter, events] = await Promise.all([db.weeklyLetter.findUnique({ where: { weekKey: wk } }), weekEvents(now)]);
  const tips = (letter?.tips ?? "").split("\n").map((x) => x.trim()).filter(Boolean);
  const showThought = !midweek && member && Boolean(letter?.body);
  const showTips = !midweek && member && tips.length > 0;
  const fact = (letter?.fact ?? "").trim();
  const showFact = !midweek && member && fact.length > 0;
  // The organiser's own message and pictures go as a separate one-off email (Mailout), not in this letter.
  const intro = "";
  const showIntro = false;
  const images: string[] = [];
  const lines = events.map((e) => {
    const where = e.partner?.name ?? e.place ?? "";
    const price = e.range && !e.hidePrice ? (samePrice(e.range) ? ` · ${fmtRange(e.range.member)} MKD ${t.perGirl}` : ` · ${t.member} ${fmtRange(e.range.member)} / ${t.nonMember} ${fmtRange(e.range.nonMember)} MKD`) : "";
    return `• ${e.title}${e.example ? ` (${t.exampleTag})` : ""}\n  ${formatDateTime(e.startsAt, locale)}${where ? ` · ${where}` : ""}${price}\n  ${appUrl(`/app/events/${e.id}`)}`;
  });
  const subject = midweek ? t.midweekSubject : letter?.title ? `Skopjanki · ${letter.title}` : t.weeklySubject;
  const text = [
    t.weeklyHello,
    "",
    ...(showIntro ? [plain(intro), ""] : []),
    t.weeklyThisWeek,
    lines.length ? lines.join("\n\n") : t.weeklyNoEvents,
    ...(showTips ? ["", `— ${t.weeklyTips} —`, ...tips.map((x) => `• ${x}`)] : []),
    ...(showFact ? ["", `— ${t.weeklyFact} —`, plain(fact)] : []),
    ...(showThought ? ["", `— ${t.weeklyThought}: ${letter!.title} —`, plain(letter!.body)] : []),
    ...(!midweek && !member && (letter?.body || tips.length || fact) ? ["", `${t.weeklyMembersOnly} ${t.weeklyBecomeMember}: ${appUrl("/app/membership")}`] : []),
    "",
    `${t.weeklyAll}: ${appUrl("/app")}`,
    "",
    t.weeklyOptOut + " " + appUrl("/app/profile"),
  ].join("\n");

  const btn = (href: string, label: string, bg = C.pink) =>
    `<a href="${esc(href)}" style="display:inline-block;background:${bg};color:${C.plum};text-decoration:none;font:600 14px/1 ${SANS};padding:12px 18px;border-radius:999px">${esc(label)}</a>`;
  const label = (s: string) => `<p style="margin:0 0 14px;font:600 11px/1.2 ${SANS};letter-spacing:.14em;text-transform:uppercase;color:${C.muted}">${esc(s)}</p>`;
  const eventCards = events.length
    ? events
        .map((e) => {
          const where = e.partner?.name ?? e.place ?? "";
          const tag = e.kind === "FUSION" ? C.soft : C.court;
          const price = e.range && !e.hidePrice ? (samePrice(e.range) ? `${fmtRange(e.range.member)} MKD ${t.perGirl}` : `${t.member} ${fmtRange(e.range.member)} · ${t.nonMember} ${fmtRange(e.range.nonMember)} MKD`) : "";
          return `<tr><td style="padding:0 0 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.card};border:1px solid ${C.line};border-radius:16px"><tr><td style="padding:18px 20px">
<span style="display:inline-block;background:${tag};color:${C.plum};font:600 11px/1 ${SANS};padding:6px 10px;border-radius:999px;letter-spacing:.04em">${esc(t.kinds[e.kind])}${e.example ? ` · ${esc(t.exampleTag)}` : ""}</span>
<p style="margin:12px 0 6px;font:400 24px/1.15 ${SERIF};color:${C.plum}">${esc(e.title)}</p>
<p style="margin:0 0 4px;font:400 14px/1.5 ${SANS};color:${C.plum}">${esc(formatDateTime(e.startsAt, locale))}${where ? ` · ${esc(where)}` : ""}</p>
${price ? `<p style="margin:0 0 14px;font:400 13px/1.5 ${SANS};color:${C.muted}">${esc(price)}</p>` : `<p style="margin:0 0 14px"></p>`}
${btn(appUrl(`/app/events/${e.id}`), t.weeklySeePlan)}
</td></tr></table></td></tr>`;
        })
        .join("")
    : `<tr><td style="padding:0 0 14px;font:400 15px/1.6 ${SANS};color:${C.muted}">${esc(t.weeklyNoEvents)}</td></tr>`;
  const tipsHtml = showTips
    ? `<tr><td style="padding:22px 0 0">${label(t.weeklyTips)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.court};border-radius:16px"><tr><td style="padding:18px 22px;font:400 15px/1.6 ${SANS};color:${C.plum}">
${tips.map((x) => `<p style="margin:0 0 8px">✦ ${esc(x)}</p>`).join("")}
</td></tr></table></td></tr>`
    : "";
  const factHtml = showFact
    ? `<tr><td style="padding:22px 0 0">${label(t.weeklyFact)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.card};border:1px solid ${C.line};border-left:4px solid ${C.pink};border-radius:16px"><tr><td style="padding:18px 22px;font:400 16px/1.6 ${SANS};color:${C.plum}">
${paras(fact)}</td></tr></table></td></tr>`
    : "";
  const thoughtHtml = showThought
    ? `<tr><td style="padding:22px 0 0">${label(t.weeklyThought)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.soft};border-radius:16px"><tr><td style="padding:22px 24px;color:${C.plum}">
<p style="margin:0 0 12px;font:italic 400 26px/1.2 ${SERIF}">${esc(letter!.title)}</p>
<div style="font:400 15px/1.65 ${SANS}">${paras(letter!.body)}</div>
</td></tr></table></td></tr>`
    : "";
  const upsell =
    !midweek && !member && (letter?.body || tips.length || fact)
      ? `<tr><td style="padding:22px 0 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px dashed ${C.pink};border-radius:16px"><tr><td style="padding:18px 22px;font:400 15px/1.6 ${SANS};color:${C.plum}">
<p style="margin:0 0 12px">${esc(t.weeklyMembersOnly)}</p>${btn(appUrl("/app/membership"), t.weeklyBecomeMember)}</td></tr></table></td></tr>`
      : "";
  const html = `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>${esc(subject)}</title>
<link href="https://fonts.googleapis.com/css2?family=Hanken+Grotesk:wght@400;600&family=Newsreader:ital,wght@0,400;1,400&display=swap" rel="stylesheet"></head>
<body style="margin:0;padding:0;background:${C.bg}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.bg}"><tr><td align="center" style="padding:28px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
<tr><td style="padding:0 0 22px;border-bottom:1px solid ${C.line}">
<a href="${esc(appUrl("/"))}"><img src="${esc(appUrl("/logo.png"))}" alt="Skopjanki – Active Girls Club" width="170" style="display:block;width:170px;height:auto;border:0"></a>
<p style="margin:8px 0 0;font:600 11px/1.2 ${SANS};letter-spacing:.14em;text-transform:uppercase;color:${C.muted}">${esc(t.weeklyThisWeek)} · ${esc(wk)}</p>
</td></tr>
<tr><td style="padding:24px 0 18px;font:400 17px/1.55 ${SANS};color:${C.plum}">${esc(t.weeklyHello)}</td></tr>
${showIntro ? `<tr><td style="padding:0 0 18px;font:400 16px/1.65 ${SANS};color:${C.plum}">${formatLetter(intro)}</td></tr>` : ""}
${images.map((k) => `<tr><td style="padding:0 0 16px"><img src="${esc(appUrl(`/site-images/${k}`))}" alt="" width="600" style="display:block;width:100%;max-width:600px;height:auto;border:0;border-radius:16px"></td></tr>`).join("")}
<tr><td>${label(t.weeklyThisWeek)}<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${eventCards}</table></td></tr>
${tipsHtml}${factHtml}${thoughtHtml}${upsell}
<tr><td align="center" style="padding:30px 0 10px">${btn(appUrl("/app"), t.weeklyAll, C.plum).replace(`color:${C.plum};text-decoration`, `color:${C.bg};text-decoration`)}</td></tr>
<tr><td style="padding:22px 0 0;border-top:1px solid ${C.line};font:400 12px/1.6 ${SANS};color:${C.muted};text-align:center">
${esc(t.weeklyOptOut)} <a href="${esc(appUrl("/app/profile"))}" style="color:${C.muted}">${esc(appUrl("/app/profile").replace(/^https?:\/\//, ""))}</a><br>Skopjanki · Skopje
</td></tr></table></td></tr></table></body></html>`;
  return { subject, text, html, events: events.length, hasThought: Boolean(letter?.body) };
}

/** Sends this week's letter once (or again with force) to every approved girl who did not opt out. */
export async function sendWeekly(db: Db, now = new Date(), force = false, membersOnly = false) {
  const wk = weekKey(now);
  const existing = await db.weeklyLetter.findUnique({ where: { weekKey: wk } });
  if (existing?.sentAt && !force) return { sent: 0, skipped: true };
  const girls = await db.user.findMany({
    where: { status: "APPROVED", newsletterOptOut: false },
    select: { email: true, locale: true, isOwner: true, memberUntil: true },
  });
  const letters = new Map<string, Awaited<ReturnType<typeof composeWeekly>>>();
  const to = membersOnly ? girls.filter((g) => isMember(g, now)) : girls;
  for (const g of to) {
    const loc: Locale = g.locale === "mk" ? "mk" : "en";
    const member = isMember(g, now);
    const key = `${loc}:${member}`;
    if (!letters.has(key)) letters.set(key, await composeWeekly(db, loc, now, member));
    const { subject, text, html } = letters.get(key)!;
    // One message per girl, so nobody sees the other addresses.
    await sendMail({ to: g.email, subject, text, html });
  }
  await db.weeklyLetter.upsert({
    where: { weekKey: wk },
    create: { weekKey: wk, title: "", body: "", sentAt: now, sentCount: to.length },
    update: { sentAt: now, sentCount: to.length },
  });
  return { sent: to.length, skipped: false };
}

function skopjeDayHour(now: Date) {
  const local = dateToSkopjeLocal(now);
  return { day: new Date(`${local.slice(0, 10)}T12:00:00Z`).getUTCDay(), hour: Number(local.slice(11, 13)) };
}

/** Monday from 10:00 Skopje time: the letter to everyone (planning the week, mid-morning). */
export function isWeeklySendTime(now: Date) {
  const { day, hour } = skopjeDayHour(now);
  return day === 1 && hour >= 10;
}

/** Wednesday from 10:00 Skopje time: the reminder to members. */
export function isMidweekSendTime(now: Date) {
  const { day, hour } = skopjeDayHour(now);
  return day === 3 && hour >= 10;
}

/** Monday's letter, sent by itself once (two checks running at once cannot both send it). */
export async function autoSendWeekly(db: Db, now = new Date()) {
  if (!isWeeklySendTime(now)) return null;
  const wk = weekKey(now);
  await db.weeklyLetter.upsert({ where: { weekKey: wk }, create: { weekKey: wk, title: "", body: "" }, update: {} });
  const claim = await db.weeklyLetter.updateMany({ where: { weekKey: wk, sentAt: null }, data: { sentAt: now } });
  if (claim.count !== 1) return null;
  // The organiser's own message goes this week instead of the letter.
  const instead = await db.mailout.findFirst({ where: { replacesWeek: wk, sentAt: null }, orderBy: { createdAt: "desc" } });
  if (instead) {
    const n = await sendMailout(db, instead.id, instead.audience === "MEMBERS" ? "MEMBERS" : "ALL", now);
    await db.weeklyLetter.update({ where: { weekKey: wk }, data: { sentCount: n } });
    return { sent: n, skipped: false, replaced: true };
  }
  return sendWeekly(db, now, true);
}

/** The week of the next Monday-10:00 letter that has not gone yet. */
export async function nextWeeklyKey(db: Db, now = new Date()) {
  const { day } = skopjeDayHour(now);
  const wk = day === 1 ? weekKey(now) : weekKey(new Date(now.getTime() + ((8 - day) % 7) * DAY));
  const letter = await db.weeklyLetter.findUnique({ where: { weekKey: wk } });
  return letter?.sentAt ? weekKey(new Date(now.getTime() + 7 * DAY)) : wk;
}

/** Puts the message in place of the next weekly letter (or takes it back with week null). */
export async function scheduleMailout(db: Db, id: string, audience: "MEMBERS" | "ALL" | null, now = new Date()) {
  const m = await db.mailout.findUniqueOrThrow({ where: { id } });
  if (m.sentAt) throw new AppError("BAD_INPUT");
  if (audience && !m.body.trim() && !m.images.length) throw new AppError("BAD_INPUT");
  const week = audience ? await nextWeeklyKey(db, now) : null;
  await db.mailout.update({ where: { id }, data: { replacesWeek: week, audience } });
  return week;
}

/** Wednesday: the plans of the next 7 days, to members only, once a week. */
export async function autoSendMidweek(db: Db, now = new Date()) {
  if (!isMidweekSendTime(now)) return null;
  const key = `midweek:${weekKey(now)}`;
  try {
    await db.setting.create({ data: { key, value: now.toISOString() } });
  } catch {
    return null; // already sent (or being sent) this week
  }
  const girls = await db.user.findMany({
    where: { status: "APPROVED", newsletterOptOut: false },
    select: { email: true, locale: true, isOwner: true, memberUntil: true },
  });
  const members = girls.filter((g) => isMember(g, now));
  const letters = new Map<Locale, Awaited<ReturnType<typeof composeWeekly>>>();
  for (const g of members) {
    const loc: Locale = g.locale === "mk" ? "mk" : "en";
    if (!letters.has(loc)) letters.set(loc, await composeWeekly(db, loc, now, true, true));
    const { subject, text, html, events } = letters.get(loc)!;
    if (events === 0) break; // nothing coming up: no reminder
    await sendMail({ to: g.email, subject, text, html });
  }
  return members.length;
}

/** A test copy to the organiser only: the member version and the non-member version. */
export async function sendWeeklyTest(db: Db, to: string, locale: Locale = "mk", now = new Date()) {
  for (const member of [true, false]) {
    const { subject, text, html } = await composeWeekly(db, locale, now, member);
    await sendMail({ to, subject: `[TEST · ${member ? "членка" : "нечленка"}] ${subject}`, text, html });
  }
}

/* ---------- Pictures in the weekly letter (organiser) ---------- */

export const WEEKLY_MAX_IMAGES = 8;

export async function addWeeklyImage(db: Db, week: string, mime: string, data: Buffer) {
  if (!/^\d{4}-W\d{2}$/.test(week)) throw new AppError("BAD_INPUT");
  if (!PHOTO_TYPES.includes(mime) || !looksLikeImage(data, mime)) throw new AppError("PHOTO_TYPE");
  if (data.length === 0 || data.length > POSTER_MAX_BYTES) throw new AppError("PHOTO_TOO_BIG");
  const letter = await db.weeklyLetter.upsert({ where: { weekKey: week }, create: { weekKey: week, title: "", body: "" }, update: {} });
  if (letter.images.length >= WEEKLY_MAX_IMAGES) throw new AppError("PHOTO_LIMIT");
  const key = `weekly-${week}-${Date.now().toString(36)}`;
  await db.siteImage.create({ data: { key, mime, data: new Uint8Array(data) } });
  await db.weeklyLetter.update({ where: { weekKey: week }, data: { images: [...letter.images, key] } });
  return key;
}

export async function removeWeeklyImage(db: Db, week: string, key: string) {
  const letter = await db.weeklyLetter.findUnique({ where: { weekKey: week } });
  if (!letter || !letter.images.includes(key)) throw new AppError("NOT_FOUND");
  await db.weeklyLetter.update({ where: { weekKey: week }, data: { images: letter.images.filter((k) => k !== key) } });
  await db.siteImage.deleteMany({ where: { key } });
}

/** Moves a picture one place up (-1) or down (+1). */
export async function moveWeeklyImage(db: Db, week: string, key: string, dir: -1 | 1) {
  const letter = await db.weeklyLetter.findUnique({ where: { weekKey: week } });
  if (!letter) throw new AppError("NOT_FOUND");
  const a = [...letter.images];
  const i = a.indexOf(key);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= a.length) return;
  [a[i], a[j]] = [a[j], a[i]];
  await db.weeklyLetter.update({ where: { weekKey: week }, data: { images: a } });
}

/* ---------- One-off emails the organiser writes (Admin → Weekly → New message) ---------- */

export const MAILOUT_MAX_IMAGES = 8;

/** The draft she is working on: the latest one not sent yet (made when needed). */
export async function mailoutDraft(db: Db) {
  return (await db.mailout.findFirst({ where: { sentAt: null }, orderBy: { createdAt: "desc" } })) ?? db.mailout.create({ data: {} });
}

export function composeMailout(m: { subject: string; body: string; images: string[] }) {
  const subject = m.subject.trim() || "Skopjanki";
  const text = [plain(m.body.trim()), "", appUrl("/app"), "", dicts.mk.weeklyOptOut + " " + appUrl("/app/profile")].join("\n");
  const html = `<!doctype html><html lang="mk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>${esc(subject)}</title>
<link href="https://fonts.googleapis.com/css2?family=Hanken+Grotesk:wght@400;600&family=Newsreader:ital,wght@0,400;1,400&display=swap" rel="stylesheet"></head>
<body style="margin:0;padding:0;background:${C.bg}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.bg}"><tr><td align="center" style="padding:28px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
<tr><td style="padding:0 0 22px;border-bottom:1px solid ${C.line}">
<a href="${esc(appUrl("/"))}"><img src="${esc(appUrl("/logo.png"))}" alt="Skopjanki – Active Girls Club" width="170" style="display:block;width:170px;height:auto;border:0"></a>
</td></tr>
${m.subject.trim() ? `<tr><td style="padding:24px 0 6px;font:400 30px/1.15 ${SERIF};color:${C.plum}">${esc(m.subject.trim())}</td></tr>` : ""}
<tr><td style="padding:14px 0 10px;font:400 16px/1.65 ${SANS};color:${C.plum}">${formatLetter(m.body.trim())}</td></tr>
${m.images.map((k) => `<tr><td style="padding:0 0 16px"><img src="${esc(appUrl(`/site-images/${k}`))}" alt="" width="600" style="display:block;width:100%;max-width:600px;height:auto;border:0;border-radius:16px"></td></tr>`).join("")}
<tr><td align="center" style="padding:22px 0 10px"><a href="${esc(appUrl("/app"))}" style="display:inline-block;background:${C.plum};color:${C.bg};text-decoration:none;font:600 14px/1 ${SANS};padding:12px 18px;border-radius:999px">skopjanki.com</a></td></tr>
<tr><td style="padding:22px 0 0;border-top:1px solid ${C.line};font:400 12px/1.6 ${SANS};color:${C.muted};text-align:center">
${esc(dicts.mk.weeklyOptOut)} <a href="${esc(appUrl("/app/profile"))}" style="color:${C.muted}">${esc(appUrl("/app/profile").replace(/^https?:\/\//, ""))}</a><br>Skopjanki · Skopje
</td></tr></table></td></tr></table></body></html>`;
  return { subject, text, html };
}

export async function mailoutRecipients(db: Db, audience: "MEMBERS" | "ALL", now = new Date()) {
  const girls = await db.user.findMany({
    where: { status: "APPROVED", newsletterOptOut: false },
    select: { email: true, isOwner: true, memberUntil: true },
  });
  return (audience === "MEMBERS" ? girls.filter((g) => isMember(g, now)) : girls).map((g) => g.email);
}

export async function sendMailoutTest(db: Db, id: string, to: string) {
  const m = await db.mailout.findUniqueOrThrow({ where: { id } });
  if (!m.body.trim() && !m.images.length) throw new AppError("BAD_INPUT");
  const { subject, text, html } = composeMailout(m);
  await sendMail({ to, subject: `[TEST] ${subject}`, text, html });
}

/** Sends it once to members or to everyone (each girl her own copy); a new empty draft starts after. */
export async function sendMailout(db: Db, id: string, audience: "MEMBERS" | "ALL", now = new Date()) {
  const claim = await db.mailout.updateMany({ where: { id, sentAt: null }, data: { sentAt: now, audience } });
  if (claim.count !== 1) throw new AppError("BAD_INPUT"); // already sent
  const m = await db.mailout.findUniqueOrThrow({ where: { id } });
  if (!m.body.trim() && !m.images.length) {
    await db.mailout.update({ where: { id }, data: { sentAt: null, audience: null } });
    throw new AppError("BAD_INPUT");
  }
  const to = await mailoutRecipients(db, audience, now);
  const { subject, text, html } = composeMailout(m);
  await sendMail({ to, subject, text, html });
  await db.mailout.update({ where: { id }, data: { sentCount: to.length } });
  return to.length;
}

export async function addMailoutImage(db: Db, id: string, mime: string, data: Buffer) {
  if (!PHOTO_TYPES.includes(mime) || !looksLikeImage(data, mime)) throw new AppError("PHOTO_TYPE");
  if (data.length === 0 || data.length > POSTER_MAX_BYTES) throw new AppError("PHOTO_TOO_BIG");
  const m = await db.mailout.findUniqueOrThrow({ where: { id } });
  if (m.sentAt) throw new AppError("BAD_INPUT");
  if (m.images.length >= MAILOUT_MAX_IMAGES) throw new AppError("PHOTO_LIMIT");
  const key = `mail-${id}-${Date.now().toString(36)}`;
  await db.siteImage.create({ data: { key, mime, data: new Uint8Array(data) } });
  await db.mailout.update({ where: { id }, data: { images: [...m.images, key] } });
  return key;
}

export async function removeMailoutImage(db: Db, id: string, key: string) {
  const m = await db.mailout.findUniqueOrThrow({ where: { id } });
  if (!m.images.includes(key)) throw new AppError("NOT_FOUND");
  await db.mailout.update({ where: { id }, data: { images: m.images.filter((k) => k !== key) } });
  await db.siteImage.deleteMany({ where: { key } });
}

export async function moveMailoutImage(db: Db, id: string, key: string, dir: -1 | 1) {
  const m = await db.mailout.findUniqueOrThrow({ where: { id } });
  const a = [...m.images];
  const i = a.indexOf(key);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= a.length) return;
  [a[i], a[j]] = [a[j], a[i]];
  await db.mailout.update({ where: { id }, data: { images: a } });
}
