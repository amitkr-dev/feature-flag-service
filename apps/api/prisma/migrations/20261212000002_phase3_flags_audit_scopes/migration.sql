-- AlterTable
ALTER TABLE "flags" ADD COLUMN "off_variant_key" TEXT;

-- AlterTable
ALTER TABLE "audit_logs"
ADD COLUMN "project_id" TEXT,
ADD COLUMN "flag_id" TEXT;

-- CreateIndex
CREATE INDEX "audit_logs_project_id_created_at_idx" ON "audit_logs"("project_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_logs_flag_id_created_at_idx" ON "audit_logs"("flag_id", "created_at");
