-- 022: transferee-in / transferred-out handling (Batch 13 fix 17).
--
-- A learner who joins a class mid-year is flagged on the enrolment, not
-- on the learner: the same learner can be a transferee in one class and
-- an ordinary enrolment in another. enrolled_on is the FIRST day in
-- this class; transferred_out_on is the LAST day in this class, so
-- days before enrolled_on and days after transferred_out_on are blank
-- on SF2 and count in nothing. A credited grade (one term grade per
-- learner per period, as given by the previous school) fills a period
-- only when the learner has no computed grade for it; it never creates
-- a filing and real AcadSync scores always win.
ALTER TABLE class_learners
  ADD COLUMN IF NOT EXISTS transfer_in BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS enrolled_on DATE,
  ADD COLUMN IF NOT EXISTS transferred_out_on DATE,
  ADD COLUMN IF NOT EXISTS previous_school TEXT,
  ADD COLUMN IF NOT EXISTS transfer_to_school TEXT;

-- Enrolments made before this fix have no enrolled_on: the day the
-- enrolment row was created is the first day in the class.
UPDATE class_learners SET enrolled_on = enrolled_at::date WHERE enrolled_on IS NULL;

CREATE TABLE IF NOT EXISTS credited_grades (
  id           SERIAL PRIMARY KEY,
  class_id     INTEGER NOT NULL REFERENCES classes (id) ON DELETE CASCADE,
  learner_id   INTEGER NOT NULL REFERENCES learners (id) ON DELETE CASCADE,
  quarter      INTEGER NOT NULL CHECK (quarter BETWEEN 1 AND 4),
  grade        NUMERIC(5, 2) NOT NULL CHECK (grade BETWEEN 0 AND 100),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (class_id, learner_id, quarter)
);
