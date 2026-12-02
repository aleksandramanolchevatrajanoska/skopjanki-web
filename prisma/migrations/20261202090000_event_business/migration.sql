-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "businessId" TEXT;

-- AddForeignKey
ALTER TABLE "Event" ADD CONSTRAINT "Event_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "MemberBusiness"("id") ON DELETE SET NULL ON UPDATE CASCADE;

