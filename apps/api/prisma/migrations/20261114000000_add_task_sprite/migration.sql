CREATE TABLE "task_sprite_accounts" ("user_id" UUID PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE, "revision" INTEGER NOT NULL DEFAULT 0);
CREATE TABLE "task_sprite_tasks" ("user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,"id" TEXT NOT NULL,"revision" INTEGER NOT NULL,"payload" JSONB,"deleted" BOOLEAN NOT NULL DEFAULT false,"in_progress" BOOLEAN NOT NULL DEFAULT false,PRIMARY KEY("user_id","id"));
CREATE INDEX "task_sprite_tasks_user_id_revision_idx" ON "task_sprite_tasks"("user_id","revision");
CREATE UNIQUE INDEX "task_sprite_one_active_task" ON "task_sprite_tasks"("user_id") WHERE "in_progress"=true AND "deleted"=false;
CREATE TABLE "task_sprite_receipts" ("user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,"mutation_id" TEXT NOT NULL,"result" JSONB NOT NULL,PRIMARY KEY("user_id","mutation_id"));
CREATE TABLE "task_sprite_bindings" ("id" TEXT PRIMARY KEY,"code" TEXT NOT NULL UNIQUE,"poll_hash" TEXT NOT NULL UNIQUE,"device_name" TEXT NOT NULL,"expires_at" TIMESTAMP(3) NOT NULL,"approved_at" TIMESTAMP(3),"claimed_at" TIMESTAMP(3),"user_id" UUID REFERENCES "users"("id") ON DELETE CASCADE);
CREATE INDEX "task_sprite_bindings_expires_at_idx" ON "task_sprite_bindings"("expires_at");
CREATE TABLE "task_sprite_devices" ("id" UUID PRIMARY KEY,"user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,"token_hash" TEXT NOT NULL UNIQUE,"name" TEXT NOT NULL,"created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,"expires_at" TIMESTAMP(3) NOT NULL,"revoked_at" TIMESTAMP(3));
CREATE INDEX "task_sprite_devices_user_id_idx" ON "task_sprite_devices"("user_id");
