-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "expectedAttendance" INTEGER;

-- AlterTable
ALTER TABLE "Role" ADD COLUMN     "canReadStaff" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "StoreSettings" ADD COLUMN     "crowdManagerAssemblyThreshold" INTEGER DEFAULT 50,
ADD COLUMN     "crowdManagerRatio" INTEGER DEFAULT 250,
ADD COLUMN     "guestsPerBartender" INTEGER DEFAULT 40,
ADD COLUMN     "insuranceEndorsementRequired" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "insuranceRequiredLimitCents" INTEGER DEFAULT 100000000;

-- CreateTable
CREATE TABLE "EventAdvance" (
    "id" TEXT NOT NULL,
    "event" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "revision" INTEGER DEFAULT 1,
    "securityCount" INTEGER,
    "credentials" TEXT NOT NULL DEFAULT '',
    "guestListAllowance" INTEGER,
    "merchLocation" TEXT NOT NULL DEFAULT '',
    "merchSeller" TEXT,
    "merchCommissionBps" INTEGER,
    "settlementContact" TEXT NOT NULL DEFAULT '',
    "settlementMethod" TEXT NOT NULL DEFAULT '',
    "houseRules" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "contentHash" TEXT NOT NULL DEFAULT '',
    "publicTokenHash" TEXT,
    "sentAt" TIMESTAMP(3),
    "confirmedByName" TEXT NOT NULL DEFAULT '',
    "confirmedAt" TIMESTAMP(3),
    "confirmedRevision" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventAdvance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScheduleItem" (
    "id" TEXT NOT NULL,
    "event" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'other',
    "label" TEXT NOT NULL DEFAULT '',
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "artist" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScheduleItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffMember" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "user" TEXT,
    "phone" TEXT NOT NULL DEFAULT '',
    "email" TEXT NOT NULL DEFAULT '',
    "roles" JSONB NOT NULL DEFAULT '[]',
    "hourlyRateCents" INTEGER DEFAULT 0,
    "crowdManagerCertifiedUntil" DATE,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StaffMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Shift" (
    "id" TEXT NOT NULL,
    "staffMember" TEXT,
    "event" TEXT,
    "role" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "rateCents" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "clockIn" TIMESTAMP(3),
    "clockOut" TIMESTAMP(3),
    "billableToDeal" BOOLEAN NOT NULL DEFAULT true,
    "note" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Shift_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InsuranceCertificate" (
    "id" TEXT NOT NULL,
    "promoter" TEXT,
    "vendorName" TEXT NOT NULL DEFAULT '',
    "insurer" TEXT NOT NULL DEFAULT '',
    "policyNumber" TEXT NOT NULL DEFAULT '',
    "perOccurrenceCents" INTEGER NOT NULL,
    "aggregateCents" INTEGER,
    "validFrom" DATE NOT NULL,
    "validTo" DATE NOT NULL,
    "additionalInsured" BOOLEAN NOT NULL DEFAULT false,
    "endorsement" TEXT,
    "certificate" TEXT,
    "recordedBy" TEXT,
    "voidedAt" TIMESTAMP(3),
    "voidReason" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InsuranceCertificate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EventAdvance_event_key" ON "EventAdvance"("event");

-- CreateIndex
CREATE UNIQUE INDEX "EventAdvance_publicTokenHash_key" ON "EventAdvance"("publicTokenHash");

-- CreateIndex
CREATE INDEX "ScheduleItem_event_idx" ON "ScheduleItem"("event");

-- CreateIndex
CREATE INDEX "ScheduleItem_artist_idx" ON "ScheduleItem"("artist");

-- CreateIndex
CREATE INDEX "StaffMember_user_idx" ON "StaffMember"("user");

-- CreateIndex
CREATE INDEX "Shift_staffMember_idx" ON "Shift"("staffMember");

-- CreateIndex
CREATE INDEX "Shift_event_idx" ON "Shift"("event");

-- CreateIndex
CREATE INDEX "InsuranceCertificate_promoter_idx" ON "InsuranceCertificate"("promoter");

-- CreateIndex
CREATE INDEX "InsuranceCertificate_endorsement_idx" ON "InsuranceCertificate"("endorsement");

-- CreateIndex
CREATE INDEX "InsuranceCertificate_certificate_idx" ON "InsuranceCertificate"("certificate");

-- CreateIndex
CREATE INDEX "InsuranceCertificate_recordedBy_idx" ON "InsuranceCertificate"("recordedBy");

-- AddForeignKey
ALTER TABLE "EventAdvance" ADD CONSTRAINT "EventAdvance_event_fkey" FOREIGN KEY ("event") REFERENCES "Event"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduleItem" ADD CONSTRAINT "ScheduleItem_event_fkey" FOREIGN KEY ("event") REFERENCES "Event"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduleItem" ADD CONSTRAINT "ScheduleItem_artist_fkey" FOREIGN KEY ("artist") REFERENCES "Artist"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffMember" ADD CONSTRAINT "StaffMember_user_fkey" FOREIGN KEY ("user") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shift" ADD CONSTRAINT "Shift_staffMember_fkey" FOREIGN KEY ("staffMember") REFERENCES "StaffMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shift" ADD CONSTRAINT "Shift_event_fkey" FOREIGN KEY ("event") REFERENCES "Event"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InsuranceCertificate" ADD CONSTRAINT "InsuranceCertificate_promoter_fkey" FOREIGN KEY ("promoter") REFERENCES "Promoter"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InsuranceCertificate" ADD CONSTRAINT "InsuranceCertificate_endorsement_fkey" FOREIGN KEY ("endorsement") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InsuranceCertificate" ADD CONSTRAINT "InsuranceCertificate_certificate_fkey" FOREIGN KEY ("certificate") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InsuranceCertificate" ADD CONSTRAINT "InsuranceCertificate_recordedBy_fkey" FOREIGN KEY ("recordedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- §4.14 / §4.15 / §4.17 / D14 invariants (hand-written; Prisma does not express CHECKs).
ALTER TABLE "EventAdvance" ADD CONSTRAINT "venue_advance_valid" CHECK (
  "status" IN ('draft','sent','confirmed') AND "revision" >= 1
  AND ("status" <> 'confirmed' OR ("confirmedAt" IS NOT NULL AND length(btrim("confirmedByName")) >= 2 AND "confirmedRevision" = "revision"))
  AND ("status" = 'draft' OR "publicTokenHash" IS NOT NULL)
  AND ("merchSeller" IS NULL OR "merchSeller" IN ('artist','venue','none'))
  AND ("merchCommissionBps" IS NULL OR "merchCommissionBps" BETWEEN 0 AND 10000)
  AND ("securityCount" IS NULL OR "securityCount" >= 0) AND ("guestListAllowance" IS NULL OR "guestListAllowance" >= 0));
ALTER TABLE "ScheduleItem" ADD CONSTRAINT "venue_schedule_item_valid" CHECK (
  "kind" IN ('access','load_in','soundcheck','doors','set','changeover','curfew','load_out','other') AND ("endsAt" IS NULL OR "endsAt" >= "startsAt"));
ALTER TABLE "Shift" ADD CONSTRAINT "venue_shift_valid" CHECK (
  "status" IN ('scheduled','clocked_in','completed','cancelled','no_show')
  AND "role" IN ('security','crowd_manager','bartender','barback','box_office','door','sound','lights','stagehand','manager','server','cleaner')
  AND "endsAt" > "startsAt" AND "rateCents" >= 0
  AND ("status" <> 'clocked_in' OR ("clockIn" IS NOT NULL AND "clockOut" IS NULL))
  AND ("status" <> 'completed' OR ("clockIn" IS NOT NULL AND "clockOut" IS NOT NULL AND "clockOut" > "clockIn"))
  AND ("status" NOT IN ('scheduled','cancelled','no_show') OR "clockOut" IS NULL));
ALTER TABLE "StaffMember" ADD CONSTRAINT "venue_staff_valid" CHECK ("hourlyRateCents" IS NULL OR "hourlyRateCents" >= 0);
ALTER TABLE "InsuranceCertificate" ADD CONSTRAINT "venue_certificate_valid" CHECK (
  "validTo" >= "validFrom" AND "perOccurrenceCents" > 0 AND ("aggregateCents" IS NULL OR "aggregateCents" >= 0)
  AND ("promoter" IS NOT NULL OR length(btrim("vendorName")) > 0) AND length(btrim("insurer")) > 0);
ALTER TABLE "ManagerApproval" ADD CONSTRAINT "venue_approval_action" CHECK ("actionType" IN ('refund_payment','cash_refund','insurance_override'));
ALTER TABLE "StoreSettings" ADD CONSTRAINT "venue_staffing_settings" CHECK (
  ("crowdManagerAssemblyThreshold" IS NULL OR "crowdManagerAssemblyThreshold" >= 1) AND ("crowdManagerRatio" IS NULL OR "crowdManagerRatio" >= 1)
  AND ("guestsPerBartender" IS NULL OR "guestsPerBartender" >= 1) AND ("insuranceRequiredLimitCents" IS NULL OR "insuranceRequiredLimitCents" >= 0));
-- One live shift per person at a time is enforced by saveShift under the person's advisory lock.
