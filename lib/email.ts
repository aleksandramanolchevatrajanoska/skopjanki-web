import { prisma } from "./db";

export type Mail = { to: string | string[]; subject: string; text: string; html?: string };

/**
 * Sends through Resend when RESEND_API_KEY is set; otherwise logs (development / tests).
 * Every message is also stored in EmailLog so the owner can see what went out.
 */
export async function sendMail(mail: Mail): Promise<void> {
  const to = (Array.isArray(mail.to) ? mail.to : [mail.to]).filter(Boolean);
  if (to.length === 0) return;
  const key = process.env.RESEND_API_KEY;
  let sent = false;
  if (key) {
    const one = (address: string) => ({
      from: process.env.EMAIL_FROM ?? "Skopjanki <hello@skopjanki.mk>",
      to: [address],
      subject: mail.subject,
      text: mail.text,
      ...(mail.html ? { html: mail.html } : {}),
    });
    try {
      // Every girl gets her own copy, so nobody sees the others' email addresses.
      // Several recipients go out through Resend's batch endpoint, at most 100 per request.
      sent = true;
      for (let i = 0; i < to.length; i += 100) {
        const chunk = to.slice(i, i + 100);
        const res = await fetch(chunk.length === 1 ? "https://api.resend.com/emails" : "https://api.resend.com/emails/batch", {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify(chunk.length === 1 ? one(chunk[0]) : chunk.map(one)),
        });
        if (!res.ok) {
          sent = false;
          console.error("Email failed", res.status, await res.text());
        }
      }
    } catch (e) {
      sent = false;
      console.error("Email failed", e);
    }
  }
  // Without a key, or when sending failed, print the message to the server logs (Vercel → Logs)
  // so the organiser can still find a sign-in link.
  if (!sent && process.env.NODE_ENV !== "test") {
    console.log(`\n[email${key ? " NOT SENT" : ""}] to=${to.join(",")}\nsubject: ${mail.subject}\n${mail.text}\n`);
  }
  await prisma.emailLog.create({ data: { to: to.join(","), subject: mail.subject, body: mail.text, sent } });
}

export function appUrl(path = "") {
  // Production links always use the real domain, so the sign-in cookie and shared links live on the same site.
  const base = process.env.VERCEL_ENV === "production" ? "https://skopjanki.com" : process.env.APP_URL ?? "http://localhost:3000";
  return base.replace(/\/$/, "") + path;
}
