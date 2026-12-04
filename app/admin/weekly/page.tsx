import { requireOwner } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { attempt, str } from "@/lib/act";
import { DAY, weekKey } from "@/lib/time";
import { composeWeekly, moveWeeklyImage, removeWeeklyImage, sendWeekly, sendWeeklyTest, WEEKLY_MAX_IMAGES } from "@/lib/services/weekly";
import { ImageUploader } from "@/components/Interactive";
import { redirect } from "next/navigation";
import { Flash } from "@/components/Flash";

async function save(form: FormData) {
  "use server";
  await requireOwner();
  const wk = str(form.get("week"));
  const fields = {
    title: str(form.get("title")).slice(0, 120),
    intro: str(form.get("intro")).slice(0, 6000),
    body: str(form.get("body")).slice(0, 4000),
    tips: str(form.get("tips")).slice(0, 2000),
    fact: str(form.get("fact")).slice(0, 1500),
    extrasMembersOnly: form.get("extrasMembersOnly") === "on",
  };
  await attempt(`/admin/weekly?week=${wk}`, () =>
    prisma.weeklyLetter.upsert({ where: { weekKey: wk }, create: { weekKey: wk, ...fields }, update: fields }),
  );
}

async function dropImage(form: FormData) {
  "use server";
  await requireOwner();
  const wk = str(form.get("week"));
  await attempt(`/admin/weekly?week=${wk}`, () => removeWeeklyImage(prisma, wk, str(form.get("key"))));
}

async function moveImage(form: FormData) {
  "use server";
  await requireOwner();
  const wk = str(form.get("week"));
  await attempt(`/admin/weekly?week=${wk}`, () => moveWeeklyImage(prisma, wk, str(form.get("key")), form.get("dir") === "up" ? -1 : 1));
}

async function sendMembers(form: FormData) {
  "use server";
  await requireOwner();
  if (form.get("sureMembers") !== "on") redirect("/admin/weekly?err=BAD_INPUT");
  await attempt("/admin/weekly", () => sendWeekly(prisma, new Date(), true, true), "weeklySent");
}

async function sendNow(form: FormData) {
  "use server";
  await requireOwner();
  if (form.get("sure") !== "on") redirect("/admin/weekly?err=BAD_INPUT");
  await attempt("/admin/weekly", () => sendWeekly(prisma, new Date(), true), "weeklySent");
}

async function sendTest() {
  "use server";
  const owner = await requireOwner();
  await attempt("/admin/weekly", () => sendWeeklyTest(prisma, owner.email), "weeklyTestSent");
}

export default async function Weekly({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const now = new Date();
  const thisWeek = weekKey(now);
  const nextWeek = weekKey(new Date(now.getTime() + 7 * DAY));
  const week = sp.week === nextWeek ? nextWeek : thisWeek;
  const [letter, preview, recipients, members, history] = await Promise.all([
    prisma.weeklyLetter.findUnique({ where: { weekKey: week } }),
    composeWeekly(prisma, "mk", now, sp.as !== "guest"),
    prisma.user.count({ where: { status: "APPROVED", newsletterOptOut: false } }),
    prisma.user.count({ where: { status: "APPROVED", newsletterOptOut: false, OR: [{ isOwner: true }, { memberUntil: { gt: now } }] } }),
    prisma.weeklyLetter.findMany({ where: { sentAt: { not: null } }, orderBy: { weekKey: "desc" }, take: 8 }),
  ]);
  const thisLetter = await prisma.weeklyLetter.findUnique({ where: { weekKey: thisWeek } });
  return (
    <>
      <h1>Weekly letter</h1>
      <p className="meta" style={{ maxWidth: "62ch" }}>
        It goes by itself every Monday at 10:00 (Skopje) to every approved girl who did not switch it off ({recipients} now), so write it before then; you can also send it earlier with the button. On Wednesday at 10:00 members get a short reminder with the plans of the next 7 days. Everyone gets the plans of the next 7 days (added by themselves). Members also get the tip of the week, the interesting fact and the thought of the week; the others get a line inviting them to become members.
      </p>
      <Flash sp={sp} locale="en" />

      <nav className="row" style={{ marginTop: 12 }}>
        <a className={`btn sm ${week === thisWeek ? "" : "ghost"}`} href="/admin/weekly">This week ({thisWeek})</a>
        <a className={`btn sm ${week === nextWeek ? "" : "ghost"}`} href={`/admin/weekly?week=${nextWeek}`}>Next week ({nextWeek})</a>
      </nav>

      <div className="two" style={{ alignItems: "start", marginTop: 16 }}>
        <div style={{ display: "grid", gap: 16 }}>
        <form action={save} className="card">
          <input type="hidden" name="week" value={week} />
          <h2>This week's letter</h2>
          {letter?.sentAt && <p className="notice">Already sent on {letter.sentAt.toLocaleString("en-GB", { timeZone: "Europe/Skopje" })} to {letter.sentCount} girls.</p>}
          <label htmlFor="title">Title (also the email subject)</label>
          <input id="title" name="title" maxLength={120} defaultValue={letter?.title ?? ""} placeholder="Зошто е во ред да кажеш „не“" />
          <label htmlFor="intro">Your message (at the top, under „Здраво“)</label>
          <textarea id="intro" name="intro" rows={8} maxLength={6000} defaultValue={letter?.intro ?? ""} placeholder={"# Голем наслов\n## Помал наслов\n\n**болд** и *курзив*\n\n- точка една\n- точка две\n\nЛинк: https://skopjanki.com"} />
          <p className="meta"># наслов · ## поднаслов · **болд** · *курзив* · „- “ за листа · празен ред = нов пасус · линковите сами се кликаат. Истото важи и за полињата подолу.</p>
          <label className="row check" style={{ fontWeight: 400, marginTop: 8 }}>
            <input type="checkbox" name="extrasMembersOnly" defaultChecked={Boolean(letter?.extrasMembersOnly)} /> Message and pictures for members only
          </label>
          <label htmlFor="tips">Tip of the week (one per line, members only)</label>
          <textarea id="tips" name="tips" rows={4} maxLength={2000} defaultValue={letter?.tips ?? ""} placeholder={"Пиј вода пред тенис, не за време.\nНова книга: …\nЗа падел носи патики со добар грип."} />
          <label htmlFor="fact">Interesting fact (members only)</label>
          <textarea id="fact" name="fact" rows={3} maxLength={1500} defaultValue={letter?.fact ?? ""} placeholder="Пр. 30 минути тенис согорува колку 45 минути брзо одење." />
          <label htmlFor="body">Thought of the week (members only)</label>
          <textarea id="body" name="body" rows={10} maxLength={4000} defaultValue={letter?.body ?? ""} placeholder="Неколку реченици, прашање за размислување, книга, цитат…" />
          <p style={{ marginTop: 12 }}><button className="btn" type="submit">Save</button></p>
        </form>
        <section className="card">
          <h2>Pictures ({letter?.images.length ?? 0}/{WEEKLY_MAX_IMAGES})</h2>
          <p className="meta">They go under your message, full width, in this order. Posters, event photos, anything. Save the text first.</p>
          <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 10, margin: "10px 0" }}>
            {(letter?.images ?? []).map((k, i, all) => (
              <figure key={k} style={{ margin: 0 }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/site-images/${k}`} alt="" style={{ width: "100%", borderRadius: 8, display: "block" }} />
                <div className="row" style={{ gap: 4, marginTop: 4 }}>
                  {i > 0 && <form action={moveImage}><input type="hidden" name="week" value={week} /><input type="hidden" name="key" value={k} /><input type="hidden" name="dir" value="up" /><button className="btn sm ghost" type="submit" aria-label="Move up">↑</button></form>}
                  {i < all.length - 1 && <form action={moveImage}><input type="hidden" name="week" value={week} /><input type="hidden" name="key" value={k} /><input type="hidden" name="dir" value="down" /><button className="btn sm ghost" type="submit" aria-label="Move down">↓</button></form>}
                  <form action={dropImage}><input type="hidden" name="week" value={week} /><input type="hidden" name="key" value={k} /><button className="btn sm ghost" type="submit">✕</button></form>
                </div>
              </figure>
            ))}
          </div>
          {(letter?.images.length ?? 0) < WEEKLY_MAX_IMAGES && (
            <ImageUploader endpoint="/api/admin/weekly-image" fields={{ week }} label="+ Add a picture" uploading="Uploading…" failed="Upload failed. Try a JPG or PNG image." />
          )}
        </section>
        </div>
        <div className="card">
          <h2>Preview (this week, Macedonian)</h2>
          <nav className="row" style={{ margin: "10px 0" }}>
            <a className={`btn sm ${sp.as !== "guest" ? "" : "ghost"}`} href={`/admin/weekly?week=${week}`}>As a member</a>
            <a className={`btn sm ${sp.as === "guest" ? "" : "ghost"}`} href={`/admin/weekly?week=${week}&as=guest`}>As a non-member</a>
          </nav>
          <p className="meta">Subject: <strong>{preview.subject}</strong></p>
          <iframe title="Weekly letter preview" srcDoc={preview.html} sandbox="" style={{ width: "100%", height: 720, border: "1px solid var(--line)", borderRadius: 12, background: "#FFF9ED" }} />
          <form action={sendTest} style={{ marginTop: 12 }}>
            <button className="btn" type="submit">Send a test to me only</button>
          </form>
          <form action={sendNow} style={{ marginTop: 12 }}>
            <label className="row check" style={{ fontWeight: 400 }}><input type="checkbox" name="sure" required /> Yes, send it to all {recipients} girls{thisLetter?.sentAt ? " (again)" : ""}</label>
            <button className="btn pink" type="submit" style={{ marginTop: 8 }}>{thisLetter?.sentAt ? "Send again" : "Send"} to {recipients} girls</button>
          </form>
          <form action={sendMembers} style={{ marginTop: 12 }}>
            <label className="row check" style={{ fontWeight: 400 }}><input type="checkbox" name="sureMembers" required /> Yes, send it to the {members} members only</label>
            <button className="btn" type="submit" style={{ marginTop: 8 }}>Send to {members} members only</button>
          </form>
        </div>
      </div>

      {history.length > 0 && (
        <section style={{ marginTop: 28 }}>
          <h2>Sent</h2>
          <table>
            <tbody>
              {history.map((h) => (
                <tr key={h.weekKey}><td>{h.weekKey}</td><td>{h.title || "(events only)"}</td><td>{h.sentCount} girls</td></tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
