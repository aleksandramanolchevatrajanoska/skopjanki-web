import { describe, expect, it } from "vitest";
import { canHaveCaptain, ceil10, priceRange, splitPrices } from "@/lib/pricing";
import { skopjeLocalToDate, weekKey, dateToSkopjeLocal } from "@/lib/time";

describe("splitPrices (examples agreed in the business requirements)", () => {
  it("10 girls: captain + 6 members + 3 non-members on a 2.400 MKD term", () => {
    expect(splitPrices(2400, 3, 6)).toEqual({ nonMember: 310, member: 250 });
  });
  it("14 girls: captain + 9 members + 4 non-members", () => {
    expect(splitPrices(2400, 4, 9)).toEqual({ nonMember: 220, member: 180 });
  });
  it("one member did not come: 3 non-members + 5 members share the cost", () => {
    expect(splitPrices(2400, 3, 5)).toEqual({ nonMember: 350, member: 280 });
  });
  it("partner is always covered after rounding", () => {
    for (let non = 0; non < 12; non++)
      for (let mem = 0; mem < 12; mem++) {
        const p = splitPrices(2400, non, mem);
        if (!p) continue;
        expect(non * p.nonMember + mem * p.member).toBeGreaterThanOrEqual(2400);
      }
  });
  it("ceil10", () => {
    expect(ceil10(300)).toBe(300);
    expect(ceil10(300.01)).toBe(310);
  });
});

describe("priceRange", () => {
  const e = { kind: "WEEKLY", pricingMode: "SPLIT", totalCost: 2400, priceNonMember: null, priceMember: null, memberDiscountPct: 20, minSpots: 10, maxSpots: 14, captainId: "cap" } as const;
  it("shows 'as now' to 'if full' with the current member ratio", () => {
    const r = priceRange(e, 3, 6)!;
    expect(r.nonMember[1]).toBe(310);
    expect(r.member[1]).toBe(250);
    expect(r.nonMember[0]).toBeLessThan(310);
    expect(r.fixed).toBe(false);
  });
  it("uses the minimum when fewer are signed up", () => {
    const r = priceRange(e, 1, 1)!;
    // 9 paying at the minimum (10 incl. captain), half members: 4 or 5 non-members
    expect(r.nonMember[1]).toBeGreaterThanOrEqual(splitPrices(2400, 4, 5)!.nonMember);
  });
  it("without a captain nobody plays free: 2.600 MKD, 6 members + 2 non-members, 33% off", () => {
    const r = priceRange({ ...e, captainId: null, totalCost: 2600, memberDiscountPct: 33, minSpots: 8, maxSpots: 10 }, 2, 6)!;
    expect(r.nonMember[1]).toBe(440);
    expect(r.member[1]).toBe(290);
  });
  it("with a captain her seat is free, so the others share it", () => {
    const r = priceRange({ ...e, totalCost: 2600, memberDiscountPct: 33, minSpots: 8, maxSpots: 10 }, 2, 5)!;
    expect(r.nonMember[1]).toBe(490);
    expect(r.member[1]).toBe(330);
  });
  it("per-person classes: members 20% less", () => {
    const r = priceRange({ ...e, pricingMode: "PER_PERSON", totalCost: null, priceNonMember: 600 }, 0, 0)!;
    expect(r).toEqual({ nonMember: [600, 600], member: [480, 480], fixed: true });
  });
});

describe("time", () => {
  it("Skopje local time round-trips (winter and summer)", () => {
    expect(skopjeLocalToDate("2026-12-01T19:00").toISOString()).toBe("2026-12-01T18:00:00.000Z");
    expect(skopjeLocalToDate("2026-07-01T19:00").toISOString()).toBe("2026-07-01T17:00:00.000Z");
    expect(dateToSkopjeLocal(new Date("2026-12-01T18:00:00Z"))).toBe("2026-12-01T19:00");
  });
  it("weeks run Monday to Sunday in Skopje time", () => {
    expect(weekKey(skopjeLocalToDate("2026-11-30T08:00"))).toBe("2026-W49");
    expect(weekKey(skopjeLocalToDate("2026-12-06T23:30"))).toBe("2026-W49");
    expect(weekKey(skopjeLocalToDate("2026-12-07T00:30"))).toBe("2026-W50");
  });
});

describe("captains", () => {
  it("only terms with one price for the whole court have a captain", () => {
    expect(canHaveCaptain({ kind: "WEEKLY", pricingMode: "SPLIT" })).toBe(true);
    expect(canHaveCaptain({ kind: "WEEKLY", pricingMode: "PER_PERSON" })).toBe(false);
    expect(canHaveCaptain({ kind: "FUSION", pricingMode: "ONLINE" })).toBe(false);
  });
});

describe("stamp periods", () => {
  it("30 Nov – 31 Dec 2026, then calendar months", async () => {
    const { stampPeriod } = await import("@/lib/services/club");
    const dec = stampPeriod(null, new Date("2026-12-10T12:00:00Z"));
    expect(dec.from.toISOString()).toBe("2026-11-29T23:00:00.000Z"); // 30 Nov 00:00 Skopje
    expect(dec.to.toISOString()).toBe("2026-12-31T23:00:00.000Z"); // 1 Jan 00:00 Skopje
    const jan = stampPeriod(null, new Date("2027-01-10T12:00:00Z"));
    expect(jan.from.toISOString()).toBe("2026-12-31T23:00:00.000Z");
    expect(jan.to.toISOString()).toBe("2027-01-31T23:00:00.000Z");
    expect(stampPeriod(null, new Date("2027-01-10T12:00:00Z"), 1).from.toISOString()).toBe("2026-11-29T23:00:00.000Z");
  });
});

describe("member price typed in", () => {
  it("0 means free for members; empty without a partner means the same price", async () => {
    const { pricesFor } = await import("@/lib/pricing");
    const base = { kind: "WEEKLY", pricingMode: "PER_PERSON", totalCost: null, priceNonMember: 600, minSpots: 1, maxSpots: 8 } as const;
    expect(pricesFor({ ...base, priceMember: 0, memberDiscountPct: 20 }, 0, 0)).toEqual({ nonMember: 600, member: 0 });
    expect(pricesFor({ ...base, priceMember: null, memberDiscountPct: 0 }, 0, 0)).toEqual({ nonMember: 600, member: 600 });
    expect(pricesFor({ ...base, priceMember: null, memberDiscountPct: 30 }, 0, 0)).toEqual({ nonMember: 600, member: 420 });
  });
});

describe("membership month", () => {
  it("runs to the same date next month", async () => {
    const { addMonths } = await import("@/lib/time");
    expect(addMonths(new Date("2026-12-01T10:00:00Z"), 1).toISOString()).toBe("2027-01-01T10:00:00.000Z");
    expect(addMonths(new Date("2027-01-31T10:00:00Z"), 1).toISOString()).toBe("2027-02-28T10:00:00.000Z");
    expect(addMonths(new Date("2026-11-15T10:00:00Z"), 3).toISOString()).toBe("2027-02-15T10:00:00.000Z");
  });
});

describe("pricing mode from what was typed", () => {
  it("prices per girl without a court total become price per girl", async () => {
    const { normalizeEventInput } = await import("@/lib/services/events");
    const base = { kind: "WEEKLY" as const, title: "x", startsAt: new Date(Date.now() + 86400_000), minSpots: 1, maxSpots: 8 };
    expect(normalizeEventInput({ ...base, pricingMode: "SPLIT", totalCost: null, priceNonMember: 300, priceMember: 0 }).pricingMode).toBe("PER_PERSON");
    expect(normalizeEventInput({ ...base, pricingMode: "PER_PERSON", totalCost: 2400, priceNonMember: null, priceMember: null }).pricingMode).toBe("SPLIT");
    expect(normalizeEventInput({ ...base, pricingMode: "SPLIT", totalCost: 2400, priceNonMember: null }).pricingMode).toBe("SPLIT");
  });
});

describe("events without a date yet (stay tuned)", () => {
  it("the form's 'date soon' box stores the far-off placeholder, shown as 'stay tuned'", async () => {
    const { readEventForm } = await import("@/components/EventFields");
    const { DATE_TBA, formatDateTime, isDateTba } = await import("@/lib/time");
    const f = new FormData();
    f.set("kind", "FUSION"); f.set("title", "Fusion"); f.set("dateTba", "on"); f.set("startsAt", "");
    const i = readEventForm(f);
    expect(i.startsAt.getTime()).toBe(DATE_TBA.getTime());
    expect(isDateTba(i.startsAt)).toBe(true);
    expect(formatDateTime(i.startsAt, "mk")).toBe("Датум наскоро · stay tuned");
    expect(isDateTba(skopjeLocalToDate("2026-12-14T20:00"))).toBe(false);
  });
  it("2600 MKD, 33% off for members, no captain: 7 members + 1 non-member", () => {
    expect(splitPrices(2600, 1, 7, 33)).toEqual({ member: 310, nonMember: 460 });
    expect(splitPrices(2600, 2, 6, 33)).toEqual({ member: 290, nonMember: 440 });
  });
});
