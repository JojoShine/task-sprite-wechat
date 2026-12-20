-- AlterTable: record which storage provider holds each artifact version
ALTER TABLE "task_sprite_library_versions"
ADD COLUMN IF NOT EXISTS "storage_provider" TEXT NOT NULL DEFAULT 'default';

-- CreateTable: per-account library storage configuration (default vs custom Aliyun OSS)
CREATE TABLE IF NOT EXISTS "task_sprite_library_storage_configs" (
    "id" TEXT NOT NULL,
    "account_id" UUID NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'default',
    "region" TEXT,
    "bucket" TEXT,
    "endpoint" TEXT,
    "key_prefix" TEXT NOT NULL DEFAULT '',
    "access_key_id_enc" TEXT,
    "access_key_secret_enc" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "task_sprite_library_storage_configs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "task_sprite_library_versions_account_id_storage_provider_up_idx"
ON "task_sprite_library_versions"("account_id", "storage_provider", "upload_status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "task_sprite_library_storage_configs_account_id_key"
ON "task_sprite_library_storage_configs"("account_id");

-- AddForeignKey
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'task_sprite_library_storage_configs_account_id_fkey'
    ) THEN
        ALTER TABLE "task_sprite_library_storage_configs"
        ADD CONSTRAINT "task_sprite_library_storage_configs_account_id_fkey"
        FOREIGN KEY ("account_id") REFERENCES "task_sprite_accounts"("user_id")
        ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
