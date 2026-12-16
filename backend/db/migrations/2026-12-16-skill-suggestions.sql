ALTER TABLE skills
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'STUDENT_PROVIDED',
  ADD COLUMN IF NOT EXISTS verification_status text NOT NULL DEFAULT 'STUDENT_CONFIRMED',
  ADD COLUMN IF NOT EXISTS source_reference text;

CREATE TABLE IF NOT EXISTS skill_suggestions (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  normalized_name text NOT NULL,
  category text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'PENDING',
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT skill_suggestions_status_check
    CHECK (status IN ('PENDING', 'ACCEPTED', 'REJECTED'))
);

CREATE UNIQUE INDEX IF NOT EXISTS skill_suggestions_user_normalized_name_idx
  ON skill_suggestions (user_id, normalized_name);
