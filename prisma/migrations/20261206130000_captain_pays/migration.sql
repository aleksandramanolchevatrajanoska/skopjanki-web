-- On one event the captain can pay her share like everyone else.
ALTER TABLE "Event" ADD COLUMN "captainPays" BOOLEAN NOT NULL DEFAULT false;
