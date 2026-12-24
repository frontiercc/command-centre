-- Editable roles (lib/auth/roles.ts). A role starts from one of the six
-- built-in roles and behaves like it; nav_off lists the pages switched off
-- (lib/auth/nav-catalogue.ts) and
-- nav_extra those added beyond its starting role. The built-in roles are rows too, so they can be
-- edited; Admin is locked to everything. Seeded with nothing switched off
-- or added, so
-- every account keeps exactly the access it had.
CREATE TABLE IF NOT EXISTS roles (
  key text PRIMARY KEY,
  name text NOT NULL,
  base text NOT NULL,
  built_in integer NOT NULL DEFAULT 0,
  nav_off jsonb NOT NULL DEFAULT '[]'::jsonb,
  nav_extra jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at bigint NOT NULL DEFAULT extract(epoch from now()),
  updated_at bigint NOT NULL DEFAULT extract(epoch from now())
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS roles_name_lower_uq ON roles (lower(name));--> statement-breakpoint
INSERT INTO roles (key, name, base, built_in) VALUES
  ('admin', 'Admin', 'admin', 1),
  ('manager', 'Manager', 'manager', 1),
  ('viewer', 'Viewer', 'viewer', 1),
  ('pulse', 'Pulse (Work and Developer)', 'pulse', 1),
  ('cowork', 'Work Pulse', 'cowork', 1),
  ('code', 'Developer Pulse', 'code', 1)
ON CONFLICT (key) DO NOTHING;--> statement-breakpoint
-- A department's role: everyone in the department who follows their
-- department gets it. Never Admin (enforced in lib/auth/roles.ts).
CREATE TABLE IF NOT EXISTS department_roles (
  department text PRIMARY KEY,
  role_key text NOT NULL REFERENCES roles(key) ON DELETE CASCADE,
  updated_at bigint NOT NULL DEFAULT extract(epoch from now())
);--> statement-breakpoint
-- An account's role: `role` stays the starting (built-in) role, which is what
-- every existing check reads; custom_role names a custom role built on it.
-- Deleting a custom role returns its people to its starting role.
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS custom_role text REFERENCES roles(key) ON DELETE SET NULL;--> statement-breakpoint
-- 1 = the account follows its department's role, when the department has one.
-- New accounts created by telemetry, imports and the directory sync follow
-- their department; an admin choosing a role sets 0. Existing accounts follow
-- only if they still hold the default telemetry role (pulse), or the bulk
-- import's (cowork) and were never signed in to.
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS role_from_department integer NOT NULL DEFAULT 1;--> statement-breakpoint
-- Runs once, with this migration. Never repeat it by hand: it would undo roles admins have chosen since.
UPDATE admin_users SET role_from_department = CASE
  WHEN role = 'pulse' THEN 1
  WHEN role = 'cowork' AND password_hash = '__otel_pending__' THEN 1
  ELSE 0 END;
