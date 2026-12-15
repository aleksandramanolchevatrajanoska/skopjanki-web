import { isMembersOnly } from "@/lib/membership";
import { canHaveCaptain } from "@/lib/pricing";
import type { EventCard } from "@/lib/views";
import { fmtPrice, isFree, samePrice } from "@/lib/views";
import { dicts, type Locale } from "@/lib/i18n";
import { formatDateTime } from "@/lib/time";

export function EventCardView({ e, locale, member }: { e: EventCard; locale: Locale; member: boolean }) {
  const t = dicts[locale];
  const pct = Math.min(100, Math.round((e.confirmed / Math.max(1, e.maxSpots)) * 100));
  const past = e.startsAt < new Date();
  return (
    <a href={`/app/events/${e.id}`} className="card" style={{ textDecoration: "none", display: "block" }}>
      {e.cover ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={e.cover} alt={`${e.title} poster`} className={`evimg ${e.kind === "FUSION" ? "" : "wide"}`} loading="lazy" />
      ) : (
        <div className={`evimg evcover ${e.kind === "FUSION" ? "fusion" : "wide"}`} aria-hidden="true">
          <span>{e.kind === "FUSION" ? "Fusion" : e.sport ?? t.kinds[e.kind]}</span>
          <strong>{e.title}</strong>
        </div>
      )}
      <div className="between">
        <span>
          <span className={`tag ${e.kind === "FUSION" ? "p" : e.kind === "SPECIAL" || e.workshop ? "c" : ""}`}>{e.workshop ? t.workshopTag : t.kinds[e.kind]}</span>
          {e.sport && <span className="tag c">{e.sport}{e.level ? ` · ${t.levels[e.level] ?? e.level}` : ""}</span>}
          {e.vibe && <span className="tag">{t.vibes[e.vibe]}</span>}
          {e.example && <span className="tag">{t.exampleTag}</span>}
          {!past && isMembersOnly(e) && <span className="tag cap">♛ {t.membersOnlyTag}</span>}
          {!past && !isMembersOnly(e) && e.earlyUntil && new Date() < e.earlyUntil && <span className="tag cap">♛ {t.membersFirstTag}</span>}
          {!past && e.status === "APPROVED" && canHaveCaptain(e) && !e.captainId && <span className="tag cap">{t.needsCaptain}</span>}
          {e.status === "PENDING" && <span className="tag">{t.pendingApproval}</span>}
          {e.status === "CANCELLED" && <span className="tag">✕</span>}
        </span>
        {e.mine && <span className="tag p">{e.mine.status === "WAITLIST" ? t.waitlist : t.you}</span>}
      </div>
      <h3 style={{ marginTop: 8 }}>{e.title}</h3>
      {e.tagline && <p style={{ margin: 0 }}>{e.tagline}</p>}
      <p className="meta">{formatDateTime(e.startsAt, locale)}{e.place ? ` · ${e.place}` : e.partner ? ` · ${e.partner.name}` : e.business ? ` · ${e.business.name}` : past ? "" : ` · ${t.placeTba}`}</p>
      {!past && !e.pickWaitlist && <div className="bar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></div>}
      {!past && !e.pickWaitlist && e.kind === "FUSION" && e.confirmed >= e.maxSpots && <p className="meta">{t.fusionFull}</p>}
      {!past && !e.pickWaitlist && e.kind !== "FUSION" && <p className="meta">{e.confirmed} / {e.maxSpots} {t.going}{e.waiting ? ` · ${e.waiting} ${t.waitlist}` : ""}</p>}
      {!e.range && !past && e.status === "APPROVED" && e.kind !== "FUSION" && <p className="meta" style={{ marginTop: 6 }}>{t.priceSoon}</p>}
      {e.range && e.hidePrice && !e.mine && <p className="meta" style={{ marginTop: 6 }}>{t.pricePrivate}</p>}
      {e.range && !(e.hidePrice && !e.mine) && (
        <p style={{ marginTop: 6 }}>
          {isFree(e.range) ? (
            <strong>{t.freeEvent}</strong>
          ) : (
            <>
              <strong>{fmtPrice(member ? e.range.member : e.range.nonMember, t.freeWord)}</strong>{" "}
              <span className="meta">{e.range.canDrop ? `${t.perGirl} · ${t.priceCanDrop}` : samePrice(e.range) ? t.perGirl : <>{member ? t.member : t.nonMember}{!member ? ` · ${t.member}: ${fmtPrice(e.range.member, t.freeWord)}` : ""}</>}</span>
            </>
          )}
        </p>
      )}
    </a>
  );
}
