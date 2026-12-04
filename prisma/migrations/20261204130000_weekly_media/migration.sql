-- AlterTable
ALTER TABLE "WeeklyLetter" ADD COLUMN     "extrasMembersOnly" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "images" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "intro" TEXT NOT NULL DEFAULT '';
