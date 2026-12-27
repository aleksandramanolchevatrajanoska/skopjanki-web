-- A message that goes on Monday at 10:00 instead of that week's weekly letter.
ALTER TABLE "Mailout" ADD COLUMN "replacesWeek" TEXT;
