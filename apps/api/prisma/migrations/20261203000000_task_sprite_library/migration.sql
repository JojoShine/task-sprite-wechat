-- CreateTable
CREATE TABLE "task_sprite_library_tags" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "task_sprite_library_tags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_sprite_library_artifacts" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "project_tag" TEXT,
    "task_id" TEXT,
    "current_version_id" UUID,
    "current_version_number" INTEGER NOT NULL DEFAULT 0,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "task_sprite_library_artifacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_sprite_library_artifact_tags" (
    "artifact_id" UUID NOT NULL,
    "tag_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_sprite_library_artifact_tags_pkey" PRIMARY KEY ("artifact_id","tag_id")
);

-- CreateTable
CREATE TABLE "task_sprite_library_versions" (
    "id" UUID NOT NULL,
    "artifact_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "version_number" INTEGER NOT NULL,
    "file_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL DEFAULT 0,
    "sha256" TEXT NOT NULL DEFAULT '',
    "storage_key" TEXT NOT NULL,
    "upload_status" TEXT NOT NULL DEFAULT 'uploading',
    "upload_expires_at" TIMESTAMP(3),
    "preview_status" TEXT NOT NULL DEFAULT 'none',
    "preview_storage_key" TEXT,
    "preview_mime_type" TEXT,
    "preview_meta" JSONB,
    "preview_error" TEXT,
    "html_entry_path" TEXT,
    "html_bundle_prefix" TEXT,
    "restored_from_version_id" UUID,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_sprite_library_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_sprite_library_deliveries" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "note" TEXT,
    "scope_type" TEXT NOT NULL,
    "project_tag" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "task_sprite_library_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_sprite_library_delivery_items" (
    "id" UUID NOT NULL,
    "delivery_id" UUID NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "artifact_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "snapshot_title" TEXT NOT NULL,
    "snapshot_description" TEXT,
    "snapshot_project_tag" TEXT,
    "snapshot_file_name" TEXT NOT NULL,
    "snapshot_kind" TEXT NOT NULL,
    "snapshot_mime_type" TEXT NOT NULL,
    "snapshot_size_bytes" INTEGER NOT NULL,
    "snapshot_version_number" INTEGER NOT NULL,

    CONSTRAINT "task_sprite_library_delivery_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "task_sprite_library_tags_account_id_name_key" ON "task_sprite_library_tags"("account_id", "name");

-- CreateIndex
CREATE INDEX "task_sprite_library_tags_account_id_created_at_idx" ON "task_sprite_library_tags"("account_id", "created_at");

-- CreateIndex
CREATE INDEX "task_sprite_library_artifacts_account_id_deleted_at_updated_a_idx" ON "task_sprite_library_artifacts"("account_id", "deleted_at", "updated_at");

-- CreateIndex
CREATE INDEX "task_sprite_library_artifacts_account_id_project_tag_idx" ON "task_sprite_library_artifacts"("account_id", "project_tag");

-- CreateIndex
CREATE INDEX "task_sprite_library_artifacts_account_id_task_id_idx" ON "task_sprite_library_artifacts"("account_id", "task_id");

-- CreateIndex
CREATE INDEX "task_sprite_library_artifact_tags_tag_id_idx" ON "task_sprite_library_artifact_tags"("tag_id");

-- CreateIndex
CREATE UNIQUE INDEX "task_sprite_library_versions_artifact_id_version_number_key" ON "task_sprite_library_versions"("artifact_id", "version_number");

-- CreateIndex
CREATE INDEX "task_sprite_library_versions_account_id_upload_status_upload__idx" ON "task_sprite_library_versions"("account_id", "upload_status", "upload_expires_at");

-- CreateIndex
CREATE INDEX "task_sprite_library_versions_artifact_id_created_at_idx" ON "task_sprite_library_versions"("artifact_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "task_sprite_library_deliveries_token_key" ON "task_sprite_library_deliveries"("token");

-- CreateIndex
CREATE INDEX "task_sprite_library_deliveries_account_id_created_at_idx" ON "task_sprite_library_deliveries"("account_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "task_sprite_library_delivery_items_delivery_id_sort_order_key" ON "task_sprite_library_delivery_items"("delivery_id", "sort_order");

-- CreateIndex
CREATE INDEX "task_sprite_library_delivery_items_delivery_id_idx" ON "task_sprite_library_delivery_items"("delivery_id");

-- CreateIndex
CREATE INDEX "task_sprite_library_delivery_items_artifact_id_idx" ON "task_sprite_library_delivery_items"("artifact_id");

-- CreateIndex
CREATE INDEX "task_sprite_library_delivery_items_version_id_idx" ON "task_sprite_library_delivery_items"("version_id");

-- AddForeignKey
ALTER TABLE "task_sprite_library_tags" ADD CONSTRAINT "task_sprite_library_tags_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "task_sprite_accounts"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_sprite_library_artifacts" ADD CONSTRAINT "task_sprite_library_artifacts_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "task_sprite_accounts"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_sprite_library_artifact_tags" ADD CONSTRAINT "task_sprite_library_artifact_tags_artifact_id_fkey" FOREIGN KEY ("artifact_id") REFERENCES "task_sprite_library_artifacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_sprite_library_artifact_tags" ADD CONSTRAINT "task_sprite_library_artifact_tags_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "task_sprite_library_tags"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_sprite_library_versions" ADD CONSTRAINT "task_sprite_library_versions_artifact_id_fkey" FOREIGN KEY ("artifact_id") REFERENCES "task_sprite_library_artifacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_sprite_library_versions" ADD CONSTRAINT "task_sprite_library_versions_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "task_sprite_accounts"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_sprite_library_deliveries" ADD CONSTRAINT "task_sprite_library_deliveries_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "task_sprite_accounts"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_sprite_library_delivery_items" ADD CONSTRAINT "task_sprite_library_delivery_items_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "task_sprite_library_deliveries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_sprite_library_delivery_items" ADD CONSTRAINT "task_sprite_library_delivery_items_artifact_id_fkey" FOREIGN KEY ("artifact_id") REFERENCES "task_sprite_library_artifacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_sprite_library_delivery_items" ADD CONSTRAINT "task_sprite_library_delivery_items_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "task_sprite_library_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
