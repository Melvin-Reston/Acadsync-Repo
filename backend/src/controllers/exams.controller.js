// Paper exam checker (Batch 10): a teacher makes a paper exam for one
// class and one period, enters one answer key for the whole exam, prints
// one answer sheet per learner, and checks each sheet from a photo of
// the shaded circles. The photo is read in the browser; nothing about
// the photo is sent to the server. What the server saves is the
// teacher-reviewed answers, and the score is always recomputed here
// from the stored answer key — a score sent by the browser is never
// trusted. An exam fills one blank Examinations slot in the Grades
// page — Summative Test 1, Summative Test 2, or the Term Exam (only
// two summative tests and one term exam per class and term), or the
// single Quarterly Assessment slot under DO 8 (Batch 13 fix 34).
// Exams created before fix 34 have no slot and keep their own
// "Exam N" column exactly as before.
//
// One choice count per question: every question carries its own
// 2 to 5 choices (a 2-choice question may be True/False), so the key
// is one entry per question holding its choices and its correct
// position, and the printed sheet has as many circles in a row as
// that question has choices. Once any sheet has been saved, the key,
// the question count and the points can no longer change: a saved
// score was computed under them, and changing them underneath it
// would rewrite history.
const db = require('../db');
const { badRequest, notFound, conflict } = require('../utils/httpError');
const { sendCsv } = require('../utils/csv');
const { findClass } = require('./classes.controller');
const grading = require('../utils/grading');
const grades = require('./grades.controller');

// ---------- Small helpers ----------

function normalizeQuestions(value, questionCount) {
  const raw = Array.isArray(value) ? value : [];
  const questions = raw.map((entry) => ({
    choices: Number.isInteger(entry.choices) ? entry.choices : 4,
    correct: Number.isInteger(entry.correct) ? entry.correct : null,
    kind: entry.kind === 'true_false' ? 'true_false' : 'mcq',
  }));
  // A question past the exam's count is dropped; a short list is
  // padded with the default 4-choice question, so the sheet and the
  // reader always have one entry per question.
  const padded = questions.slice(0, questionCount);
  while (padded.length < questionCount) padded.push({ choices: 4, correct: null, kind: 'mcq' });
  return padded;
}

function keyIsComplete(exam) {
  const questions = Array.isArray(exam.questions) ? exam.questions : [];
  return questions.length === exam.question_count && questions.every((entry) => Number.isInteger(entry.correct));
}

// The manual (open-ended) portion (fix 35): parts checked by hand,
// e.g. Identification 10 + Essay 10. Empty on exams without one.
function normalizeManualParts(value) {
  if (!Array.isArray(value)) return [];
  return value.map((part) => ({
    label: String(part.label || '').trim(),
    max_points: Number(part.max_points) || 0,
  }));
}

function mcTotalPoints(exam) {
  return exam.question_count * exam.points_each;
}

function manualTotalPoints(exam) {
  return normalizeManualParts(exam.manual_parts).reduce((sum, part) => sum + part.max_points, 0);
}

// The whole exam: shaded circles plus the manual portion. This is the
// grade column's highest possible score.
function totalPoints(exam) {
  return mcTotalPoints(exam) + manualTotalPoints(exam);
}

// Manual scores from the teacher: one entry per manual part, null
// while not yet entered. Anything else is refused, never guessed.
function validateManualScores(exam, manualScores) {
  const parts = normalizeManualParts(exam.manual_parts);
  if (!Array.isArray(manualScores) || manualScores.length !== parts.length) {
    throw badRequest(`Give a score for each of the ${parts.length} manual parts (blank while not yet checked).`, {
      errors: { manual_scores: 'One score per manual part.' },
    });
  }
  manualScores.forEach((score, index) => {
    if (score !== null && (score < 0 || score > parts[index].max_points)) {
      throw badRequest(`The ${parts[index].label} score cannot be more than ${parts[index].max_points}.`, {
        errors: { manual_scores: `${parts[index].label}: at most ${parts[index].max_points}.` },
      });
    }
  });
  return manualScores;
}

function manualScoresComplete(exam, manualScores) {
  const parts = normalizeManualParts(exam.manual_parts);
  if (parts.length === 0) return true;
  return Array.isArray(manualScores) && manualScores.length === parts.length && manualScores.every((score) => score !== null);
}

// ---------- Examinations slots (Batch 13 fix 34) ----------
// The slots a class offers depend on its grading profile. Each slot is
// the standard Examinations column of the same name, with its standard
// share of the component. A slot can be chosen only while it is blank:
// no other exam occupies it for that class and term, and its column
// holds no manually encoded scores.
const SLOT_DEFS = {
  summative_1: { slot: 'summative_1', label: 'Summative Test 1', sub_weight: 30, position: 1 },
  summative_2: { slot: 'summative_2', label: 'Summative Test 2', sub_weight: 30, position: 2 },
  term_exam: { slot: 'term_exam', label: 'Term Exam', sub_weight: 40, position: 3 },
  quarterly_assessment: { slot: 'quarterly_assessment', label: 'Quarterly Assessment', sub_weight: null, position: 1 },
};

function slotsForProfile(profile) {
  return profile.code === 'do8_2015'
    ? [SLOT_DEFS.quarterly_assessment]
    : [SLOT_DEFS.summative_1, SLOT_DEFS.summative_2, SLOT_DEFS.term_exam];
}

function slotLabel(slot) {
  return slot && SLOT_DEFS[slot] ? SLOT_DEFS[slot].label : null;
}

function examShape(row) {
  const questions = normalizeQuestions(row.questions, row.question_count);
  return {
    id: row.id,
    teacher_id: row.teacher_id,
    class_id: row.class_id,
    quarter: row.quarter,
    slot: row.slot || null,
    slot_label: slotLabel(row.slot),
    exam_number: row.exam_number,
    title: row.title,
    instructions: row.instructions,
    question_count: row.question_count,
    points_each: row.points_each,
    questions,
    key_complete: questions.every((entry) => Number.isInteger(entry.correct)),
    manual_parts: normalizeManualParts(row.manual_parts),
    mc_total_points: row.question_count * row.points_each,
    manual_total_points: manualTotalPoints(row),
    total_points: totalPoints(row),
    pending_count: Number(row.pending_count || 0),
    grade_column_id: row.grade_column_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
    subject_name: row.subject_name,
    grade_level: row.grade_level,
    section_name: row.section_name,
    academic_year: row.academic_year,
    scan_count: Number(row.scan_count || 0),
  };
}

const EXAM_SELECT = `
  SELECT e.id, e.teacher_id, e.class_id, e.quarter, e.slot, e.exam_number, e.title,
         e.instructions, e.question_count,
         e.points_each, e.questions, e.manual_parts, e.grade_column_id,
         e.created_at, e.updated_at,
         s.name AS subject_name, c.grade_level, c.section_name, c.academic_year,
         (SELECT COUNT(*)::int FROM exam_scans es WHERE es.exam_id = e.id) AS scan_count,
         (SELECT COUNT(*)::int FROM exam_scans es WHERE es.exam_id = e.id AND es.checking_status = 'pending') AS pending_count
    FROM exams e
    JOIN classes c ON c.id = e.class_id
    JOIN subjects s ON s.id = c.subject_id`;

// One exam of the signed-in teacher, with its class. An id from the
// request can never reach another teacher's exam.
async function findExam(id, teacherId, client = db) {
  const result = await client.query(`${EXAM_SELECT} WHERE e.id = $1 AND e.teacher_id = $2`, [id, teacherId]);
  if (result.rowCount === 0) throw notFound('Exam not found.');
  return examShape(result.rows[0]);
}

async function scanCount(client, examId) {
  const result = await client.query('SELECT COUNT(*)::int AS count FROM exam_scans WHERE exam_id = $1', [examId]);
  return result.rows[0].count;
}

// The grading profile of the exam's class, and a refusal when the period
// does not exist under it (Term 4 under DO 015, which has three terms).
async function checkExamPeriod(client, classId, quarter) {
  const profile = await grading.getClassGradingProfile(client, classId);
  if (!profile.periods.includes(quarter)) {
    throw badRequest(
      `${profile.periodLabel} ${quarter} does not exist under ${profile.label}. This year has ${profile.periodLabel}s ${profile.periods.join(', ')}.`,
      { errors: { quarter: `Choose ${profile.periodLabel.toLowerCase()} ${profile.periods.join(', ')}.` } }
    );
  }
  return profile;
}

// The key and the setup can change only while no sheet has been saved.
async function assertExamEditable(client, examId) {
  const count = await scanCount(client, examId);
  if (count > 0) {
    throw badRequest(
      `${count} sheet${count === 1 ? ' has' : 's have'} already been saved for this exam, so its answer key and setup can no longer be changed. Delete every checked sheet first if the exam itself was wrong.`,
      { errors: { questions: 'This exam already has saved sheets.' } }
    );
  }
}

// The standard column behind one slot, from the columns that exist.
// DO 015 slot columns carry their label; the DO 8 Quarterly Assessment
// column is the first Examinations column (labelled, or QA1 by
// position). A legacy "Exam N" column is never a slot column.
function slotColumnOf(columns, def) {
  const ex = columns.filter((column) => column.component === 'EX');
  if (def.slot === 'quarterly_assessment') {
    return (
      ex.find((column) => column.label === def.label) ||
      ex.find((column) => !column.label && column.position === 1) ||
      null
    );
  }
  return ex.find((column) => column.label === def.label) || null;
}

// Which slots are blank for one class and term. A slot is taken when
// another exam occupies it, or when its column already holds manually
// encoded scores (scores written by an exam belong to that exam, so a
// column linked to an exam is judged by the exam rule, not this one).
// excludeExamId is the exam being edited: its own slot stays available
// to itself. Read-only: a period never opened in Grades has no columns
// yet, and every slot is blank.
async function slotAvailability(client, classId, quarter, profile, excludeExamId = null, excludeQuizId = null) {
  const defs = slotsForProfile(profile);
  const columns = await grades.listColumns(client, classId, quarter, profile.code);
  // One slot, one exam, whichever format (fix 36): a paper exam and an
  // online exam (a quizzes row with kind 'online_exam') occupy a slot
  // the same way, so both tables are checked here and either create
  // path refuses a slot the other format already holds.
  const occupants = await client.query(
    `SELECT id, slot, title, 'paper' AS format FROM exams
      WHERE class_id = $1 AND quarter = $2 AND slot IS NOT NULL
     UNION ALL
     SELECT id, slot, title, 'online' AS format FROM quizzes
      WHERE class_id = $1 AND quarter = $2 AND kind = 'online_exam' AND slot IS NOT NULL`,
    [classId, quarter]
  );
  const occupantBySlot = new Map(occupants.rows.map((row) => [row.slot, row]));

  const slots = [];
  for (const def of defs) {
    const occupant = occupantBySlot.get(def.slot);
    const isSelf =
      occupant &&
      ((occupant.format === 'paper' && occupant.id === excludeExamId) ||
        (occupant.format === 'online' && occupant.id === excludeQuizId));
    if (occupant && !isSelf) {
      slots.push({ slot: def.slot, label: def.label, available: false, reason: 'Already has an exam' });
      continue;
    }
    const column = slotColumnOf(columns, def);
    if (column && !(excludeExamId && column.exam_id === excludeExamId) && !(excludeQuizId && column.quiz_id === excludeQuizId)) {
      const scored = await client.query(
        'SELECT EXISTS (SELECT 1 FROM grade_scores WHERE column_id = $1) AS has_scores',
        [column.id]
      );
      if (scored.rows[0].has_scores) {
        slots.push({
          slot: def.slot,
          label: def.label,
          available: false,
          reason: 'Already has scores in Grades',
        });
        continue;
      }
    }
    slots.push({ slot: def.slot, label: def.label, available: true, reason: null });
  }
  return slots;
}

// Refuse a slot that this class's profile does not offer, or that is
// not blank. The database unique index is the backstop for two creates
// at the same moment; this check gives the plain message first.
async function assertSlotBlank(client, classId, quarter, profile, slot, excludeExamId = null, excludeQuizId = null) {
  const defs = slotsForProfile(profile);
  if (!defs.some((def) => def.slot === slot)) {
    throw badRequest(
      profile.code === 'do8_2015'
        ? 'This class uses DO 8, so the exam fills the Quarterly Assessment slot.'
        : 'Choose which slot this exam fills: Summative Test 1, Summative Test 2, or Term Exam.',
      { errors: { slot: 'Choose a blank slot for this class.' } }
    );
  }
  const slots = await slotAvailability(client, classId, quarter, profile, excludeExamId, excludeQuizId);
  const chosen = slots.find((entry) => entry.slot === slot);
  if (!chosen.available) {
    throw conflict(
      chosen.reason === 'Already has an exam'
        ? `${chosen.label} already has an exam for this class in this period. Choose a blank slot.`
        : `${chosen.label} already has scores in Grades for this class in this period. Choose a blank slot.`,
      { errors: { slot: `${chosen.label}: ${chosen.reason.toLowerCase()}.` } }
    );
  }
}

// Link a slot exam to its standard column, creating the record's
// standard columns first when the period was never opened in Grades,
// and recreating the slot column (standard label and share, in its
// standard position) when the teacher had deleted it. The column keeps
// whatever share the teacher set; only its highest possible score
// becomes the exam's total points. The slot is reserved from creation,
// so this runs when the exam is created, not at the first sheet.
async function linkSlotColumn(client, exam, profile, options = {}) {
  // The online exam (fix 36) links the same standard slot column; its
  // row lives in quizzes and its total is the sum of its questions, so
  // the caller names the table and the total. Paper exams keep the
  // defaults and behave exactly as before.
  const table = options.table === 'quizzes' ? 'quizzes' : 'exams';
  const examTotal = options.total !== undefined ? options.total : totalPoints(exam);
  const def = SLOT_DEFS[exam.slot];
  const columns = await grades.ensureColumns(client, exam.class_id, exam.quarter, profile);
  let column = slotColumnOf(columns, def);
  if (!column) {
    // Recreate in the standard position, shifting later Examinations
    // columns right so Summative Test 1 never prints after Term Exam.
    const ex = columns.filter((entry) => entry.component === 'EX');
    const position = Math.min(def.position, ex.length + 1);
    await client.query(
      `UPDATE grade_columns SET position = position + 1000
        WHERE class_id = $1 AND quarter = $2 AND component = 'EX' AND position >= $3`,
      [exam.class_id, exam.quarter, position]
    );
    await client.query(
      `UPDATE grade_columns SET position = position - 999
        WHERE class_id = $1 AND quarter = $2 AND component = 'EX' AND position >= 1000`,
      [exam.class_id, exam.quarter]
    );
    const inserted = await client.query(
      `INSERT INTO grade_columns (class_id, quarter, component, position, highest_possible, sub_weight, label)
       VALUES ($1, $2, 'EX', $3, $4, $5, $6) RETURNING id`,
      [exam.class_id, exam.quarter, position, examTotal, def.sub_weight, def.label]
    );
    column = { id: inserted.rows[0].id };
    if (def.sub_weight !== null && ex.length > 0) {
      // Deleting the column had rescaled the remaining shares to 100;
      // scale them back into what is left beside the restored share,
      // so the shares add up to 100 again.
      const rest = ex.reduce((sum, entry) => sum + (Number(entry.sub_weight) || 0), 0);
      if (rest > 0) {
        const target = 100 - def.sub_weight;
        let assigned = 0;
        const scaled = ex.map((entry) => {
          const weight = Math.round(((Number(entry.sub_weight) || 0) / rest) * target * 100) / 100;
          assigned += weight;
          return { id: entry.id, weight };
        });
        const drift = Math.round((target - assigned) * 100) / 100;
        if (drift !== 0 && scaled.length > 0) {
          const largest = scaled.reduce((a, b) => (b.weight > a.weight ? b : a));
          largest.weight = Math.round((largest.weight + drift) * 100) / 100;
        }
        for (const entry of scaled) {
          await client.query('UPDATE grade_columns SET sub_weight = $1 WHERE id = $2', [entry.weight, entry.id]);
        }
      }
    }
  } else {
    await client.query('UPDATE grade_columns SET highest_possible = $1, updated_at = NOW() WHERE id = $2', [
      examTotal,
      column.id,
    ]);
  }
  await client.query(`UPDATE ${table} SET grade_column_id = $1, updated_at = NOW() WHERE id = $2`, [column.id, exam.id]);
  return column.id;
}

// Free a slot column an exam is leaving (slot change or deletion): the
// standard column stays, its highest possible goes back to the standard
// 50, and manually typed scores in it stay — they are the teacher's
// encoding, and they keep the slot non-blank for the next exam. When a
// remaining manual score is over 50 the highest possible stays high
// enough to hold it, so no saved score is ever over its column.
async function releaseSlotColumn(client, columnId) {
  if (!columnId) return;
  const remaining = await client.query(
    'SELECT COALESCE(MAX(score), 0)::numeric AS highest FROM grade_scores WHERE column_id = $1',
    [columnId]
  );
  const highest = Math.max(50, Number(remaining.rows[0].highest));
  await client.query('UPDATE grade_columns SET highest_possible = $1, updated_at = NOW() WHERE id = $2', [
    highest,
    columnId,
  ]);
}

// The Examinations column a checked exam writes its scores into. A slot
// exam is linked to its standard slot column from creation; a legacy
// exam (no slot, created before fix 34) keeps the old behaviour: the
// first saved sheet creates the standard columns first, then appends
// one column labelled with the exam number, share 0 under DO 015.
async function ensureExamColumn(client, exam, profile) {
  if (exam.grade_column_id) return exam.grade_column_id;
  const klass = await findClass(exam.class_id, exam.teacher_id, client);
  if (exam.slot) {
    const columnId = await linkSlotColumn(client, exam, profile);
    await grades.clearSubmission(client, exam.class_id, exam.quarter, klass.academic_year);
    return columnId;
  }
  const columns = await grades.ensureColumns(client, exam.class_id, exam.quarter, profile);
  const position = columns.filter((column) => column.component === 'EX').length + 1;
  const subWeight = profile.transmutation === 'do8' ? null : 0;
  const inserted = await client.query(
    `INSERT INTO grade_columns (class_id, quarter, component, position, highest_possible, sub_weight, label)
     VALUES ($1, $2, 'EX', $3, $4, $5, $6) RETURNING id`,
    [exam.class_id, exam.quarter, position, totalPoints(exam), subWeight, `Exam ${exam.exam_number}`]
  );
  const columnId = inserted.rows[0].id;
  await client.query('UPDATE exams SET grade_column_id = $1, updated_at = NOW() WHERE id = $2', [columnId, exam.id]);
  await grades.clearSubmission(client, exam.class_id, exam.quarter, klass.academic_year);
  return columnId;
}

// The learner in the exam's school, enrolled in the exam's class. A
// Learner ID of another school, or of a learner not in this class, is
// simply not found — never the row.
async function findExamLearner(client, exam, learnerId) {
  const school = await client.query('SELECT school_id FROM teachers WHERE id = $1', [exam.teacher_id]);
  const schoolId = school.rows[0] ? school.rows[0].school_id : null;
  const found = await client.query('SELECT id FROM learners WHERE id = $1 AND school_id = $2', [learnerId, schoolId]);
  if (found.rowCount === 0) throw notFound('Learner not found.');
  const enrolled = await client.query('SELECT 1 FROM class_learners WHERE class_id = $1 AND learner_id = $2', [exam.class_id, learnerId]);
  if (enrolled.rowCount === 0) throw notFound('This learner is not enrolled in this class.');
  return found.rows[0];
}

// ---------- Teacher: exams ----------

// GET /api/teacher/exams?class_id=&quarter=&academic_year=
async function listExams(req, res) {
  const { class_id, quarter, academic_year } = req.valid.query;
  const where = ['e.teacher_id = $1'];
  const params = [req.teacher.id];
  if (class_id) {
    params.push(class_id);
    where.push(`e.class_id = $${params.length}`);
  }
  if (quarter) {
    params.push(quarter);
    where.push(`e.quarter = $${params.length}`);
  }
  if (academic_year) {
    params.push(academic_year);
    where.push(`c.academic_year = $${params.length}`);
  }
  const result = await db.query(
    `${EXAM_SELECT} WHERE ${where.join(' AND ')} ORDER BY c.academic_year DESC, s.name, c.section_name, e.quarter, e.exam_number, e.id`,
    params
  );
  res.json({ items: result.rows.map(examShape) });
}

// GET /api/teacher/exams/slots?class_id=&quarter=&exclude_exam_id=
// The Examinations slots this class and period offers, and which of
// them are still blank, so the create/edit form never guesses: a slot
// with an exam or with manually encoded scores is shown taken, with
// the reason.
async function listExamSlots(req, res) {
  const { class_id, quarter, exclude_exam_id, exclude_online_exam_id } = req.valid.query;
  const klass = await findClass(class_id, req.teacher.id);
  const profile = await checkExamPeriod(db, class_id, quarter);
  const slots = await slotAvailability(db, class_id, quarter, profile, exclude_exam_id || null, exclude_online_exam_id || null);
  res.json({
    slots,
    grading: grading.gradingInfo(profile, klass.academic_year),
    period_label: profile.periodLabel,
  });
}

// POST /api/teacher/exams
// An exam starts with an empty answer key: the teacher enters the key
// next — one choice count and one correct answer per question — then
// prints the sheets. No sheet can be saved until the key is complete.
// The chosen slot is reserved at creation: the exam is linked to the
// slot's standard column straight away, so no second exam can claim
// it and the Grades page shows whose column it is.
async function createExam(req, res) {
  const { class_id, quarter, slot, exam_number, title, instructions, question_count, points_each, manual_parts } = req.valid.body;
  const klass = await findClass(class_id, req.teacher.id);
  const profile = await checkExamPeriod(db, class_id, quarter);

  let exam;
  try {
    exam = await db.withTransaction(async (client) => {
      await assertSlotBlank(client, class_id, quarter, profile, slot);
      const inserted = await client.query(
        `INSERT INTO exams (teacher_id, class_id, quarter, slot, exam_number, title, instructions, question_count, points_each, manual_parts)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb) RETURNING id`,
        [
          req.teacher.id,
          class_id,
          quarter,
          slot,
          exam_number,
          title,
          instructions,
          question_count,
          points_each,
          JSON.stringify(normalizeManualParts(manual_parts)),
        ]
      );
      const created = await findExam(inserted.rows[0].id, req.teacher.id, client);
      await linkSlotColumn(client, created, profile);
      await grades.clearSubmission(client, class_id, quarter, klass.academic_year);
      return findExam(created.id, req.teacher.id, client);
    });
  } catch (error) {
    if (error && error.code === '23505') {
      if (error.constraint === 'exams_class_quarter_slot_unique') {
        throw conflict(
          `${slotLabel(slot)} already has an exam for ${klass.subject_name} · ${klass.section_name} in this period. Choose a blank slot.`,
          { errors: { slot: `${slotLabel(slot)}: already has an exam.` } }
        );
      }
      throw conflict(
        `Exam ${exam_number} already exists for ${klass.subject_name} · ${klass.section_name} in this period. Choose another exam number.`,
        { errors: { exam_number: 'This exam number is already used for this class and period.' } }
      );
    }
    throw error;
  }
  res.status(201).json({ exam });
}

// GET /api/teacher/exams/:id  (add ?format=csv to download the results)
// The exam, its answer key, every checked sheet, the full roster with
// who has been checked, and how each question went.
async function getExam(req, res) {
  const { id } = req.valid.params;
  const exam = await findExam(id, req.teacher.id);
  const profile = await grading.getClassGradingProfile(db, exam.class_id);

  const roster = await db.query(
    `SELECT l.id, l.first_name, l.middle_name, l.last_name, l.learner_id, l.sex,
            sc.id AS scan_id, sc.score::text AS score, sc.mc_score::text AS mc_score,
            sc.manual_scores, sc.checking_status,
            sc.total_points::text AS total_points, sc.source, sc.updated_at
       FROM class_learners cl JOIN learners l ON l.id = cl.learner_id
       LEFT JOIN exam_scans sc ON sc.exam_id = $1 AND sc.learner_id = l.id
      WHERE cl.class_id = $2 ORDER BY CASE WHEN l.sex = 'Male' THEN 0 ELSE 1 END, l.last_name, l.first_name, l.middle_name, l.id`,
    [id, exam.class_id]
  );

  if (req.valid.query && req.valid.query.format === 'csv') {
    const safe = (value) => String(value).replace(/[^A-Za-z0-9]+/g, '-').toLowerCase();
    const manualColumns = exam.manual_parts.map((part, index) => ({
      header: `${part.label} (/${part.max_points})`,
      value: (row) =>
        Array.isArray(row.manual_scores) && row.manual_scores[index] !== null && row.manual_scores[index] !== undefined
          ? row.manual_scores[index]
          : '',
    }));
    sendCsv(
      res,
      `exam-${exam.exam_number}-${safe(exam.subject_name)}-${safe(exam.section_name)}.csv`,
      [
        { header: 'Learner', value: (row) => `${row.last_name}, ${row.first_name}${row.middle_name ? ` ${row.middle_name}` : ''}` },
        { header: 'Learner ID', value: (row) => row.learner_id },
        { header: 'Sex', value: (row) => row.sex },
        // A pending sheet has no final score yet: blank, with the
        // shaded-circle subtotal in its own column.
        { header: 'Score', value: (row) => (row.score === null || row.checking_status === 'pending' ? '' : row.score) },
        { header: 'Total points', value: (row) => totalPoints(exam) },
        ...(exam.manual_parts.length > 0
          ? [
              { header: `Shaded circles (/${exam.mc_total_points})`, value: (row) => (row.mc_score === null ? '' : row.mc_score) },
              ...manualColumns,
            ]
          : []),
        {
          header: 'Checking status',
          value: (row) => (row.checking_status === 'pending' ? 'Pending manual scores' : row.scan_id ? 'Complete' : ''),
        },
        { header: 'Checked from', value: (row) => (row.source ? row.source : '') },
        { header: 'Updated at', value: (row) => (row.updated_at ? new Date(row.updated_at).toISOString() : '') },
      ],
      roster.rows.map((row) => ({
        ...row,
        score: row.score === null ? null : Number(row.score),
        mc_score: row.mc_score === null ? null : Number(row.mc_score),
      }))
    );
    return;
  }

  const scans = await db.query(
    `SELECT sc.id, sc.learner_id, l.first_name, l.middle_name, l.last_name, l.learner_id AS learner_code,
            sc.score::text AS score, sc.mc_score::text AS mc_score, sc.manual_scores, sc.checking_status,
            sc.total_points::text AS total_points, sc.answers, sc.source,
            sc.created_at, sc.updated_at
       FROM exam_scans sc JOIN learners l ON l.id = sc.learner_id
      WHERE sc.exam_id = $1 ORDER BY sc.updated_at, sc.id`,
    [id]
  );
  const scanRows = scans.rows.map((row) => ({
    id: row.id,
    learner_id: row.learner_id,
    first_name: row.first_name,
    middle_name: row.middle_name,
    last_name: row.last_name,
    learner_code: row.learner_code,
    score: Number(row.score),
    mc_score: row.mc_score === null ? Number(row.score) : Number(row.mc_score),
    manual_scores: row.manual_scores,
    checking_status: row.checking_status,
    total_points: Number(row.total_points),
    answers: row.answers,
    source: row.source,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }));

  // How each question went: right answers over checked sheets.
  const questions = exam.questions;
  const questionStats = Array.from({ length: exam.question_count }, (_, index) => {
    const correct = scanRows.filter((scan) => scan.answers[index] && scan.answers[index].selected === questions[index].correct).length;
    return { position: index + 1, attempts: scanRows.length, correct };
  });

  res.json({
    exam,
    grading: grading.gradingInfo(profile, exam.academic_year),
    roster: roster.rows.map((row) => ({
      id: row.id,
      first_name: row.first_name,
      middle_name: row.middle_name,
      last_name: row.last_name,
      learner_id: row.learner_id,
      sex: row.sex,
      scan:
        row.scan_id === null
          ? null
          : {
              id: row.scan_id,
              score: Number(row.score),
              mc_score: row.mc_score === null ? Number(row.score) : Number(row.mc_score),
              manual_scores: row.manual_scores,
              checking_status: row.checking_status,
              total_points: Number(row.total_points),
              source: row.source,
              updated_at: row.updated_at,
            },
    })),
    scans: scanRows,
    question_stats: questionStats,
  });
}

// ---------- Teacher: Test Item Analysis (Batch 12) ----------
//
// The analysis is computed here, from the saved checked sheets, every
// time it is read — it is never stored. Checking or re-checking a
// sheet therefore updates the analysis by itself, with no separate
// "generate" step and no second copy of the answers to go stale.
//
// Grouping follows the method printed on the teacher's Test Item
// Analysis sheet: the checked papers are ranked by total score and
// split at the median, upper group above it, lower group below it.
// A tie at the median is split by name order (last name, first name,
// Learner ID) so the same sheets always give the same groups — the
// sheet's "assigned by chance" cannot be reproduced on demand. With
// an odd number of takers the upper group takes the extra paper.
// Difficulty uses only the two groups, as on the sheet:
//   p = (correct in upper + correct in lower) / (upper size + lower size)
// Discrimination is the difference of the two groups' correct rates:
//   D = upper correct / upper size - lower correct / lower size
// which is the sheet's (upper - lower) / group size when the groups
// are equal. A distractor is judged on two rules from the sheet:
// it should be chosen by at least 5% of takers, and by more
// lower-group than upper-group learners.
function round2(value) {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function difficultyBand(p) {
  if (p >= 0.81) return { label: 'Very Easy', action: 'Reject/Revise' };
  if (p >= 0.61) return { label: 'Easy', action: 'Retain' };
  if (p >= 0.41) return { label: 'Moderately Difficult', action: 'Retain' };
  if (p >= 0.21) return { label: 'Difficult', action: 'Retain' };
  return { label: 'Very Difficult', action: 'Reject/Revise' };
}

function discriminationBand(d) {
  if (d === null) return { label: '—', action: '—' };
  if (d >= 0.5) return { label: 'Very Good Item', action: 'Retain' };
  if (d >= 0.4) return { label: 'Good Item; Very Usable', action: 'Retain' };
  if (d >= 0.3) return { label: 'Fair Quality; Usable Item', action: 'Retain' };
  if (d >= 0.2) return { label: 'Potentially Poor Item', action: 'Revise' };
  return { label: 'Potentially Very Poor', action: 'Reject' };
}

function optionLabel(index, kind) {
  if (kind === 'true_false') return index === 0 ? 'True' : 'False';
  return String.fromCharCode(65 + index);
}

// GET /api/teacher/exams/:id/item-analysis
// The exam, the school header for the printout, the two groups, one
// row per question, and the summary counts — all from the saved
// checked sheets. No migration: exam_scans.answers already holds one
// reviewed answer per question per learner.
async function getItemAnalysis(req, res) {
  const { id } = req.valid.params;
  const exam = await findExam(id, req.teacher.id);
  const profile = await grading.getClassGradingProfile(db, exam.class_id);

  const headerResult = await db.query(
    `SELECT t.first_name, t.last_name, t.region, t.division, t.deped_school_id,
            t.school_head_name, s.name AS school_name, s.city_region AS school_city_region,
            (s.seal_data IS NOT NULL) AS has_school_seal
       FROM teachers t JOIN schools s ON s.id = t.school_id WHERE t.id = $1`,
    [req.teacher.id]
  );
  const headerRow = headerResult.rows[0] || {};
  const header = {
    teacher_name: headerRow.first_name ? `${headerRow.first_name} ${headerRow.last_name}` : null,
    school_name: headerRow.school_name || null,
    school_city_region: headerRow.school_city_region || null,
    region: headerRow.region || null,
    division: headerRow.division || null,
    deped_school_id: headerRow.deped_school_id || null,
    school_head_name: headerRow.school_head_name || null,
    // The print header shows the school's own seal (uploaded on the
    // Dashboard), never the DepEd seal.
    has_school_seal: Boolean(headerRow.has_school_seal),
  };

  const rosterResult = await db.query('SELECT COUNT(*)::int AS count FROM class_learners WHERE class_id = $1', [exam.class_id]);
  const rosterSize = rosterResult.rows[0].count;

  const scansResult = await db.query(
    `SELECT sc.learner_id, l.first_name, l.middle_name, l.last_name, l.learner_id AS learner_code,
            COALESCE(sc.mc_score, sc.score)::text AS score, sc.answers
       FROM exam_scans sc JOIN learners l ON l.id = sc.learner_id
      WHERE sc.exam_id = $1`,
    [id]
  );
  const takers = scansResult.rows
    .map((row) => ({
      learner_id: row.learner_id,
      first_name: row.first_name,
      middle_name: row.middle_name,
      last_name: row.last_name,
      learner_code: row.learner_code,
      score: Number(row.score),
      answers: Array.isArray(row.answers) ? row.answers : [],
    }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const name = `${a.last_name} ${a.first_name}`.localeCompare(`${b.last_name} ${b.first_name}`);
      if (name !== 0) return name;
      return String(a.learner_code).localeCompare(String(b.learner_code)) || a.learner_id - b.learner_id;
    });
  const takerCount = takers.length;
  const upperSize = Math.ceil(takerCount / 2);
  const upper = takers.slice(0, upperSize);
  const lower = takers.slice(upperSize);
  const groupSize = upperSize + lower.length;
  // The analysis is about the shaded-circle questions only, so it
  // ranks and averages by that subtotal even when the exam also has a
  // manual portion (fix 35).
  const total = mcTotalPoints(exam);
  const meanScore = takerCount === 0 ? null : round2(takers.reduce((sum, taker) => sum + taker.score, 0) / takerCount);
  const meanPercent = meanScore === null ? null : round2((meanScore / total) * 100);

  const items = [];
  const difficultyCounts = {
    'Very Easy': 0,
    Easy: 0,
    'Moderately Difficult': 0,
    Difficult: 0,
    'Very Difficult': 0,
  };
  const discriminationCounts = {
    'Very Good Item': 0,
    'Good Item; Very Usable': 0,
    'Fair Quality; Usable Item': 0,
    'Potentially Poor Item': 0,
    'Potentially Very Poor': 0,
  };
  const distractorCounts = { retain: 0, rephrase: 0, replace: 0 };

  exam.questions.forEach((question, index) => {
    const countSelected = (group, choice) =>
      group.filter((taker) => {
        const answer = taker.answers[index];
        return answer && answer.selected === choice;
      }).length;
    const upperCorrect = countSelected(upper, question.correct);
    const lowerCorrect = countSelected(lower, question.correct);
    const totalCorrect = upperCorrect + lowerCorrect;
    const blankCount = takers.filter((taker) => {
      const answer = taker.answers[index];
      return !answer || answer.selected === null || answer.selected === undefined;
    }).length;
    const difficulty = groupSize === 0 ? null : round2(totalCorrect / groupSize);
    const diffBand = difficulty === null ? { label: '—', action: '—' } : difficultyBand(difficulty);
    const discrimination =
      lower.length === 0 ? null : round2(upperCorrect / upperSize - lowerCorrect / lower.length);
    const discBand = discriminationBand(discrimination);
    if (difficulty !== null) difficultyCounts[diffBand.label] += 1;
    if (discrimination !== null) discriminationCounts[discBand.label] += 1;

    const distractors = Array.from({ length: question.choices }, (_, choice) => {
      const upperCount = countSelected(upper, choice);
      const lowerCount = countSelected(lower, choice);
      const optionTotal = upperCount + lowerCount;
      const plausibilityRatio = groupSize === 0 ? 0 : optionTotal / groupSize;
      const isCorrect = Number.isInteger(question.correct) && choice === question.correct;
      let remark;
      let action;
      if (isCorrect) {
        remark = 'Correct Answer';
        action = 'Correct Answer';
      } else if (optionTotal === 0) {
        remark = 'Replace or rewrite: non-functioning distractor';
        action = 'Replace or rewrite';
      } else if (plausibilityRatio < 0.05) {
        remark = 'Replace or rewrite: Option is too obvious, absurd, or unappealing.';
        action = 'Replace or rewrite';
      } else if (upperCount > lowerCount) {
        remark = 'Rephrase or check for trick wording: Option is misleading, double-keyed, or rewards partial misinterpretations.';
        action = 'Rephrase or check';
      } else if (lowerCount > upperCount) {
        remark = 'Retain: Good distractor';
        action = 'Retain';
      } else {
        remark = 'Retain: Plausible and meaningful distractor';
        action = 'Retain';
      }
      // The print form splits the combined remark into its two
      // judgements: plausibility (was the option chosen at all, and
      // by at least 5%?) and direction (which group chose it more?).
      // The combined remark and action above stay as they are: the
      // screen table and the summary counts use them.
      let plausibilityRemark;
      let directionRemark;
      if (isCorrect) {
        plausibilityRemark = 'Correct Answer';
        directionRemark = '—';
      } else if (optionTotal === 0) {
        plausibilityRemark = 'Replace or rewrite: non-functioning distractor';
        directionRemark = '—';
      } else {
        plausibilityRemark =
          plausibilityRatio < 0.05
            ? 'Replace or rewrite: Option is too obvious, absurd, or unappealing.'
            : 'Plausible';
        directionRemark =
          upperCount > lowerCount
            ? 'Rephrase or check for trick wording: Option is misleading, double-keyed, or rewards partial misinterpretations.'
            : lowerCount > upperCount
              ? 'Retain: Good distractor'
              : 'Retain: Plausible and meaningful distractor';
      }
      if (!isCorrect) {
        if (action === 'Retain') distractorCounts.retain += 1;
        else if (action === 'Rephrase or check') distractorCounts.rephrase += 1;
        else distractorCounts.replace += 1;
      }
      return {
        option_index: choice,
        label: optionLabel(choice, question.kind),
        is_correct: isCorrect,
        upper: upperCount,
        lower: lowerCount,
        total: optionTotal,
        plausibility: round2(plausibilityRatio),
        direction: upperCount - lowerCount,
        remark,
        action,
        plausibility_remark: plausibilityRemark,
        direction_remark: directionRemark,
      };
    });

    items.push({
      position: index + 1,
      kind: question.kind,
      choices: question.choices,
      correct: question.correct,
      correct_label: Number.isInteger(question.correct) ? optionLabel(question.correct, question.kind) : '—',
      upper_correct: upperCorrect,
      lower_correct: lowerCorrect,
      total_correct: totalCorrect,
      blank_count: blankCount,
      difficulty,
      difficulty_label: diffBand.label,
      difficulty_action: diffBand.action,
      discrimination,
      discrimination_label: discBand.label,
      discrimination_action: discBand.action,
      negative: discrimination !== null && discrimination < 0,
      distractors,
    });
  });

  const difficulties = items.map((item) => item.difficulty).filter((value) => value !== null);
  const maxDifficulty = difficulties.length ? Math.max(...difficulties) : null;
  const minDifficulty = difficulties.length ? Math.min(...difficulties) : null;

  res.json({
    exam,
    grading: grading.gradingInfo(profile, exam.academic_year),
    header,
    roster_size: rosterSize,
    takers: takerCount,
    groups: {
      method: 'median',
      upper_size: upperSize,
      lower_size: lower.length,
      tie_note:
        'Papers are ranked by total score and split at the median. A tie at the median is split by name order, so the same checked sheets always give the same groups.',
    },
    ready: takerCount >= 2,
    mean_score: meanScore,
    mean_percent: meanPercent,
    total_points: total,
    items,
    summary: {
      difficulty_counts: difficultyCounts,
      discrimination_counts: discriminationCounts,
      distractor_counts: distractorCounts,
      negative_items: items.filter((item) => item.negative).map((item) => item.position),
      most_learned: maxDifficulty === null ? [] : items.filter((item) => item.difficulty === maxDifficulty).map((item) => item.position),
      least_learned: minDifficulty === null ? [] : items.filter((item) => item.difficulty === minDifficulty).map((item) => item.position),
    },
  });
}

// PATCH /api/teacher/exams/:id  { title, instructions, and — before any
// sheet is saved — question_count, points_each, slot }
// Growing the question count pads the key with default 4-choice
// questions; shrinking it trims the key. The per-question choice
// counts live in the key itself and are changed with it, never here.
// Changing the setup keeps the linked column's highest possible score
// at the exam's total points; changing the slot revalidates that the
// new slot is blank, frees the old slot column, and links the new one.
async function updateExam(req, res) {
  const { id } = req.valid.params;
  const exam = await findExam(id, req.teacher.id);
  const body = req.valid.body;
  const setupChanging =
    body.question_count !== undefined || body.points_each !== undefined || body.manual_parts !== undefined;
  const slotChanging = body.slot !== undefined && body.slot !== exam.slot;

  const updated = await db.withTransaction(async (client) => {
    if (slotChanging) {
      if (!exam.slot) {
        throw badRequest(
          'This exam was created before slots, so it keeps its own Examinations column. Delete it and create a new exam to use a slot.',
          { errors: { slot: 'This exam has no slot to change.' } }
        );
      }
      await assertExamEditable(client, id);
      const profile = await checkExamPeriod(client, exam.class_id, exam.quarter);
      await assertSlotBlank(client, exam.class_id, exam.quarter, profile, body.slot, id);
      const klass = await findClass(exam.class_id, exam.teacher_id, client);
      // Free the old slot first, then claim the new one. The exam row
      // carries the new slot before linking, so the unique index and
      // the column link move together in this transaction.
      await releaseSlotColumn(client, exam.grade_column_id);
      await client.query('UPDATE exams SET slot = $1, grade_column_id = NULL, updated_at = NOW() WHERE id = $2', [
        body.slot,
        id,
      ]);
      const moved = await findExam(id, req.teacher.id, client);
      await linkSlotColumn(client, moved, profile);
      await grades.clearSubmission(client, exam.class_id, exam.quarter, klass.academic_year);
    }
    if (setupChanging) {
      await assertExamEditable(client, id);
      const nextCount = body.question_count !== undefined ? body.question_count : exam.question_count;
      const nextPoints = body.points_each !== undefined ? body.points_each : exam.points_each;
      const nextManualParts =
        body.manual_parts !== undefined ? normalizeManualParts(body.manual_parts) : exam.manual_parts;
      const resized = normalizeQuestions(exam.questions, nextCount);
      await client.query(
        `UPDATE exams
            SET question_count = $1, points_each = $2, questions = $3::jsonb, manual_parts = $4::jsonb, updated_at = NOW()
          WHERE id = $5`,
        [nextCount, nextPoints, JSON.stringify(resized), JSON.stringify(nextManualParts), id]
      );
      // The linked column's highest possible score is the exam's total
      // points (shaded circles plus manual portion), so it follows the
      // setup while no sheet is saved.
      const current = await findExam(id, req.teacher.id, client);
      if (current.grade_column_id) {
        await client.query('UPDATE grade_columns SET highest_possible = $1, updated_at = NOW() WHERE id = $2', [
          totalPoints(current),
          current.grade_column_id,
        ]);
      }
    }
    const sets = [];
    const params = [];
    if (body.title !== undefined) {
      params.push(body.title);
      sets.push(`title = $${params.length}`);
    }
    if (body.instructions !== undefined) {
      params.push(body.instructions);
      sets.push(`instructions = $${params.length}`);
    }
    if (sets.length > 0) {
      params.push(id);
      await client.query(`UPDATE exams SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${params.length}`, params);
    }
    return findExam(id, req.teacher.id, client);
  });
  res.json({ exam: updated });
}

// PUT /api/teacher/exams/:id/key  { questions }
// The whole key at once: one entry per question, carrying that
// question's choice count, its correct answer, and whether it is
// True/False. A question with no answer yet saves with correct null;
// sheets can only be saved once every question has an answer.
async function saveKey(req, res) {
  const { id } = req.valid.params;
  const exam = await findExam(id, req.teacher.id);
  const questions = req.valid.body.questions;
  const saved = await db.withTransaction(async (client) => {
    await assertExamEditable(client, id);
    if (questions.length !== exam.question_count) {
      throw badRequest(`The answer key has ${questions.length} entries for ${exam.question_count} questions.`, {
        errors: { questions: 'The key needs one entry per question.' },
      });
    }
    const normalized = questions.map((entry) => ({
      choices: entry.choices,
      correct: entry.correct,
      kind: entry.kind,
    }));
    await client.query('UPDATE exams SET questions = $1::jsonb, updated_at = NOW() WHERE id = $2', [JSON.stringify(normalized), id]);
    return findExam(id, req.teacher.id, client);
  });
  res.json({ exam: saved, message: keyIsComplete(saved) ? 'Answer key complete. Sheets can now be checked.' : 'Answer key saved.' });
}

// DELETE /api/teacher/exams/:id
// A slot exam frees its slot: its checked scores leave the standard
// column, the column itself stays (highest possible back to the
// standard 50), and a new exam can take the slot. A legacy exam keeps
// the old behaviour: its own Examinations column goes with it, so no
// orphan column is left behind in the Grades page.
async function deleteExam(req, res) {
  const { id } = req.valid.params;
  const exam = await findExam(id, req.teacher.id);
  await db.withTransaction(async (client) => {
    if (exam.slot) {
      if (exam.grade_column_id) {
        await client.query(
          `DELETE FROM grade_scores
            WHERE column_id = $1
              AND learner_id IN (SELECT learner_id FROM exam_scans WHERE exam_id = $2)`,
          [exam.grade_column_id, id]
        );
        await releaseSlotColumn(client, exam.grade_column_id);
      }
      await client.query('DELETE FROM exams WHERE id = $1', [id]);
      const klass = await findClass(exam.class_id, exam.teacher_id, client);
      await grades.clearSubmission(client, exam.class_id, exam.quarter, klass.academic_year);
    } else {
      if (exam.grade_column_id) {
        await client.query('DELETE FROM grade_columns WHERE id = $1', [exam.grade_column_id]);
      }
      await client.query('DELETE FROM exams WHERE id = $1', [id]);
    }
  });
  res.json({
    message: exam.slot
      ? `"${exam.title}" and its checked sheets were deleted. The ${exam.slot_label} slot is blank again.`
      : `"${exam.title}" and its checked sheets were deleted.`,
  });
}

// ---------- Teacher: checked sheets ----------

// POST /api/teacher/exams/:id/scans  { learner_id, answers, source }
// The score is recomputed here from the stored key. Checking the same
// learner again replaces their answers and score — the sheet they hand
// in second is the one that counts — and the Grades column follows.
async function saveScan(req, res) {
  const { id } = req.valid.params;
  const exam = await findExam(id, req.teacher.id);
  const { learner_id, answers, source } = req.valid.body;

  const result = await db.withTransaction(async (client) => {
    if (!keyIsComplete(exam)) {
      throw badRequest('Finish the answer key first. Sheets cannot be saved with an incomplete key.', {
        errors: { questions: 'The answer key is not complete yet.' },
      });
    }
    if (answers.length !== exam.question_count) {
      throw badRequest(`Give an answer for every question: ${exam.question_count} answers, not ${answers.length}.`, {
        errors: { answers: 'Give an answer for every question.' },
      });
    }
    if (answers.some((answer, index) => answer.selected !== null && answer.selected >= exam.questions[index].choices)) {
      throw badRequest('One answer is past the number of choices for its question.', {
        errors: { answers: 'One answer is past the number of choices for its question.' },
      });
    }
    await findExamLearner(client, exam, learner_id);
    const profile = await checkExamPeriod(client, exam.class_id, exam.quarter);
    const questions = exam.questions;
    const correctCount = answers.reduce(
      (count, answer, index) => count + (answer.selected !== null && answer.selected === questions[index].correct ? 1 : 0),
      0
    );
    const mcScore = correctCount * exam.points_each;
    const total = totalPoints(exam);
    const normalized = answers.map((answer) => ({
      selected: answer.selected,
      uncertain: Boolean(answer.uncertain),
      multiple: Boolean(answer.multiple),
    }));

    // Manual-part scores may ride along in the same review flow. When
    // they are omitted, scores already saved for this learner stay;
    // a first save starts with every part blank.
    const existing = await client.query(
      'SELECT manual_scores FROM exam_scans WHERE exam_id = $1 AND learner_id = $2',
      [id, learner_id]
    );
    let manualScores;
    if (req.valid.body.manual_scores !== undefined) {
      manualScores = validateManualScores(exam, req.valid.body.manual_scores);
    } else if (existing.rowCount > 0 && Array.isArray(existing.rows[0].manual_scores)) {
      manualScores = existing.rows[0].manual_scores;
    } else {
      manualScores = exam.manual_parts.map(() => null);
    }
    const complete = manualScoresComplete(exam, manualScores);
    const checkingStatus = complete ? 'complete' : 'pending';
    const score = mcScore + manualScores.reduce((sum, entry) => sum + (entry || 0), 0);

    const inserted = await client.query(
      `INSERT INTO exam_scans (exam_id, learner_id, score, mc_score, manual_scores, checking_status, total_points, answers, source)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8::jsonb, $9)
       ON CONFLICT (exam_id, learner_id) DO UPDATE
         SET score = EXCLUDED.score, mc_score = EXCLUDED.mc_score,
             manual_scores = EXCLUDED.manual_scores, checking_status = EXCLUDED.checking_status,
             total_points = EXCLUDED.total_points,
             answers = EXCLUDED.answers, source = EXCLUDED.source, updated_at = NOW()
       RETURNING id, updated_at`,
      [
        id,
        learner_id,
        score,
        mcScore,
        exam.manual_parts.length > 0 ? JSON.stringify(manualScores) : null,
        checkingStatus,
        total,
        JSON.stringify(normalized),
        source,
      ]
    );

    const columnId = await ensureExamColumn(client, exam, profile);
    if (complete) {
      await client.query(
        `INSERT INTO grade_scores (column_id, learner_id, score) VALUES ($1, $2, $3)
         ON CONFLICT (column_id, learner_id) DO UPDATE SET score = $3, updated_at = NOW()`,
        [columnId, learner_id, score]
      );
    } else {
      // Pending: no score in Grades until the manual portion is in.
      await client.query('DELETE FROM grade_scores WHERE column_id = $1 AND learner_id = $2', [columnId, learner_id]);
    }
    const klass = await findClass(exam.class_id, exam.teacher_id, client);
    await grades.clearSubmission(client, exam.class_id, exam.quarter, klass.academic_year);

    return {
      scan_id: inserted.rows[0].id,
      score,
      mc_score: mcScore,
      manual_scores: exam.manual_parts.length > 0 ? manualScores : null,
      checking_status: checkingStatus,
      total_points: total,
      correct_count: correctCount,
      updated_at: inserted.rows[0].updated_at,
    };
  });

  res.status(201).json({
    ...result,
    message:
      result.checking_status === 'pending'
        ? `Sheet saved. Shaded circles: ${result.mc_score} of ${exam.mc_total_points}. Enter the manual-part scores to finish — no score goes to Grades yet.`
        : `Checked. ${result.score} out of ${result.total_points}.`,
  });
}

// PUT /api/teacher/exams/:id/scans/:scanId/manual-scores
// Enter or edit the manual-part scores for one checked sheet. Once
// every part has a score the combined total goes into the exam's
// Grades column; clearing one back to blank makes it pending again
// and removes the Grades score.
async function saveManualScores(req, res) {
  const { id, scanId } = req.valid.params;
  const exam = await findExam(id, req.teacher.id);
  if (exam.manual_parts.length === 0) {
    throw badRequest('This exam has no manual portion.', { errors: { manual_scores: 'No manual parts on this exam.' } });
  }
  const manualScores = validateManualScores(exam, req.valid.body.manual_scores);
  const result = await db.withTransaction(async (client) => {
    const found = await client.query(
      `SELECT sc.id, sc.learner_id, COALESCE(sc.mc_score, sc.score)::text AS mc_score,
              l.first_name, l.last_name
         FROM exam_scans sc JOIN learners l ON l.id = sc.learner_id
        WHERE sc.id = $1 AND sc.exam_id = $2`,
      [scanId, id]
    );
    if (found.rowCount === 0) throw notFound('Checked sheet not found.');
    const scan = found.rows[0];
    const mcScore = Number(scan.mc_score);
    const complete = manualScoresComplete(exam, manualScores);
    const checkingStatus = complete ? 'complete' : 'pending';
    const score = mcScore + manualScores.reduce((sum, entry) => sum + (entry || 0), 0);
    const total = totalPoints(exam);
    await client.query(
      `UPDATE exam_scans
          SET manual_scores = $1::jsonb, checking_status = $2, score = $3, total_points = $4, updated_at = NOW()
        WHERE id = $5`,
      [JSON.stringify(manualScores), checkingStatus, score, total, scanId]
    );
    const profile = await checkExamPeriod(client, exam.class_id, exam.quarter);
    const columnId = await ensureExamColumn(client, exam, profile);
    if (complete) {
      await client.query(
        `INSERT INTO grade_scores (column_id, learner_id, score) VALUES ($1, $2, $3)
         ON CONFLICT (column_id, learner_id) DO UPDATE SET score = $3, updated_at = NOW()`,
        [columnId, scan.learner_id, score]
      );
    } else {
      await client.query('DELETE FROM grade_scores WHERE column_id = $1 AND learner_id = $2', [columnId, scan.learner_id]);
    }
    const klass = await findClass(exam.class_id, exam.teacher_id, client);
    await grades.clearSubmission(client, exam.class_id, exam.quarter, klass.academic_year);
    return { score, mc_score: mcScore, checking_status: checkingStatus, total_points: total, learner: scan };
  });
  res.json({
    ...result,
    manual_scores: manualScores,
    message:
      result.checking_status === 'complete'
        ? `Manual scores saved. ${result.learner.first_name} ${result.learner.last_name}: ${result.score} of ${result.total_points} in Grades.`
        : 'Manual scores saved, but a part is still blank, so no score goes to Grades yet.',
  });
}

// DELETE /api/teacher/exams/:id/scans/:scanId
// The checked sheet and its score leave the Grades page together, so
// the learner is simply unchecked again.
async function deleteScan(req, res) {
  const { id, scanId } = req.valid.params;
  const exam = await findExam(id, req.teacher.id);
  const removed = await db.withTransaction(async (client) => {
    const found = await client.query(
      `SELECT sc.id, sc.learner_id, l.first_name, l.middle_name, l.last_name
         FROM exam_scans sc JOIN learners l ON l.id = sc.learner_id
        WHERE sc.id = $1 AND sc.exam_id = $2`,
      [scanId, id]
    );
    if (found.rowCount === 0) throw notFound('Checked sheet not found.');
    if (exam.grade_column_id) {
      await client.query('DELETE FROM grade_scores WHERE column_id = $1 AND learner_id = $2', [exam.grade_column_id, found.rows[0].learner_id]);
    }
    await client.query('DELETE FROM exam_scans WHERE id = $1', [scanId]);
    return found.rows[0];
  });
  res.json({ message: `${removed.first_name} ${removed.last_name} is unchecked. Their score was removed from the Grades page.` });
}

module.exports = {
  // Shared with the online exam (fix 36), which fills the same slots.
  SLOT_DEFS,
  slotLabel,
  slotsForProfile,
  slotAvailability,
  assertSlotBlank,
  linkSlotColumn,
  releaseSlotColumn,
  listExams,
  listExamSlots,
  createExam,
  getExam,
  getItemAnalysis,
  updateExam,
  saveKey,
  deleteExam,
  saveScan,
  saveManualScores,
  deleteScan,
};
