-- Batch 13 fix 35: open-ended quiz questions and a manual portion for
-- the paper exam. A teacher asked for identification, matching type,
-- enumeration and essay alongside multiple choice and True/False.
--
-- Online quiz: quiz_questions gains the new question types. The
-- type-specific setup lives in config (accepted answers for
-- identification, the pairs for matching, the items for enumeration,
-- the scoring guide for an essay, the correct value/tolerance/unit for a numeric math answer) and never leaves the server on a
-- public request. options/correct_index are now nullable because the
-- new types have no choices. points may pass 10 because a matching or
-- enumeration question's stored points are its per-item points times
-- its item count, and an essay may be worth more than 10.
ALTER TABLE quiz_questions DROP CONSTRAINT quiz_questions_question_type_check;
ALTER TABLE quiz_questions
  ADD CONSTRAINT quiz_questions_question_type_check
  CHECK (question_type IN ('mcq', 'true_false', 'identification', 'matching', 'enumeration', 'essay', 'numeric'));
ALTER TABLE quiz_questions ALTER COLUMN options DROP NOT NULL;
ALTER TABLE quiz_questions ALTER COLUMN correct_index DROP NOT NULL;
ALTER TABLE quiz_questions DROP CONSTRAINT quiz_questions_points_check;
ALTER TABLE quiz_questions
  ADD CONSTRAINT quiz_questions_points_check CHECK (points BETWEEN 1 AND 500);
ALTER TABLE quiz_questions
  ADD COLUMN config JSONB NOT NULL DEFAULT '{}'::jsonb;

-- One answer may now be typed text (identification, essay) or a small
-- JSON value (matching picks, enumeration items). needs_review marks
-- an essay or a close-but-not-exact identification waiting for the
-- teacher; points_earned stays 0 until the teacher awards points.
-- teacher_comment is the teacher's note on a reviewed answer.
ALTER TABLE quiz_answers
  ADD COLUMN answer_text TEXT,
  ADD COLUMN answer_json JSONB,
  ADD COLUMN needs_review BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN teacher_comment TEXT,
  ADD COLUMN reviewed_at TIMESTAMPTZ;

-- An attempt with an unreviewed answer is needs_checking and its score
-- stays NULL: no final score exists (and none is written to Grades)
-- until the teacher has checked every pending answer. Existing and
-- manual attempts are checked, exactly as before.
ALTER TABLE quiz_attempts ALTER COLUMN score DROP NOT NULL;
ALTER TABLE quiz_attempts
  ADD COLUMN checking_status TEXT NOT NULL DEFAULT 'checked'
  CHECK (checking_status IN ('checked', 'needs_checking'));

-- Paper exam: manual_parts is the open-ended portion the teacher
-- checks by hand, e.g. [{"label":"Identification","max_points":10},
-- {"label":"Essay","max_points":10}]. Empty for every existing exam,
-- which then behaves exactly as before. The exam total is the
-- shaded-circle points plus the manual parts.
ALTER TABLE exams
  ADD COLUMN manual_parts JSONB NOT NULL DEFAULT '[]'::jsonb;

-- A checked sheet keeps its shaded-circle subtotal in mc_score and the
-- teacher-entered manual scores (one entry per manual part, null while
-- not yet entered) in manual_scores. While any manual score is
-- missing the scan is pending and no score is written to Grades;
-- score holds the combined points entered so far. Existing scans are
-- complete with mc_score = score.
ALTER TABLE exam_scans
  ADD COLUMN mc_score NUMERIC(10, 2),
  ADD COLUMN manual_scores JSONB,
  ADD COLUMN checking_status TEXT NOT NULL DEFAULT 'complete'
  CHECK (checking_status IN ('complete', 'pending'));
UPDATE exam_scans SET mc_score = score WHERE mc_score IS NULL;
