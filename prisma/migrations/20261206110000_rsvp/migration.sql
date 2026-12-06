-- The reminder asks each girl to confirm: "I'm coming" or "I can't come".
ALTER TABLE "Reservation" ADD COLUMN "rsvpToken" TEXT;
ALTER TABLE "Reservation" ADD COLUMN "confirmedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "Reservation_rsvpToken_key" ON "Reservation"("rsvpToken");
