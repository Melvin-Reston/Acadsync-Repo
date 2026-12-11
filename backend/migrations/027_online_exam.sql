-- Batch 13 fix 36: online exam + exam focus mode (warn and log only).
--
-- An online exam is the quiz engine with a different destination: the
-- same question types (multiple choice, True/False, identification,
-- matching, enumeration, essay/problem solving, numeric math), the same
-- checking and needs-checking flow, and the same manual scores for
-- learners with no device — but its scores land in one Examinations
-- slot (Summative Test 1, Summative Test 2, or the Term Exam; the
-- Quarterly Assessment under DO 8) instead of a Written Works column.
-- kind tells the two apart; every existing row is a quiz and behaves
-- exactly as before.
--
-- Exam-only controls live on the same row: the slot it fills, an
-- optional time limit, an optional open/close window, per-learner
-- shuffling (default on for online exams, off for quizzes), and
-- whether the teacher has released the results to learners (withheld
-- by default). They stay NULL/false for quizzes.
ALTER TABLE quizzes
  ADD COLUMN kind TEXT NOT NULL DEFAULT 'quiz'
    CHECK (kind IN ('quiz', 'online_exam')),
  ADD COLUMN slot TEXT
    CHECK (slot IN ('summative_1', 'summative_2', 'term_exam', 'quarterly_assessment')),
  ADD COLUMN time_limit_minutes INTEGER
    CHECK (time_limit_minutes IS NULL OR time_limit_minutes BETWEEN 1 AND 600),
  ADD COLUMN opens_at TIMESTAMPTZ,
  ADD COLUMN closes_at TIMESTAMPTZ,
  ADD COLUMN shuffle BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN results_released BOOLEAN NOT NULL DEFAULT FALSE;

-- One online exam per slot per class and term, enforced by the
-- database like the paper exam's index. (One slot across BOTH formats
-- is checked in the API before either is created, since the two live
-- in different tables.)
CREATE UNIQUE INDEX quizzes_class_quarter_slot_unique
  ON quizzes (class_id, quarter, slot)
  WHERE kind = 'online_exam' AND slot IS NOT NULL;

-- Quiz numbers are per kind now: Quiz 1 and an online exam can share a
-- class and period without colliding. The old unique key covered
-- quizzes only in practice (every row was a quiz), so replacing it
-- with a per-kind one changes nothing for existing rows.
ALTER TABLE quizzes DROP CONSTRAINT quizzes_teacher_id_class_id_quarter_quiz_number_key;
CREATE UNIQUE INDEX quizzes_teacher_class_quarter_kind_number_unique
  ON quizzes (teacher_id, class_id, quarter, kind, quiz_number);

-- An online-exam attempt starts before it is submitted: the row is
-- created when the learner starts, with the server start time, the
-- deadline the time limit gives, the shuffled order that learner
-- sees, and the answers auto-saved as they go. status follows the
-- attempt from in_progress to submitted / quit / expired (time ran
-- out and the auto-saved draft was graded). Existing and manual
-- attempts are submitted, exactly as before; submitted_at keeps its
-- meaning (when the attempt was finished) for them.
ALTER TABLE quiz_attempts
  ADD COLUMN status TEXT NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('in_progress', 'submitted', 'quit', 'expired')),
  ADD COLUMN started_at TIMESTAMPTZ,
  ADD COLUMN deadline_at TIMESTAMPTZ,
  ADD COLUMN display_order JSONB,
  ADD COLUMN draft_answers JSONB,
  ADD COLUMN draft_saved_at TIMESTAMPTZ;

-- Exam focus mode: each time the learner leaves the exam page (tab or
-- app switch, window blur, leaving full screen) one event is recorded
-- with the server time. Warn and log only — nothing here submits the
-- exam or changes the score; the teacher sees the count and times in
-- the results and decides.
CREATE TABLE quiz_focus_events (
  id         SERIAL PRIMARY KEY,
  attempt_id INTEGER NOT NULL REFERENCES quiz_attempts (id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('visibility', 'blur', 'fullscreen')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX quiz_focus_events_attempt_idx ON quiz_focus_events (attempt_id);
