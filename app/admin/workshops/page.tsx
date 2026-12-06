import { revalidatePath } from "next/cache";
import { requireOwner } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { int } from "@/lib/act";
import { formatDateTime } from "@/lib/time";
import { markCommissionPaid, setWorkshopShare, workshopCommission } from "@/lib/services/workshops";
import { SaveButton } from "@/components/AdminPartnerButtons";

async function savePct(form: FormData) {
  "use server";
  await requireOwner();
  await setWorkshopShare(prisma, String(form.get("id")), int(form.get("pct")) ?? 0);
  revalidatePath("/admin/workshops");
}

async function paid(form: FormData) {
  "use server";
  await requireOwner();
  await markCommissionPaid(prisma, String(form.get("id")), form.get("paid") === "1");
  revalidatePath("/admin/workshops");
}

export default async function WorkshopsAdmin() {
  const [events] = await Promise.all([
    prisma.event.findMany({ where: { workshop: true }, include: { captain: { select: { name: true } } }, orderBy: { startsAt: "desc" }, take: 60 }),
  ]);
  const rows = await Promise.all(events.map(async (e) => ({ e, m: await workshopCommission(prisma, e.id) })));
  const open = rows.filter((r) => r.m && r.m.final && !r.m.paidAt).reduce((s, r) => s + (r.m?.owed ?? 0), 0);
  return (
    <>
      <h1>Workshops by members</h1>
      <p className="meta" style={{ maxWidth: "64ch" }}>
        Членките предлагаат работилници преку „Предложи план“ → „Работилница или сесија што ја водам јас“. Таа ја поставува цената и ги собира парите.
        Како што ги делиме обврските, така го делиме и прометот: ако Скопјанки не е вклучена во организацијата, не зема ништо (0%).
        Само ако помагате во организацијата, внеси дел за Скопјанки кај таа работилница.
      </p>
      <p style={{ marginTop: 16 }}>Still to collect (finished workshops): <strong>{open} MKD</strong></p>
      {rows.length === 0 ? (
        <p className="meta">No workshops yet.</p>
      ) : (
        <table style={{ marginTop: 8 }}>
          <tbody>
            {rows.map(({ e, m }) => (
              <tr key={e.id}>
                <td><a href={`/app/events/${e.id}`}>{e.title}</a><br /><span className="meta">{formatDateTime(e.startsAt, "en")} · {e.captain?.name ?? "–"} · {e.status.toLowerCase()}</span></td>
                <td className="meta">{m ? `${m.girls} girls · ${m.collected} MKD` : "–"}</td>
                <td>
                  <strong>{m ? `${m.owed} MKD` : "–"}</strong>{m && !m.final && m.owed > 0 && <span className="meta"> estimate</span>}
                  <form action={savePct} className="row" style={{ gap: 6, marginTop: 4, alignItems: "center" }}>
                    <input type="hidden" name="id" value={e.id} />
                    <input name="pct" type="number" min={0} max={100} defaultValue={e.commissionPct ?? 0} style={{ width: 70 }} aria-label="Skopjanki share %" />
                    <span className="meta">%</span>
                    <SaveButton label="Save" />
                  </form>
                </td>
                <td>
                  {m && m.final && m.owed > 0 && (
                    <form action={paid}>
                      <input type="hidden" name="id" value={e.id} />
                      <input type="hidden" name="paid" value={m.paidAt ? "0" : "1"} />
                      <button className={`btn sm ${m.paidAt ? "ghost" : "pink"}`} type="submit">{m.paidAt ? "Paid ✓" : "Mark paid"}</button>
                    </form>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
