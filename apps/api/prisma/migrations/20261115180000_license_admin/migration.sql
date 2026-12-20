-- Existing codes retain their expiry. NULL expiry means a new, not-yet-activated code.
ALTER TABLE task_sprite_licenses ALTER COLUMN expires_at DROP NOT NULL;
ALTER TABLE task_sprite_licenses
 ADD COLUMN activated_at TIMESTAMP(3),
 ADD COLUMN duration_days INTEGER NOT NULL DEFAULT 365 CHECK (duration_days > 0),
 ADD COLUMN batch_id UUID,
 ADD COLUMN batch_label TEXT;
CREATE INDEX task_sprite_licenses_created_id_idx ON task_sprite_licenses(created_at DESC, id);
