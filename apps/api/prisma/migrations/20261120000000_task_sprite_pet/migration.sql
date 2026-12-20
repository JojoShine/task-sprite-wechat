ALTER TABLE "task_sprite_accounts" ADD COLUMN "pet_image_id" UUID;

CREATE TABLE "task_sprite_pets" (
    "id" UUID NOT NULL PRIMARY KEY,
    "account_id" UUID NOT NULL REFERENCES "task_sprite_accounts"("user_id") ON DELETE CASCADE ON UPDATE CASCADE,
    "owner_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "image" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "task_sprite_pets_account_id_created_at_idx" ON "task_sprite_pets"("account_id", "created_at");
