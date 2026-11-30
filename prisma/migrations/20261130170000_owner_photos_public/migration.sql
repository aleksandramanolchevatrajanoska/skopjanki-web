-- Photos the organiser uploaded show in Moments on the home page, for visitors too.
UPDATE "Photo" SET "public" = true WHERE "userId" IN (SELECT "id" FROM "User" WHERE "isOwner" = true);
