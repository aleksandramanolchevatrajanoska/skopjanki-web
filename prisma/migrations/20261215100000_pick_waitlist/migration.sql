-- Everyone who signs up goes on the waiting list; the owner picks who comes.
ALTER TABLE "Event" ADD COLUMN "pickWaitlist" BOOLEAN NOT NULL DEFAULT false;
