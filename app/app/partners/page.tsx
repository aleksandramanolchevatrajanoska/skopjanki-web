import { requireApproved } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getT } from "@/lib/i18n";
import { isMember } from "@/lib/membership";
import { PartnerCard } from "@/components/PartnerCard";
import { redirect } from "next/navigation";
import { str } from "@/lib/act";
import { appUrl, sendMail } from "@/lib/email";
import { ownerEmailsFromDb } from "@/lib/services/common";
import { Flash } from "@/components/Flash";

/** Any girl in the club suggests a place she would like as a partner; the organiser gets an email. */
async function suggest(form: FormData) {
  "use server";
  const user = await requireApproved();
  const name = str(form.get("name")).slice(0, 120);
  const link = str(form.get("link")).slice(0, 200);
  const why = str(form.get("why")).slice(0, 500);
  if (!name || !link) redirect("/app/partners?err=BAD_INPUT#predlozi");
  await sendMail({
    to: await ownerEmailsFromDb(prisma),
    subject: `Предлог за партнер: ${name}`,
    text: `${user.name} (${user.email}${isMember(user) ? ", членка ♛" : ""}) предлага партнер:\n\n${name}\n${link}${why ? `\n\nЗошто: ${why}` : ""}\n\nПартнери: ${appUrl("/admin/partners")}`,
  });
  redirect("/app/partners?ok=partnerSuggested#predlozi");
}

export default async function Partners({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireApproved();
  const { t, locale } = await getT(user.locale);
  const member = isMember(user);
  const partners = await prisma.partner.findMany({ where: { active: true }, orderBy: { name: "asc" }, include: { logo: { select: { updatedAt: true } } } });
  return (
    <>
      <div className="between">
        <div><h1>{t.partners}</h1><p className="meta">{t.partnersIntro}</p><p className="notice" style={{ marginTop: 12 }}>💬 {t.discountHelp.split("@skopjankii")[0]}<a href="https://instagram.com/skopjankii" target="_blank" rel="noopener noreferrer">@skopjankii</a>{t.discountHelp.split("@skopjankii")[1]}</p></div>
        {!member && <a className="btn pink sm" href="/app/membership">{t.becomeMember}</a>}
      </div>
      <div className="grid">{partners.map((p) => <PartnerCard key={p.id} p={p} locale={locale} member={member} />)}</div>
      {partners.length === 0 && <p className="meta">–</p>}

      <section id="predlozi" className="card" style={{ marginTop: 32, maxWidth: 640 }}>
        <h2 style={{ marginTop: 0 }}>💡 {t.suggestPartnerTitle}</h2>
        <p className="meta">{t.suggestPartnerText}</p>
        <Flash sp={sp} locale={locale} />
        <form action={suggest}>
          <label htmlFor="sp-name">{t.suggestPartnerName} *</label>
          <input id="sp-name" name="name" required maxLength={120} />
          <label htmlFor="sp-link">{t.suggestPartnerLink} *</label>
          <input id="sp-link" name="link" required maxLength={200} placeholder="https:// или @" />
          <label htmlFor="sp-why">{t.suggestPartnerWhy}</label>
          <input id="sp-why" name="why" maxLength={500} />
          <p style={{ marginTop: 12 }}><button className="btn pink" type="submit">{t.suggestPartnerSend}</button></p>
        </form>
      </section>
    </>
  );
}
