-- CreateTable
CREATE TABLE "task_sprite_report_shares" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "creator_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "completed" INTEGER,
    "seconds" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3),

    CONSTRAINT "task_sprite_report_shares_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "task_sprite_report_shares_token_hash_key" ON "task_sprite_report_shares"("token_hash");

-- CreateIndex
CREATE INDEX "task_sprite_report_shares_creator_id_created_at_idx" ON "task_sprite_report_shares"("creator_id", "created_at");

-- CreateIndex
CREATE INDEX "task_sprite_report_shares_expires_at_idx" ON "task_sprite_report_shares"("expires_at");

-- AddForeignKey
ALTER TABLE "task_sprite_report_shares" ADD CONSTRAINT "task_sprite_report_shares_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "task_sprite_accounts"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_sprite_report_shares" ADD CONSTRAINT "task_sprite_report_shares_creator_id_fkey" FOREIGN KEY ("creator_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
