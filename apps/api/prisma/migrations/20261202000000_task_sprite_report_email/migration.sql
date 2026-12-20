-- AlterTable
ALTER TABLE "task_sprite_accounts"
ADD COLUMN "report_email" TEXT,
ADD COLUMN "report_email_updated_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "task_sprite_report_deliveries" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "period_type" TEXT NOT NULL,
    "period_key" TEXT NOT NULL,
    "period_start" TIMESTAMP(3) NOT NULL,
    "period_end" TIMESTAMP(3) NOT NULL,
    "recipient_email" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'sending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "task_count" INTEGER NOT NULL DEFAULT 0,
    "provider_message_id" TEXT,
    "last_error" TEXT,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "task_sprite_report_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "task_sprite_accounts_report_email_idx" ON "task_sprite_accounts"("report_email");

-- CreateIndex
CREATE UNIQUE INDEX "task_sprite_report_deliveries_account_period_key" ON "task_sprite_report_deliveries"("account_id", "period_type", "period_key");

-- CreateIndex
CREATE INDEX "task_sprite_report_deliveries_status_updated_at_idx" ON "task_sprite_report_deliveries"("status", "updated_at");

-- AddForeignKey
ALTER TABLE "task_sprite_report_deliveries" ADD CONSTRAINT "task_sprite_report_deliveries_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "task_sprite_accounts"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;
