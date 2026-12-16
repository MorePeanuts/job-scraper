CREATE TABLE IF NOT EXISTS schedule(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 enabled boolean NOT NULL DEFAULT false, time text NOT NULL DEFAULT '02:00', last_date text
);
INSERT INTO schedule DEFAULT VALUES ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS companies(
 id serial PRIMARY KEY, input_name text NOT NULL UNIQUE, name text NOT NULL UNIQUE,
 fields jsonb NOT NULL DEFAULT '{}', sources text[] NOT NULL DEFAULT '{}', logo bytea, evidence text[] NOT NULL DEFAULT '{}',
 issues text[] NOT NULL DEFAULT '{}', enabled boolean NOT NULL DEFAULT true, researched boolean NOT NULL DEFAULT false,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS batches(
 id serial PRIMARY KEY, kind text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS tasks(
 id serial PRIMARY KEY, batch_id int NOT NULL REFERENCES batches, company_id int NOT NULL REFERENCES companies,
 status text NOT NULL DEFAULT 'pending', logs text[] NOT NULL DEFAULT '{}', error text NOT NULL DEFAULT '',
 lease uuid, job_count int NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(batch_id,company_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS active_company ON tasks(company_id) WHERE status='running';
CREATE INDEX IF NOT EXISTS queue ON tasks(id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS last_task ON tasks(company_id,id DESC);

CREATE TABLE IF NOT EXISTS sources(
 company_id int REFERENCES companies, url text, rule jsonb, last_complete_count int,
 PRIMARY KEY(company_id,url)
);
CREATE TABLE IF NOT EXISTS source_runs(
 task_id int REFERENCES tasks, url text, rule jsonb, complete boolean NOT NULL, count int NOT NULL, warning text,
 PRIMARY KEY(task_id,url)
);
CREATE TABLE IF NOT EXISTS jobs(
 id serial PRIMARY KEY, company_id int NOT NULL REFERENCES companies, source text NOT NULL, external_key text NOT NULL,
 fingerprint text NOT NULL, fields jsonb NOT NULL, overrides jsonb NOT NULL DEFAULT '{}', raw jsonb NOT NULL,
 issues text[] NOT NULL DEFAULT '{}', active boolean NOT NULL DEFAULT true, misses int NOT NULL DEFAULT 0,
 first_seen timestamptz NOT NULL DEFAULT now(), last_seen timestamptz NOT NULL DEFAULT now(),
 UNIQUE(company_id,source,external_key)
);
CREATE INDEX IF NOT EXISTS active_jobs ON jobs(company_id,active);
CREATE INDEX IF NOT EXISTS newest_jobs ON jobs(first_seen DESC);
CREATE TABLE IF NOT EXISTS task_jobs(
 task_id int REFERENCES tasks, job_id int REFERENCES jobs, PRIMARY KEY(task_id,job_id)
);
CREATE TABLE IF NOT EXISTS job_history(
 id serial PRIMARY KEY, job_id int NOT NULL REFERENCES jobs, changed_at timestamptz DEFAULT now(), fields jsonb, raw jsonb, active boolean
);
CREATE OR REPLACE FUNCTION record_job() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' OR NEW.active IS DISTINCT FROM OLD.active OR NEW.fields IS DISTINCT FROM OLD.fields OR NEW.fingerprint IS DISTINCT FROM OLD.fingerprint THEN
  INSERT INTO job_history(job_id,fields,raw,active) VALUES (NEW.id,NEW.fields,NEW.raw,NEW.active);
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS job_versions ON jobs;
CREATE TRIGGER job_versions AFTER INSERT OR UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION record_job();

CREATE TABLE IF NOT EXISTS admin_settings(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 version integer NOT NULL DEFAULT 0,
 config jsonb NOT NULL DEFAULT '{}'
);
INSERT INTO admin_settings DEFAULT VALUES ON CONFLICT DO NOTHING;

-- Immutable programs and trial evidence. sources.rule.version identifies the
-- current release. A rejected or interrupted trial never changes that pointer.
CREATE TABLE IF NOT EXISTS crawler_versions(
 id serial PRIMARY KEY, task_id int NOT NULL REFERENCES tasks,
 url text NOT NULL, code text NOT NULL, report text NOT NULL, count int NOT NULL,
 passed boolean NOT NULL, published boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS crawler_versions_task ON crawler_versions(task_id,url);
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS repair_urls text[] NOT NULL DEFAULT '{}';
