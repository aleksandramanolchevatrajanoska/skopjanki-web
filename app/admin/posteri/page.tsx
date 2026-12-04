import { requireOwner } from "@/lib/auth";

export const metadata = { title: "Постери · Skopjanki", robots: { index: false } };

const POSTERS = [
  ["01_game-on", "Game on, girls"],
  ["02_how", "Од идеја до реализација"],
  ["03_mood", "Избери расположение"],
  ["04_why-member", "Што добиваш како членка"],
  ["05_member-vs", "Членка или не?"],
  ["06_discounts", "Партнери и попусти"],
  ["07_biz-list", "Бизнисите на членките"],
  ["08_businesses", "Мали бизниси на членките"],
  ["09_stamps", "Печатчиња и поени"],
  ["10_membership", "Членарина"],
  ["11_captain", "Капитенка"],
  ["12_platform", "Што има на платформата"],
  ["13_tenis-mesec", "Еден месец тенис · Pointer"],
] as const;

/** Posters made only in Macedonian: the English tab shows the Macedonian one. */
const MK_ONLY = new Set<string>(["13_tenis-mesec"]);

/** The Instagram posters, to save on the phone or computer (Admin only). */
export default async function Posters({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwner();
  const lang = (await searchParams).lang === "en" ? "EN" : "MK";
  return (
    <>
      <h1>Постери за Instagram</h1>
      <p className="meta" style={{ maxWidth: "62ch" }}>
        2160 × 2700, подредени за carousel. Притисни „Преземи“. На iPhone: ако се отвори сликата, притисни ја и задржи → „Save to Photos“ / „Зачувај во Фотографии“.
      </p>
      <nav className="row" style={{ margin: "12px 0 18px" }}>
        <a className={`btn sm ${lang === "MK" ? "" : "ghost"}`} href="/admin/posteri">Македонски</a>
        <a className={`btn sm ${lang === "EN" ? "" : "ghost"}`} href="/admin/posteri?lang=en">English</a>
      </nav>
      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 16 }}>
        {POSTERS.map(([key, name], i) => {
          const l = MK_ONLY.has(key) ? "MK" : lang;
          const src = `/posteri/Skopjanki_${l}_${key}.jpg`;
          return (
            <figure key={key} className="card" style={{ margin: 0, padding: 10 }}>
              <a href={src} target="_blank" rel="noopener noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src} alt={name} loading="lazy" style={{ width: "100%", aspectRatio: "4 / 5", objectFit: "cover", borderRadius: 8, display: "block" }} />
              </a>
              <figcaption className="between" style={{ marginTop: 8, gap: 8 }}>
                <span><strong>{String(i + 1).padStart(2, "0")}</strong> <span className="meta">{name}</span></span>
                <a className="btn sm pink" href={src} download={`Skopjanki_${l}_${key}.jpg`}>Преземи</a>
              </figcaption>
            </figure>
          );
        })}
      </div>
    </>
  );
}
