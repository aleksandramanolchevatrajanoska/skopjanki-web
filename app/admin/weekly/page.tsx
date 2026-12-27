import { requireOwner } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { attempt, str } from "@/lib/act";
import { DAY, weekKey } from "@/lib/time";
import {
  composeMailout, composeWeekly, mailoutDraft, mailoutRecipients, MAILOUT_MAX_IMAGES, moveMailoutImage, removeMailoutImage,
  nextWeeklyKey, scheduleMailout, sendMailout, sendMailoutTest, sendWeekly, sendWeeklyTest,
} from "@/lib/services/weekly";
import { redirect } from "next/navigation";
import { Flash } from "@/components/Flash";
import { ImageUploader } from "@/components/Interactive";

const CUSTOM = "/admin/weekly";
const AUTO = "/admin/weekly?tab=auto";

/* ---------- One-off message ---------- */

async function saveMail(form: FormData) {
  "use server";
  await requireOwner();
  await attempt(CUSTOM, () =>
    prisma.mailout.update({
      where: { id: str(form.get("id")) },
      data: { subject: str(form.get("subject")).slice(0, 140), body: str(form.get("body")).slice(0, 8000) },
    }),
  );
}

async function testMail(form: FormData) {
  "use server";
  const owner = await requireOwner();
  await attempt(CUSTOM, () => sendMailoutTest(prisma, str(form.get("id")), owner.email), "weeklyTestSent");
}

async function sendMail(form: FormData) {
  "use server";
  await requireOwner();
  if (form.get("sure") !== "on") redirect(`${CUSTOM}?err=BAD_INPUT`);
  const audience = form.get("audience") === "ALL" ? "ALL" : "MEMBERS";
  await attempt(CUSTOM, () => sendMailout(prisma, str(form.get("id")), audience), "weeklySent");
}

/** Instead of the next weekly letter: goes by itself on Monday at 10:00. */
async function scheduleMail(form: FormData) {
  "use server";
  await requireOwner();
  const cancel = form.get("cancel") === "1";
  if (!cancel && form.get("sure") !== "on") redirect(`${CUSTOM}?err=BAD_INPUT`);
  const audience = form.get("audience") === "MEMBERS" ? "MEMBERS" : "ALL";
  await attempt(CUSTOM, () => scheduleMailout(prisma, str(form.get("id")), cancel ? null : audience), "saved");
}

async function dropImage(form: FormData) {
  "use server";
  await requireOwner();
  await attempt(CUSTOM, () => removeMailoutImage(prisma, str(form.get("id")), str(form.get("key"))));
}

async function moveImage(form: FormData) {
  "use server";
  await requireOwner();
  await attempt(CUSTOM, () => moveMailoutImage(prisma, str(form.get("id")), str(form.get("key")), form.get("dir") === "up" ? -1 : 1));
}

/* ---------- Automatic weekly letter ---------- */

async function saveWeekly(form: FormData) {
  "use server";
  await requireOwner();
  const wk = str(form.get("week"));
  const fields = {
    title: str(form.get("title")).slice(0, 120),
    body: str(form.get("body")).slice(0, 4000),
    tips: str(form.get("tips")).slice(0, 2000),
    fact: str(form.get("fact")).slice(0, 1500),
  };
  await attempt(`${AUTO}&week=${wk}`, () => prisma.weeklyLetter.upsert({ where: { weekKey: wk }, create: { weekKey: wk, ...fields }, update: fields }));
}

async function testWeekly() {
  "use server";
  const owner = await requireOwner();
  await attempt(AUTO, () => sendWeeklyTest(prisma, owner.email), "weeklyTestSent");
}

async function sendWeeklyNow(form: FormData) {
  "use server";
  await requireOwner();
  if (form.get("sure") !== "on") redirect(`${AUTO}&err=BAD_INPUT`);
  await attempt(AUTO, () => sendWeekly(prisma, new Date(), true), "weeklySent");
}

const FORMAT_HINT = "# наслов · ## поднаслов · **болд** · *курзив* · „- “ на почеток на ред = листа · празен ред = нов пасус · линковите сами се кликаат";

export default async function Weekly({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwner();
  const sp = await searchParams;
  const tab = sp.tab === "auto" ? "auto" : "custom";
  return (
    <>
      <h1>Мејлови до девојките</h1>
      <Flash sp={sp} locale="mk" />
      <nav className="row" style={{ margin: "12px 0 18px" }}>
        <a className={`btn ${tab === "custom" ? "" : "ghost"}`} href={CUSTOM}>✉ Нова порака</a>
        <a className={`btn ${tab === "auto" ? "" : "ghost"}`} href={AUTO}>↻ Неделен билтен (автоматски)</a>
      </nav>
      {tab === "custom" ? <Custom /> : <Auto sp={sp} />}
    </>
  );
}

async function Custom() {
  const now = new Date();
  const [draft, members, all, sent, nextWeek] = await Promise.all([
    mailoutDraft(prisma),
    mailoutRecipients(prisma, "MEMBERS", now).then((x) => x.length),
    mailoutRecipients(prisma, "ALL", now).then((x) => x.length),
    prisma.mailout.findMany({ where: { sentAt: { not: null } }, orderBy: { sentAt: "desc" }, take: 10 }),
    nextWeeklyKey(prisma, now),
  ]);
  const nextMonday = mondayOf(nextWeek);
  const preview = composeMailout(draft);
  const empty = !draft.body.trim() && draft.images.length === 0;
  const hidden = <input type="hidden" name="id" value={draft.id} />;
  return (
    <>
      <p className="meta" style={{ maxWidth: "62ch" }}>
        Твоја порака, кога сакаш: напиши, додади слики, притисни „Зачувај“ и десно ја гледаш точно како ќе стигне. Прво прати тест на себе, па на членките или на сите.
      </p>
      <div className="two" style={{ alignItems: "start" }}>
        <div style={{ display: "grid", gap: 16 }}>
          <form action={saveMail} className="card">
            {hidden}
            <h2>1. Текст</h2>
            <label htmlFor="subject">Наслов (тоа е и насловот на мејлот)</label>
            <input id="subject" name="subject" maxLength={140} defaultValue={draft.subject} placeholder="Нов термин: еден месец тенис 🎾" />
            <label htmlFor="body">Порака</label>
            <textarea id="body" name="body" rows={12} maxLength={8000} defaultValue={draft.body} placeholder={"Здраво девојки!\n\n**Нов термин** за тенис во загреан балон.\n\n- 4 слободни места\n- 40% попуст\n\nПријави се: https://skopjanki.com"} />
            <p className="meta">{FORMAT_HINT}</p>
            <p style={{ marginTop: 12 }}><button className="btn" type="submit">Зачувај и види преглед</button></p>
          </form>
          <section className="card">
            <h2>2. Слики ({draft.images.length}/{MAILOUT_MAX_IMAGES})</h2>
            <p className="meta">Одат под текстот, преку цела ширина, по овој ред. Прво зачувај го текстот.</p>
            <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 10, margin: "10px 0" }}>
              {draft.images.map((k, i, a) => (
                <figure key={k} style={{ margin: 0 }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/site-images/${k}`} alt="" style={{ width: "100%", borderRadius: 8, display: "block" }} />
                  <div className="row" style={{ gap: 4, marginTop: 4 }}>
                    {i > 0 && <form action={moveImage}>{hidden}<input type="hidden" name="key" value={k} /><input type="hidden" name="dir" value="up" /><button className="btn sm ghost" type="submit" aria-label="Нагоре">↑</button></form>}
                    {i < a.length - 1 && <form action={moveImage}>{hidden}<input type="hidden" name="key" value={k} /><input type="hidden" name="dir" value="down" /><button className="btn sm ghost" type="submit" aria-label="Надолу">↓</button></form>}
                    <form action={dropImage}>{hidden}<input type="hidden" name="key" value={k} /><button className="btn sm ghost" type="submit" aria-label="Избриши">✕</button></form>
                  </div>
                </figure>
              ))}
            </div>
            {draft.images.length < MAILOUT_MAX_IMAGES && (
              <ImageUploader endpoint="/api/admin/weekly-image" fields={{ mailoutId: draft.id }} label="+ Додади слика" uploading="Се качува…" failed="Не успеа. Пробај JPG или PNG." />
            )}
          </section>
        </div>
        <div className="card">
          <h2>3. Преглед и праќање</h2>
          <p className="meta">Наслов: <strong>{preview.subject}</strong></p>
          {empty ? (
            <p className="notice">Напиши нешто или додади слика, па притисни „Зачувај“.</p>
          ) : (
            <iframe title="Преглед" srcDoc={preview.html} sandbox="" style={{ width: "100%", height: 640, border: "1px solid var(--line)", borderRadius: 12, background: "#FFF9ED" }} />
          )}
          <form action={testMail} style={{ marginTop: 12 }}>
            {hidden}
            <button className="btn" type="submit" disabled={empty}>Прати тест само на мене</button>
          </form>
          <form action={sendMail} style={{ marginTop: 16, borderTop: "1px solid var(--line)", paddingTop: 12 }}>
            {hidden}
            <label htmlFor="audience">Кому</label>
            <select id="audience" name="audience" defaultValue="MEMBERS" style={{ width: "auto" }}>
              <option value="MEMBERS">Само на членките ({members})</option>
              <option value="ALL">На сите девојки ({all})</option>
            </select>
            <label className="row check" style={{ fontWeight: 400, marginTop: 8 }}><input type="checkbox" name="sure" required /> Да, го проверив тестот, прати</label>
            <button className="btn pink" type="submit" disabled={empty} style={{ marginTop: 8 }}>Прати</button>
          </form>
          <div style={{ marginTop: 16, borderTop: "1px solid var(--line)", paddingTop: 12 }}>
            <h3>Наместо неделниот билтен</h3>
            {draft.replacesWeek ? (
              <form action={scheduleMail}>
                {hidden}
                <input type="hidden" name="cancel" value="1" />
                <p className="notice ok">⏰ Закажана: оди сама во понеделник {mondayOf(draft.replacesWeek)} во 10:00, {draft.audience === "MEMBERS" ? "само на членките" : "на сите девојки"}, наместо неделниот билтен. До тогаш можеш уште да ја менуваш.</p>
                <button className="btn sm ghost" type="submit">Откажи го закажувањето (билтенот пак оди нормално)</button>
              </form>
            ) : (
              <form action={scheduleMail}>
                {hidden}
                <p className="meta">Оваа порака оди сама во понеделник {nextMonday} во 10:00, а автоматскиот неделен билтен таа недела не оди.</p>
                <select name="audience" defaultValue="ALL" style={{ width: "auto" }} aria-label="Кому">
                  <option value="ALL">На сите девојки ({all})</option>
                  <option value="MEMBERS">Само на членките ({members})</option>
                </select>
                <label className="row check" style={{ fontWeight: 400, marginTop: 8 }}><input type="checkbox" name="sure" required /> Да, го проверив тестот</label>
                <button className="btn" type="submit" disabled={empty} style={{ marginTop: 8 }}>⏰ Закажи за понеделник 10:00</button>
              </form>
            )}
          </div>
        </div>
      </div>
      {sent.length > 0 && (
        <section style={{ marginTop: 28 }}>
          <h2>Пратени</h2>
          <table>
            <tbody>
              {sent.map((m) => (
                <tr key={m.id}>
                  <td>{m.sentAt!.toLocaleString("mk-MK", { timeZone: "Europe/Skopje", dateStyle: "short", timeStyle: "short" })}</td>
                  <td>{m.subject || "(без наслов)"}</td>
                  <td>{m.audience === "ALL" ? "сите" : "членки"} · {m.sentCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}

async function Auto({ sp }: { sp: Record<string, string | undefined> }) {
  const now = new Date();
  const thisWeek = weekKey(now);
  const nextWeek = weekKey(new Date(now.getTime() + 7 * DAY));
  const week = sp.week === nextWeek ? nextWeek : thisWeek;
  const asGuest = sp.as === "guest";
  const [letter, preview, recipients, thisLetter] = await Promise.all([
    prisma.weeklyLetter.findUnique({ where: { weekKey: week } }),
    composeWeekly(prisma, "mk", now, !asGuest),
    prisma.user.count({ where: { status: "APPROVED", newsletterOptOut: false } }),
    prisma.weeklyLetter.findUnique({ where: { weekKey: thisWeek } }),
  ]);
  return (
    <>
      <p className="meta" style={{ maxWidth: "62ch" }}>
        Оди сам секој <strong>понеделник во 10:00</strong> до сите ({recipients}): настаните од следните 7 дена. Членките добиваат и совет, факт и мисла ако ги напишеш тука. Во <strong>среда во 10:00</strong> членките добиваат кус потсетник со настаните. Не мора ништо да правиш; ако сакаш, дополни ги полињата пред понеделник.
      </p>
      <nav className="row" style={{ marginBottom: 12 }}>
        <a className={`btn sm ${week === thisWeek ? "" : "ghost"}`} href={AUTO}>Оваа недела ({thisWeek})</a>
        <a className={`btn sm ${week === nextWeek ? "" : "ghost"}`} href={`${AUTO}&week=${nextWeek}`}>Следна недела ({nextWeek})</a>
      </nav>
      <div className="two" style={{ alignItems: "start" }}>
        <form action={saveWeekly} className="card">
          <input type="hidden" name="week" value={week} />
          <h2>Додатоци (по желба)</h2>
          {letter?.sentAt && <p className="notice">Пратен {letter.sentAt.toLocaleString("mk-MK", { timeZone: "Europe/Skopje" })} на {letter.sentCount} девојки.</p>}
          <label htmlFor="title">Наслов на неделата (и насловот на мејлот)</label>
          <input id="title" name="title" maxLength={120} defaultValue={letter?.title ?? ""} placeholder="Зошто е во ред да кажеш „не“" />
          <label htmlFor="tips">Совет на неделата (еден по ред, само за членки)</label>
          <textarea id="tips" name="tips" rows={4} maxLength={2000} defaultValue={letter?.tips ?? ""} placeholder={"Пиј вода пред тенис, не за време.\nЗа падел носи патики со добар грип."} />
          <label htmlFor="fact">Интересен факт (само за членки)</label>
          <textarea id="fact" name="fact" rows={3} maxLength={1500} defaultValue={letter?.fact ?? ""} placeholder="30 минути тенис согорува колку 45 минути брзо одење." />
          <label htmlFor="body">Мисла на неделата (само за членки)</label>
          <textarea id="body" name="body" rows={8} maxLength={4000} defaultValue={letter?.body ?? ""} placeholder="Неколку реченици, прашање за размислување, книга, цитат…" />
          <p className="meta">{FORMAT_HINT}</p>
          <p style={{ marginTop: 12 }}><button className="btn" type="submit">Зачувај</button></p>
        </form>
        <div className="card">
          <h2>Преглед на билтенот</h2>
          <nav className="row" style={{ margin: "10px 0" }}>
            <a className={`btn sm ${asGuest ? "ghost" : ""}`} href={`${AUTO}&week=${week}`}>Како членка</a>
            <a className={`btn sm ${asGuest ? "" : "ghost"}`} href={`${AUTO}&week=${week}&as=guest`}>Како нечленка</a>
          </nav>
          <p className="meta">Наслов: <strong>{preview.subject}</strong></p>
          <iframe title="Преглед на билтенот" srcDoc={preview.html} sandbox="" style={{ width: "100%", height: 640, border: "1px solid var(--line)", borderRadius: 12, background: "#FFF9ED" }} />
          <form action={testWeekly} style={{ marginTop: 12 }}>
            <button className="btn" type="submit">Прати тест на билтенот на мене</button>
          </form>
          <details style={{ marginTop: 14 }}>
            <summary className="meta">Прати го веднаш, пред понеделник</summary>
            <form action={sendWeeklyNow} style={{ marginTop: 8 }}>
              <label className="row check" style={{ fontWeight: 400 }}><input type="checkbox" name="sure" required /> Да, прати на сите {recipients}{thisLetter?.sentAt ? " (повторно)" : ""}</label>
              <button className="btn pink" type="submit" style={{ marginTop: 8 }}>Прати сега</button>
            </form>
          </details>
        </div>
      </div>
    </>
  );
}

/** "2026-W53" → the date of that Monday, e.g. 28.12. */
function mondayOf(week: string) {
  const [y, w] = week.split("-W").map(Number);
  const jan4 = new Date(Date.UTC(y, 0, 4));
  const monday = new Date(jan4.getTime() + ((w - 1) * 7 - ((jan4.getUTCDay() + 6) % 7)) * 86400_000);
  return `${monday.getUTCDate()}.${monday.getUTCMonth() + 1}.`;
}
