-- Skopjanki takes nothing from a workshop it doesn't help organise: unpaid shares go to 0.
UPDATE "Event" SET "commissionPct" = 0 WHERE "workshop" = true AND "commissionPaidAt" IS NULL;
UPDATE "Setting" SET "value" = '0' WHERE "key" = 'workshop.commissionPct';

-- Prices are no longer fixed before the event: coming terms show the live split again.
UPDATE "Event" SET "lockedPriceMember" = NULL, "lockedPriceNonMember" = NULL
WHERE "startsAt" > now() AND "attendanceClosedAt" IS NULL AND "kind" <> 'FUSION';
