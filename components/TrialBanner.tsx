import { dicts, type Locale } from "@/lib/i18n";
import { isMember, TRIAL_EVENTS } from "@/lib/membership";
import { prisma } from "@/lib/db";
import { trialEventsUsed } from "@/lib/services/common";

/** For a girl who is not a member yet: how many of her 4 free events are left, or that they are used. */
export async function TrialBanner({ user, locale }: { user: { id: string; memberUntil: Date | null; isOwner: boolean }; locale: Locale }) {
  if (isMember(user)) return null;
  const t = dicts[locale];
  const left = Math.max(0, TRIAL_EVENTS - (await trialEventsUsed(prisma, user.id)));
  return (
    <div className={`notice trial${left > 0 ? "" : " over"}`} role="status">
      <span>{left > 0 ? t.trialLeft.replace("{n}", String(left)) : t.trialOver}</span>{" "}
      <a className="btn sm pink" href="/app/membership">{t.becomeMember}</a>
    </div>
  );
}
