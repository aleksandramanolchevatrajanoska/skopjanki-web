import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { getT } from "@/lib/i18n";
import { isMembersOnly } from "@/lib/membership";
import { agendaRow, fmtPrice, isFree, loadEventCards, posterUrl, samePrice } from "@/lib/views";
import { formatDateTime } from "@/lib/time";

/**
 * What someone who is not in the club yet sees when an event link is shared with her:
 * the event itself, and a way in (sign up, or sign in) when she wants to join.
 */
export async function EventPreview({ id, pending }: { id: string; pending: boolean }) {
  const { t, locale } = await getT();
  const [e] = await loadEventCards({ id, status: "APPROVED" }, null);
  if (!e) notFound();
  const poster = await prisma.eventPoster.findUnique({ where: { eventId: id }, select: { updatedAt: true } });
  const img = poster ? posterUrl(e.id, poster.updatedAt) : e.imageUrl ?? e.cover ?? null;
  const ownPlace = e.place?.trim() || null;
  const place = ownPlace ?? [e.partner?.name, e.partner?.address].filter(Boolean).join(", ");
  const agenda = Array.isArray(e.agenda) ? (e.agenda as [string, string][]) : [];
  const next = encodeURIComponent(`/app/events/${e.id}`);
  const past = e.startsAt < new Date();
  return (
    <article className="event-page" style={{ maxWidth: 760, margin: "0 auto" }}>
      <header className="ev-head">
        <div>
          <span className={`tag ${e.kind === "FUSION" ? "p" : e.workshop ? "c" : ""}`}>{e.workshop ? t.workshopTag : t.kinds[e.kind]}</span>
          {e.sport && <span className="tag c">{e.sport} · {e.level ? t.levels[e.level] ?? e.level : t.allLevels}</span>}
          {isMembersOnly(e) && <span className="tag cap">♛ {t.membersOnlyTag}</span>}
        </div>
        <h1>{e.title}</h1>
        {e.tagline && <p className="tagline">{e.tagline}</p>}
      </header>

      {img && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={img} alt={`${e.title} poster`} style={{ width: "100%", borderRadius: 8, display: "block", margin: "12px 0" }} />
      )}

      <div className="card stack" style={{ marginTop: 12 }}>
        <p style={{ margin: 0 }}>◷ {formatDateTime(e.startsAt, locale)}</p>
        <p style={{ margin: 0 }}>⌖ {place || t.placeTba}</p>
        {e.kind !== "FUSION" && <p className="meta" style={{ margin: 0 }}>{e.confirmed} / {e.maxSpots} {t.going}</p>}
        {e.range && e.hidePrice ? (
          <p className="meta" style={{ margin: 0 }}>{t.pricePrivate}</p>
        ) : e.range ? (
          <p style={{ margin: 0 }}>
            {isFree(e.range) ? <strong>{t.freeEvent}</strong> : samePrice(e.range) ? <><strong>{fmtPrice(e.range.member, t.freeWord)}</strong> {t.perGirl}</> : <>{t.nonMember}: <strong>{fmtPrice(e.range.nonMember, t.freeWord)}</strong> · ♛ {t.member}: <strong>{fmtPrice(e.range.member, t.freeWord)}</strong></>}
          </p>
        ) : e.kind === "FUSION" ? null : (
          <p className="meta" style={{ margin: 0 }}>{t.priceSoon}</p>
        )}
        {e.range && !e.hidePrice && e.range.canDrop && (
          <p className="meta" style={{ margin: 0 }}>{t.priceCanDrop.charAt(0).toUpperCase() + t.priceCanDrop.slice(1)}.</p>
        )}
      </div>

      {e.description && <p className="ev-desc" style={{ marginTop: 16 }}>{e.description}</p>}
      {agenda.length > 0 && (
        <ul className="agenda">{agenda.map(agendaRow).map(([time, label], i) => <li key={i}>{time && <strong>{time}</strong>} {label}</li>)}</ul>
      )}

      {!past && (
        <div className="notice" style={{ marginTop: 18, borderLeft: "4px solid var(--pink)" }}>
          {pending ? (
            <p style={{ margin: 0 }}>{t.previewPending}</p>
          ) : (
            <>
              <p style={{ margin: 0 }}><strong>{t.previewJoinTitle}</strong> {t.previewJoinText}</p>
              <p className="row" style={{ margin: "12px 0 0", flexWrap: "wrap" }}>
                <a className="btn pink" href={`/join?next=${next}`}>{t.previewJoin}</a>
                <a className="btn ghost" href={`/login?next=${next}`}>{t.previewSignIn}</a>
              </p>
            </>
          )}
        </div>
      )}
    </article>
  );
}
