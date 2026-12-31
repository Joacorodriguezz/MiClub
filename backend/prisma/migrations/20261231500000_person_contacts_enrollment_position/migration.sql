ALTER TABLE "people"
  ADD COLUMN "phone" TEXT,
  ADD COLUMN "email" TEXT,
  ADD COLUMN "emergency_name" TEXT,
  ADD COLUMN "emergency_relation" TEXT,
  ADD COLUMN "emergency_phone" TEXT;

ALTER TABLE "enrollments" ADD COLUMN "position" TEXT;
