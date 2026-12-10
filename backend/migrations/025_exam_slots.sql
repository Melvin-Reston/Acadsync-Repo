-- Batch 13 fix 34: quiz columns continue the Written Works numbering,
-- and a paper exam fills one blank Examinations slot.
--
-- Online quiz: publishing appends the next Written Works column (WW5
-- after WW4). The column used to carry the label "Quiz N"; clearing the
-- label lets the display name derive from component + position, so an
-- already-published quiz column now reads WW5 (or whichever WW number
-- its position is). Scores, positions and highest-possible are kept.
UPDATE grade_columns
   SET label = NULL, updated_at = NOW()
 WHERE label ~ '^Quiz [0-9]+$'
   AND id IN (SELECT grade_column_id FROM quizzes WHERE grade_column_id IS NOT NULL);

-- Paper exam: the teacher chooses the blank slot the exam fills —
-- Summative Test 1, Summative Test 2, or the Term Exam (only two
-- summative tests and one term exam per class and term), or the single
-- Quarterly Assessment slot under DO 8. Exams created before this fix
-- keep slot NULL and keep working with their own "Exam N" column.
ALTER TABLE exams
  ADD COLUMN slot TEXT
  CHECK (slot IN ('summative_1', 'summative_2', 'term_exam', 'quarterly_assessment'));

-- One exam per slot per class and term, enforced by the database so two
-- creates at the same moment cannot double-book a slot. Legacy exams
-- (slot NULL) are not constrained.
CREATE UNIQUE INDEX exams_class_quarter_slot_unique
  ON exams (class_id, quarter, slot)
  WHERE slot IS NOT NULL;

-- Manual quiz scores: a learner with no cellphone answers on paper and
-- the teacher encodes the score. It is stored as an attempt with
-- source 'manual' (no answers), landing in the same Written Works
-- column as the online scores. Every existing attempt is online.
ALTER TABLE quiz_attempts
  ADD COLUMN source TEXT NOT NULL DEFAULT 'online'
  CHECK (source IN ('online', 'manual'));
