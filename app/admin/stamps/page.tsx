import { requireOwner } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { stampPeriod, STAMPS_FOR_SURPRISE } from "@/lib/services/club";
import { formatDateTime } from "@/lib/time";

/** Every girl's stamps this month (or a month back): who has 3 and is due her surprise. */
export default async function AdminStamps({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwner();
  const sp = await searchParams;
  const back = Math.min(12, Math.max(0, Number(sp.back) || 0));
  const now = new Date();
  const { from, to } = stampPeriod(null, now, back);
  // The same rule as her stamp card: past events she was on the list for (not marked absent), or captained.
  const events = await prisma.event.findMany({
    where: { status: { not: "CANCELLED" }, startsAt: { gte: from, lt: to < now ? to : now } },
    select: {
      id: true, title: true, startsAt: true, captainId: true,
      reservations: { where: { status: "CONFIRMED", OR: [{ attended: null }, { attended: true }] }, select: { userId: true } },
    },
    orderBy: { startsAt: "asc" },
  });
  const byGirl = new Map<string, { id: string; title: string; startsAt: Date }[]>();
  for (const e of events) {
    const ids = new Set(e.reservations.map((r) => r.userId));
    if (e.captainId) ids.add(e.captainId);
    for (const id of ids) byGirl.set(id, [...(byGirl.get(id) ?? []), e]);
  }
  const users = await prisma.user.findMany({
    where: { id: { in: [...byGirl.keys()] }, isOwner: false },
    select: { id: true, name: true, email: true, phone: true, instagram: true },
  });
  const rows = users
    .map((u) => ({ u, events: byGirl.get(u.id)! }))
    .sort((a, b) => b.events.length - a.events.length || a.u.name.localeCompare(b.u.name));
  const winners = rows.filter((r) => r.events.length >= STAMPS_FOR_SURPRISE).length;
  const last = new Date(to.getTime() - 1);

  return (
    <>
      <div className="between">
        <h1>Печатчиња</h1>
        <p className="row">
          <a className={`btn sm ${back === 0 ? "" : "ghost"}`} href="/admin/stamps">Овој месец</a>
          <a className={`btn sm ${back === 1 ? "" : "ghost"}`} href="/admin/stamps?back=1">Минатиот месец</a>
          {back >= 1 && <a className="btn sm ghost" href={`/admin/stamps?back=${back + 1}`}>← уште назад</a>}
        </p>
      </div>
      <p className="meta">
        {formatDateTime(from, "mk")} – {formatDateTime(last, "mk")} · се бројат поминати настани каде била на листата (не е означена дека не дошла) или била капитенка.
      </p>
      <p className="notice">🎁 Со {STAMPS_FOR_SURPRISE}+ печатчиња (изненадување): <strong>{winners}</strong> · вкупно со барем едно: {rows.length}</p>
      {rows.length === 0 ? <p className="meta">Уште нема печатчиња за овој период.</p> : (
        <table>
          <thead><tr><th>Девојка</th><th>Печати</th><th>Настани</th></tr></thead>
          <tbody>
            {rows.map(({ u, events: ev }) => (
              <tr key={u.id} style={ev.length >= STAMPS_FOR_SURPRISE ? { background: "var(--pink-soft, #fde7ef)" } : undefined}>
                <td>{ev.length >= STAMPS_FOR_SURPRISE ? "🎁 " : ""}<strong>{u.name}</strong><div className="meta">{u.phone ?? u.email}{u.instagram ? ` · @${u.instagram.replace(/^@/, "")}` : ""}</div></td>
                <td><strong>{ev.length}</strong> / {STAMPS_FOR_SURPRISE}</td>
                <td className="meta">{ev.map((e) => `${e.title} (${e.startsAt.toLocaleDateString("mk-MK", { timeZone: "Europe/Skopje" })})`).join(" · ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
