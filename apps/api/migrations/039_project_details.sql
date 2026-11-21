ALTER TABLE projects
 ADD COLUMN code text,
 ADD COLUMN description text NOT NULL DEFAULT '' CHECK(length(description)<=4000),
 ADD COLUMN status text NOT NULL DEFAULT 'active' CHECK(status IN ('planned','active','on_hold','completed','cancelled','archived')),
 ADD COLUMN starts_on date,
 ADD COLUMN ends_on date,
 ADD COLUMN details_version integer NOT NULL DEFAULT 1 CHECK(details_version>0),
 ADD CONSTRAINT project_date_order CHECK(starts_on<=ends_on);

-- Fail if the migration role would only be able to see a subset of projects.
SET LOCAL row_security = off;
UPDATE projects SET code='PRJ-' || upper(replace(id::text,'-',''));
SET LOCAL row_security = on;
ALTER TABLE projects ALTER COLUMN code SET NOT NULL,
 ADD CONSTRAINT project_code_format CHECK(code ~ '^[A-Z0-9][A-Z0-9_-]{0,35}$'),
 ADD CONSTRAINT project_workspace_code UNIQUE(workspace_id,code);

CREATE FUNCTION fill_project_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 NEW.code := coalesce(NEW.code,'PRJ-' || upper(replace(NEW.id::text,'-','')));
 RETURN NEW;
END $$;
CREATE TRIGGER fill_project_code BEFORE INSERT ON projects
 FOR EACH ROW EXECUTE FUNCTION fill_project_code();

CREATE FUNCTION advance_project_details_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 NEW.details_version := OLD.details_version+1;
 RETURN NEW;
END $$;
CREATE TRIGGER advance_project_details_version
 BEFORE UPDATE OF code,name,category,color,description,status,starts_on,ends_on ON projects
 FOR EACH ROW EXECUTE FUNCTION advance_project_details_version();

CREATE POLICY edit_project_details ON projects AS RESTRICTIVE FOR UPDATE TO dashboard_runtime
 USING (lead_id=app_user_id()) WITH CHECK (lead_id=app_user_id());
GRANT UPDATE(code,name,category,color,description,status,starts_on,ends_on) ON projects TO dashboard_runtime;
