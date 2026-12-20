-- Keep existing account identifiers and all task history independently of WeChat users.
ALTER TABLE task_sprite_accounts DROP CONSTRAINT task_sprite_accounts_user_id_fkey;
INSERT INTO task_sprite_accounts (user_id, revision)
SELECT user_id, MAX(revision) FROM task_sprite_tasks GROUP BY user_id
ON CONFLICT (user_id) DO UPDATE SET revision = GREATEST(task_sprite_accounts.revision, EXCLUDED.revision);
INSERT INTO task_sprite_accounts (user_id) SELECT user_id FROM task_sprite_receipts UNION SELECT user_id FROM task_sprite_devices ON CONFLICT DO NOTHING;
ALTER TABLE task_sprite_tasks DROP CONSTRAINT task_sprite_tasks_user_id_fkey;
ALTER TABLE task_sprite_receipts DROP CONSTRAINT task_sprite_receipts_user_id_fkey;
ALTER TABLE task_sprite_devices DROP CONSTRAINT task_sprite_devices_user_id_fkey;
ALTER TABLE task_sprite_tasks ADD CONSTRAINT task_sprite_tasks_user_id_fkey FOREIGN KEY (user_id) REFERENCES task_sprite_accounts(user_id) ON DELETE CASCADE;
ALTER TABLE task_sprite_receipts ADD CONSTRAINT task_sprite_receipts_user_id_fkey FOREIGN KEY (user_id) REFERENCES task_sprite_accounts(user_id) ON DELETE CASCADE;
ALTER TABLE task_sprite_devices ADD CONSTRAINT task_sprite_devices_user_id_fkey FOREIGN KEY (user_id) REFERENCES task_sprite_accounts(user_id) ON DELETE CASCADE;
-- Binding-issued credentials cannot bypass license authorization.
UPDATE task_sprite_devices SET revoked_at = COALESCE(revoked_at, NOW());
CREATE TABLE task_sprite_licenses (
 id UUID PRIMARY KEY, account_id UUID NOT NULL UNIQUE REFERENCES task_sprite_accounts(user_id) ON DELETE CASCADE,
 code_hash TEXT NOT NULL UNIQUE, code_hint TEXT NOT NULL, expires_at TIMESTAMP(3) NOT NULL,
 device_limit INTEGER NOT NULL DEFAULT 3 CHECK (device_limit > 0), revoked_at TIMESTAMP(3), created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE task_sprite_memberships (
 user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 license_id UUID NOT NULL REFERENCES task_sprite_licenses(id) ON DELETE CASCADE
);
CREATE INDEX task_sprite_memberships_license_id_idx ON task_sprite_memberships(license_id);
ALTER TABLE task_sprite_devices ADD COLUMN license_id UUID REFERENCES task_sprite_licenses(id) ON DELETE CASCADE, ADD COLUMN installation_id UUID;
CREATE UNIQUE INDEX task_sprite_devices_license_id_installation_id_key ON task_sprite_devices(license_id, installation_id);
