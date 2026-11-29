-- 023: senior high strand on a class. Grades 11 and 12 are senior
-- high, and a senior high class belongs to a strand (STEM, ABM, HUMSS,
-- GAS, TVL, Arts and Design, or Sports). The strand lives on the class,
-- not on the subject: the same subject can be taught in more than one
-- strand's section, and a class is one subject in one section.
-- The column stays nullable so classes added before this migration keep
-- working: a Grade 11 or 12 class added before it has no strand yet and
-- shows "No strand yet" until the teacher picks one when editing it.
-- The API refuses a new or edited Grade 11/12 class with no strand, and
-- refuses a strand on Grades 7-10, so the column can only hold a strand
-- where one belongs.
ALTER TABLE classes ADD COLUMN IF NOT EXISTS strand TEXT
  CHECK (strand IS NULL OR strand IN ('STEM', 'ABM', 'HUMSS', 'GAS', 'TVL', 'ARTS_DESIGN', 'SPORTS'));
