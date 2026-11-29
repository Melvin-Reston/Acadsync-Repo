-- AcadSync Batch 13 fix 16: a learner's middle name or middle initial.
--
-- DepEd class lists name a learner "SURNAME, Given Name(s) Middle Initial",
-- for example "AGUINALDO, JOHN SEN B." The database keeps first_name and
-- last_name split (every page sorts by surname and prints "Last, First"),
-- so the middle name gets its own optional column instead of a single
-- full_name column. Existing learners get NULL: no data changes, and the
-- middle name is shown only when one is on file.

ALTER TABLE learners ADD COLUMN IF NOT EXISTS middle_name TEXT;
