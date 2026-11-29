-- 024: the strands a school offers. A strand is a school-level offering:
-- every teacher of the school picks from the same list when adding a
-- Grade 11 or 12 class, and one teacher's change is every teacher's
-- change, like the shared school seal. The table starts empty; the API
-- seeds the seven DepEd strands the first time a school's list is read,
-- and never re-seeds once the school has any rows, so a school's own
-- additions and removals are never overwritten. Removing a strand only
-- removes it from the list for new classes: classes already filed under
-- it keep their strand, so past cards and records still show it.
CREATE TABLE school_strands (
  id         SERIAL PRIMARY KEY,
  school_id  INTEGER NOT NULL REFERENCES schools (id) ON DELETE CASCADE,
  code       TEXT NOT NULL CHECK (code ~ '^[A-Z0-9_]{1,20}$'),
  label      TEXT NOT NULL CHECK (char_length(label) BETWEEN 1 AND 40),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (school_id, code)
);
-- One label per school, case-insensitively: a table UNIQUE cannot hold
-- the LOWER() expression, so this is a unique index instead.
CREATE UNIQUE INDEX school_strands_school_label_key ON school_strands (school_id, LOWER(label));

-- 024 also widens the strand check on classes: 023 limited the column to
-- the seven DepEd codes, but a school can now offer its own strands, so
-- the column keeps only the shape check (letters, digits, underscores).
-- Whether a strand is one the school offers is checked in the API.
ALTER TABLE classes DROP CONSTRAINT IF EXISTS classes_strand_check;
ALTER TABLE classes ADD CONSTRAINT classes_strand_check
  CHECK (strand IS NULL OR strand ~ '^[A-Z0-9_]{1,20}$');
