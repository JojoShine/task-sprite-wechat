CREATE TABLE "task_sprite_admin_passkeys" (
    "id" VARCHAR(1400) NOT NULL,
    "public_key" BYTEA NOT NULL,
    "counter" BIGINT NOT NULL,
    "transports" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_sprite_admin_passkeys_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "task_sprite_admin_passkey_challenges" (
    "id" VARCHAR(43) NOT NULL,
    "challenge" VARCHAR(128) NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "binding" VARCHAR(64) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "task_sprite_admin_passkey_challenges_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "task_sprite_admin_passkey_challenges_expires_at_idx"
ON "task_sprite_admin_passkey_challenges"("expires_at");
