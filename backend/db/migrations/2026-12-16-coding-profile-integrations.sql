ALTER TABLE coding_profiles
  ADD COLUMN IF NOT EXISTS leetcode_url text,
  ADD COLUMN IF NOT EXISTS hackerrank_url text,
  ADD COLUMN IF NOT EXISTS codeforces_url text,
  ADD COLUMN IF NOT EXISTS duolingo_username text,
  ADD COLUMN IF NOT EXISTS duolingo_url text,
  ADD COLUMN IF NOT EXISTS github_access_token_encrypted text,
  ADD COLUMN IF NOT EXISTS sync_data jsonb NOT NULL DEFAULT '{}'::jsonb;
