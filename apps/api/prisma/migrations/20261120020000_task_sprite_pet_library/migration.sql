ALTER TABLE "task_sprite_accounts" ADD COLUMN "pet_rotation_at" TIMESTAMP(3);
ALTER TABLE "task_sprite_pets" ADD COLUMN "position" INTEGER, ADD COLUMN "source_pet_id" UUID;

WITH existing AS (
  SELECT "id", ROW_NUMBER() OVER (PARTITION BY "account_id" ORDER BY "created_at", "id") AS position
  FROM "task_sprite_pets" WHERE "status" = 'applied'
)
UPDATE "task_sprite_pets" p SET "position" = existing.position
FROM existing WHERE p."id" = existing."id";
