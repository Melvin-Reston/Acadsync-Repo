// Online quizzes (Batch 9): a teacher makes a quiz for one class and one
// period, adds questions with an answer key, publishes it, and shares the
// link. Learners open the link, enter their Learner ID, and answer. The
// quiz is checked automatically from the answer key, and each learner's
// score is written into a Written Works column in the Grades page.
//
// The answer key never leaves the server on a public request: the public
// quiz read sends the questions without correct_index, and checking
// happens only in the submit handler, from the stored key.
//
// A Learner ID is not a secret (it is already on the roster and the QR
// pass), so one attempt per learner is the protection, and the teacher
// can reset an attempt when something went wrong. Resetting removes the
// score from the Grades page too.
const crypto = require('crypto');
const db = require('../db');
const { badRequest, notFound, conflict } = require('../utils/httpError');
const { sendCsv } = require('../utils/csv');
const { findClass } = require('./classes.controller');
const grading = require('../utils/grading');
const grades = require('./grades.controller');
// The online exam (fix 36) fills the same Examinations slots as the
// paper exam, so the slot rules and column linking are shared, not
// copied: one slot, one exam, whichever format.
const exams = require('./exams.controller');

// How long after an online exam's deadline a submit or draft save is
// still accepted, for the learner whose page auto-submits at zero on a
// slow connection. Past it, the auto-saved draft as of expiry is what
// gets graded — answering past the limit never counts.
const EXAM_GRACE_MS = 30 * 1000;

const TRUE_FALSE_OPTIONS = ['True', 'False'];

// ---------- Small helpers ----------

function learnerIdFromCode(code) {
  const trimmed = String(code || '').trim();
  const prefix = 'acadsync:';
  return trimmed.toLowerCase().startsWith(prefix) ? trimmed.slice(prefix.length).trim() : trimmed;
}

// A short link code, made only of letters and digits so it survives being
// copied, pasted, and read out loud. 10 characters is far more than the
// number of quizzes a teacher will ever make.
function makeCode() {
  return crypto.randomBytes(8).toString('base64url').replace(/[^A-Za-z0-9]/g, '').slice(0, 10) || 'quiz';
}

function quizShape(row) {
  const kind = row.kind || 'quiz';
  return {
    id: row.id,
    teacher_id: row.teacher_id,
    class_id: row.class_id,
    quarter: row.quarter,
    quiz_number: row.quiz_number,
    // 'quiz' scores land in Written Works; 'online_exam' (fix 36) fills
    // one Examinations slot with the same question types and checking.
    kind,
    slot: row.slot || null,
    slot_label: exams.slotLabel(row.slot),
    time_limit_minutes: row.time_limit_minutes ?? null,
    opens_at: row.opens_at || null,
    closes_at: row.closes_at || null,
    shuffle: Boolean(row.shuffle),
    results_released: Boolean(row.results_released),
    title: row.title,
    instructions: row.instructions,
    status: row.status,
    code: row.code,
    deadline: row.deadline,
    grade_column_id: row.grade_column_id,
    // The column label the scores land under: the slot name for an
    // online exam, the Written Works label (WW5 after WW4) for a quiz
    // once publishing has created the column; null while still a draft.
    grade_column_name:
      kind === 'online_exam'
        ? exams.slotLabel(row.slot)
        : row.grade_column_position
          ? `WW${row.grade_column_position}`
          : null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    teacher_first_name: row.teacher_first_name,
    teacher_last_name: row.teacher_last_name,
    subject_name: row.subject_name,
    grade_level: row.grade_level,
    section_name: row.section_name,
    academic_year: row.academic_year,
    question_count: Number(row.question_count || 0),
    attempt_count: Number(row.attempt_count || 0),
    needs_checking_count: Number(row.needs_checking_count || 0),
    total_points: Number(row.total_points || 0),
  };
}

const QUIZ_SELECT = `
  SELECT q.id, q.teacher_id, q.class_id, q.quarter, q.quiz_number, q.title,
         q.kind, q.slot, q.time_limit_minutes, q.opens_at, q.closes_at,
         q.shuffle, q.results_released,
         q.instructions, q.status, q.code, q.deadline, q.grade_column_id,
         gc.position AS grade_column_position,
         q.created_at, q.updated_at,
         s.name AS subject_name, c.grade_level, c.section_name, c.academic_year,
         (SELECT COUNT(*)::int FROM quiz_questions qq WHERE qq.quiz_id = q.id) AS question_count,
         (SELECT COUNT(*)::int FROM quiz_attempts qa WHERE qa.quiz_id = q.id) AS attempt_count,
         (SELECT COUNT(*)::int FROM quiz_attempts qa WHERE qa.quiz_id = q.id AND qa.checking_status = 'needs_checking') AS needs_checking_count,
         (SELECT COALESCE(SUM(qq.points), 0)::int FROM quiz_questions qq WHERE qq.quiz_id = q.id) AS total_points
    FROM quizzes q
    JOIN classes c ON c.id = q.class_id
    JOIN subjects s ON s.id = c.subject_id
    LEFT JOIN grade_columns gc ON gc.id = q.grade_column_id`;

// One quiz of the signed-in teacher, with its class. An id from the
// request can never reach another teacher's quiz.
async function findQuiz(id, teacherId, client = db) {
  const result = await client.query(`${QUIZ_SELECT} WHERE q.id = $1 AND q.teacher_id = $2`, [id, teacherId]);
  if (result.rowCount === 0) throw notFound('Quiz not found.');
  return quizShape(result.rows[0]);
}

// The public quiz read, kept separate so the teacher-scoped select above
// is never confused with the public one.
async function findPublicQuiz(code, client = db) {
  const result = await client.query(
    `SELECT q.id, q.teacher_id, q.class_id, q.quarter, q.quiz_number, q.title,
            q.kind, q.slot, q.time_limit_minutes, q.opens_at, q.closes_at,
            q.shuffle, q.results_released,
            q.instructions, q.status, q.code, q.deadline, q.grade_column_id,
            q.created_at, q.updated_at,
            s.name AS subject_name, c.grade_level, c.section_name, c.academic_year,
            t.first_name AS teacher_first_name, t.last_name AS teacher_last_name,
            (SELECT COUNT(*)::int FROM quiz_questions qq WHERE qq.quiz_id = q.id) AS question_count,
            (SELECT COUNT(*)::int FROM quiz_attempts qa WHERE qa.quiz_id = q.id) AS attempt_count,
         (SELECT COUNT(*)::int FROM quiz_attempts qa WHERE qa.quiz_id = q.id AND qa.checking_status = 'needs_checking') AS needs_checking_count,
            (SELECT COALESCE(SUM(qq.points), 0)::int FROM quiz_questions qq WHERE qq.quiz_id = q.id) AS total_points
       FROM quizzes q
       JOIN classes c ON c.id = q.class_id
       JOIN subjects s ON s.id = c.subject_id
       JOIN teachers t ON t.id = q.teacher_id
      WHERE q.code = $1`,
    [code]
  );
  if (result.rowCount === 0) throw notFound('This quiz link is not valid. Check the link your teacher sent.');
  return quizShape(result.rows[0]);
}

// displayOrder (online exam, fix 36) is the order one learner sees:
// { questions: [question ids], choices: { questionId: [original choice
// indexes in display order] }, matching: { questionId: [right ids in
// display order] } }. It is stored on the attempt at start, so a
// resumed exam shows the same order, and grading maps a displayed
// choice back to the stored key through it.
async function listQuestions(client, quizId, includeAnswers = true, displayOrder = null) {
  const result = await client.query(
    `SELECT id, quiz_id, position, question_type, question_text, options,
            correct_index, points, config
       FROM quiz_questions WHERE quiz_id = $1 ORDER BY position, id`,
    [quizId]
  );
  let rows = result.rows;
  if (!includeAnswers && displayOrder && Array.isArray(displayOrder.questions)) {
    const rank = new Map(displayOrder.questions.map((questionId, index) => [questionId, index]));
    rows = [...rows].sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999));
  }
  return rows.map((row) => {
    const base = {
      id: row.id,
      quiz_id: row.quiz_id,
      position: row.position,
      question_type: row.question_type,
      question_text: row.question_text,
      options: row.options || [],
      points: Number(row.points),
    };
    if (includeAnswers) {
      // The teacher's read: the whole key, including the open-ended
      // setup in config (accepted answers, matching pairs, scoring
      // guide).
      return { ...base, correct_index: row.correct_index, config: row.config || {} };
    }
    // The learner's read: no key material at all. Matching sends the
    // two columns with opaque ids, Column B shuffled, and nothing that
    // says which right item belongs to which left item; enumeration
    // sends only how many items to list.
    const config = row.config || {};
    if (row.question_type === 'matching') {
      const pairs = Array.isArray(config.pairs) ? config.pairs : [];
      let rightItems = pairs.map((pair) => ({ id: pair.right_id, text: pair.right }));
      const savedOrder = displayOrder && displayOrder.matching ? displayOrder.matching[row.id] : null;
      if (Array.isArray(savedOrder) && savedOrder.length === rightItems.length) {
        const byId = new Map(rightItems.map((item) => [item.id, item]));
        rightItems = savedOrder.map((rightId) => byId.get(rightId)).filter(Boolean);
      } else {
        for (let i = rightItems.length - 1; i > 0; i -= 1) {
          const j = Math.floor(Math.random() * (i + 1));
          [rightItems[i], rightItems[j]] = [rightItems[j], rightItems[i]];
        }
      }
      return {
        ...base,
        left_items: pairs.map((pair) => ({ id: pair.id, text: pair.left })),
        right_items: rightItems,
        points_per_item: config.points_per_item || 1,
      };
    }
    if (row.question_type === 'mcq' && displayOrder && displayOrder.choices && Array.isArray(displayOrder.choices[row.id])) {
      // Shuffled choices: the learner sees the options in their order
      // and answers with the displayed position; grading maps it back.
      const order = displayOrder.choices[row.id];
      if (order.length === base.options.length) {
        return { ...base, options: order.map((originalIndex) => base.options[originalIndex]) };
      }
    }
    if (row.question_type === 'numeric') {
      // Only the unit label goes to the learner, as a hint beside the
      // answer field; the correct value and tolerance stay here.
      return { ...base, unit: config.unit || null };
    }
    if (row.question_type === 'enumeration') {
      return {
        ...base,
        item_count: Array.isArray(config.items) ? config.items.length : 0,
        points_per_item: config.points_per_item || 1,
      };
    }
    return base;
  });
}

// ---------- Open-ended questions (fix 35) ----------

// Identification/enumeration comparison: case, extra spaces and
// punctuation never matter ("  Photosynthesis. " is "photosynthesis").
function normalizeAnswerText(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function editDistance(a, b) {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j += 1) rows[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      rows[i][j] = Math.min(
        rows[i - 1][j] + 1,
        rows[i][j - 1] + 1,
        rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
  }
  return rows[a.length][b.length];
}

// Close but not exact: a small spelling slip against an accepted
// answer. Flagged for the teacher instead of auto-zero; a plainly
// different answer is just wrong.
function isNearMatch(normalized, acceptedNormalized) {
  return acceptedNormalized.some((accepted) => {
    if (!accepted || accepted === normalized) return false;
    const allowed = accepted.length <= 5 ? 1 : 2;
    return Math.abs(accepted.length - normalized.length) <= allowed && editDistance(normalized, accepted) <= allowed;
  });
}

// A learner's numeric (math) answer, read generously: 1/2, 0.5 and .50
// are the same number, a mixed number 1 1/2 is 1.5, 1,000 is 1000,
// negatives work, and the teacher's unit may be typed or left out
// ("5 cm" and "5" when the unit is cm). A different unit is not
// correct. Percent is not converted: with unit %, "50%" and "50" are
// the stored value 50, and "0.5" counts only if it is within tolerance
// of 50 as entered. Returns the number, or null when the text is not
// a number in an accepted form (including a wrong unit).
function parseNumericAnswer(text, unit) {
  let value = String(text || '').trim().replace(/⁄/g, '/');
  if (!value) return null;
  const wanted = String(unit || '').trim();
  const aliases = wanted === '₱' ? ['₱', 'pesos', 'peso', 'php'] : wanted === '%' ? ['%', 'percent'] : wanted ? [wanted] : [];
  let unitSeen = false;
  for (const alias of aliases) {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const suffix = new RegExp(`\\s*${escaped}$`, 'i');
    const prefix = new RegExp(`^${escaped}\\s*`, 'i');
    if (suffix.test(value)) { value = value.replace(suffix, '').trim(); unitSeen = true; break; }
    if (prefix.test(value)) { value = value.replace(prefix, '').trim(); unitSeen = true; break; }
  }
  // Any unit still attached is the wrong one (or none was set).
  if (/[%₱]/.test(value) || /[\p{L}]/u.test(value)) return null;
  void unitSeen;
  value = value.replace(/,/g, '').replace(/\s+/g, ' ').trim();
  const mixed = value.match(/^(-?\d+) (\d+)\/(\d+)$/);
  if (mixed) {
    const whole = Number(mixed[1]);
    const denominator = Number(mixed[3]);
    if (denominator === 0) return null;
    const sign = whole < 0 ? -1 : 1;
    return whole + sign * (Number(mixed[2]) / denominator);
  }
  const fraction = value.match(/^(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)$/);
  if (fraction) {
    const denominator = Number(fraction[2]);
    if (denominator === 0) return null;
    return Number(fraction[1]) / denominator;
  }
  if (/^-?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(value)) return Number(value);
  return null;
}

function opaqueId(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

// One question body from the builder, stored the same way for add and
// edit. Matching pairs get opaque ids here, on the server, so the
// learner page can never see which right item pairs with which left.
// Matching/enumeration points are computed from the per-item points.
function normalizeQuestionBody(body) {
  const config = body.config || {};
  switch (body.question_type) {
    case 'true_false':
      return { options: TRUE_FALSE_OPTIONS, correct_index: body.correct_index, points: body.points, config: {} };
    case 'mcq':
      return { options: body.options, correct_index: body.correct_index, points: body.points, config: {} };
    case 'identification':
      return {
        options: null,
        correct_index: null,
        points: body.points,
        config: { accepted_answers: [...new Set(config.accepted_answers.map((answer) => answer.trim()))] },
      };
    case 'matching': {
      const pairs = config.pairs.map((pair) => ({
        id: opaqueId('l'),
        right_id: opaqueId('r'),
        left: pair.left.trim(),
        right: pair.right.trim(),
      }));
      return {
        options: null,
        correct_index: null,
        points: pairs.length * config.points_per_item,
        config: { pairs, points_per_item: config.points_per_item },
      };
    }
    case 'enumeration': {
      const items = config.items.map((item) => ({
        accepted_answers: [...new Set(item.accepted_answers.map((answer) => answer.trim()))],
      }));
      return {
        options: null,
        correct_index: null,
        points: items.length * config.points_per_item,
        config: { items, points_per_item: config.points_per_item },
      };
    }
    case 'essay':
      return {
        options: null,
        correct_index: null,
        points: body.points,
        config: { scoring_guide: (config.scoring_guide || '').trim() },
      };
    case 'numeric':
      return {
        options: null,
        correct_index: null,
        points: body.points,
        config: {
          correct_value: config.correct_value,
          tolerance: config.tolerance,
          unit: (config.unit || '').trim(),
        },
      };
    default:
      throw badRequest('Choose a question type.', { errors: { question_type: 'Choose a question type.' } });
  }
}

async function questionTotal(client, quizId) {
  const result = await client.query('SELECT COALESCE(SUM(points), 0)::int AS total FROM quiz_questions WHERE quiz_id = $1', [quizId]);
  return Number(result.rows[0].total);
}

async function attemptCount(client, quizId) {
  const result = await client.query('SELECT COUNT(*)::int AS count FROM quiz_attempts WHERE quiz_id = $1', [quizId]);
  return result.rows[0].count;
}

// The grading profile of the quiz's class, and a refusal when the period
// does not exist under it (Term 4 under DO 015, which has three terms).
async function checkQuizPeriod(client, classId, quarter) {
  const profile = await grading.getClassGradingProfile(client, classId);
  if (!profile.periods.includes(quarter)) {
    throw badRequest(
      `${profile.periodLabel} ${quarter} does not exist under ${profile.label}. This year has ${profile.periodLabel}s ${profile.periods.join(', ')}.`,
      { errors: { quarter: `Choose ${profile.periodLabel.toLowerCase()} ${profile.periods.join(', ')}.` } }
    );
  }
  return profile;
}

// Questions can change only while nobody has taken the quiz: a score
// already written to the Grades page was computed from the questions as
// they were, and changing them underneath it would rewrite history.
async function assertQuestionsEditable(client, quizId, kind = 'quiz') {
  const count = await attemptCount(client, quizId);
  if (count > 0) {
    throw badRequest(
      `${count} learner${count === 1 ? ' has' : 's have'} already ${kind === 'online_exam' ? 'started this exam' : 'taken this quiz'}, so its questions can no longer be changed. Reset every attempt first if the ${kind === 'online_exam' ? 'exam' : 'quiz'} itself was wrong.`,
      { errors: { questions: `This ${kind === 'online_exam' ? 'exam' : 'quiz'} already has attempts.` } }
    );
  }
}

// The Written Works column a published quiz writes its scores into. The
// first publish creates the class record's standard columns first (so a
// quiz for a period the teacher has never opened in Grades does not eat
// the standard WW1–WW4 / PT / EX columns), then appends one column at
// the end of Written Works. The label stays null so the display name
// continues the WW numbering: after WW4 the quiz column reads WW5
// (Batch 13 fix 34; it used to read "Quiz N"). The column's highest
// possible score is the quiz's total points.
async function ensureQuizColumn(client, quiz, profile) {
  if (quiz.grade_column_id) return quiz.grade_column_id;
  if (quiz.kind === 'online_exam') {
    // The standard slot column, linked from creation like a paper exam
    // so the slot is visibly reserved; its highest possible follows
    // the question total as questions are added (50, the standard,
    // while there are no questions yet).
    const total = await questionTotal(client, quiz.id);
    const columnId = await exams.linkSlotColumn(client, quiz, profile, {
      table: 'quizzes',
      total: total > 0 ? total : 50,
    });
    const klass = await findClass(quiz.class_id, quiz.teacher_id, client);
    await grades.clearSubmission(client, quiz.class_id, quiz.quarter, klass.academic_year);
    return columnId;
  }
  const klass = await findClass(quiz.class_id, quiz.teacher_id, client);
  const columns = await grades.ensureColumns(client, quiz.class_id, quiz.quarter, profile);
  const total = await questionTotal(client, quiz.id);
  const position = columns.filter((column) => column.component === 'WW').length + 1;
  const inserted = await client.query(
    `INSERT INTO grade_columns (class_id, quarter, component, position, highest_possible)
     VALUES ($1, $2, 'WW', $3, $4) RETURNING id`,
    [quiz.class_id, quiz.quarter, position, total]
  );
  const columnId = inserted.rows[0].id;
  await client.query('UPDATE quizzes SET grade_column_id = $1, updated_at = NOW() WHERE id = $2', [columnId, quiz.id]);
  await grades.clearSubmission(client, quiz.class_id, quiz.quarter, klass.academic_year);
  return columnId;
}

// After a question changes (before any attempt), the linked column's
// highest possible score follows the quiz's new total. There are no
// scores in it yet — questions are locked once anyone has taken it.
async function syncColumnTotal(client, quiz) {
  if (!quiz.grade_column_id) return;
  const total = await questionTotal(client, quiz.id);
  if (total > 0) {
    await client.query('UPDATE grade_columns SET highest_possible = $1, updated_at = NOW() WHERE id = $2', [total, quiz.grade_column_id]);
  }
}

// ---------- Teacher: quizzes ----------

// GET /api/teacher/quizzes?class_id=&quarter=&status=&academic_year=
async function listQuizzes(req, res) {
  const { class_id, quarter, status, academic_year, kind } = req.valid.query;
  await finalizeExpiredAttempts(db);
  const where = ['q.teacher_id = $1'];
  const params = [req.teacher.id];
  if (class_id) {
    params.push(class_id);
    where.push(`q.class_id = $${params.length}`);
  }
  if (quarter) {
    params.push(quarter);
    where.push(`q.quarter = $${params.length}`);
  }
  if (status) {
    params.push(status);
    where.push(`q.status = $${params.length}`);
  }
  if (academic_year) {
    params.push(academic_year);
    where.push(`c.academic_year = $${params.length}`);
  }
  if (kind) {
    params.push(kind);
    where.push(`q.kind = $${params.length}`);
  }
  const result = await db.query(
    `${QUIZ_SELECT} WHERE ${where.join(' AND ')} ORDER BY c.academic_year DESC, s.name, c.section_name, q.quarter, q.quiz_number, q.id`,
    params
  );
  res.json({ items: result.rows.map(quizShape) });
}

// POST /api/teacher/quizzes  { class_id, quarter, quiz_number, title,
// instructions, kind?, slot?, time_limit_minutes?, opens_at?,
// closes_at?, shuffle? }
// A quiz starts as a draft: the link does not work until it is published,
// and publishing is what creates its Written Works column. An online
// exam (kind 'online_exam', fix 36) instead reserves its Examinations
// slot at creation — linked to the slot column straight away, like a
// paper exam, so neither format can claim a slot the other holds.
async function createQuiz(req, res) {
  const body = req.valid.body;
  const { class_id, quarter, quiz_number, title, instructions } = body;
  const kind = body.kind || 'quiz';
  const isExam = kind === 'online_exam';
  const klass = await findClass(class_id, req.teacher.id);
  const profile = await checkQuizPeriod(db, class_id, quarter);

  let code = makeCode();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const existing = await db.query('SELECT 1 FROM quizzes WHERE code = $1', [code]);
    if (existing.rowCount === 0) break;
    code = makeCode();
  }

  let quiz;
  try {
    quiz = await db.withTransaction(async (client) => {
      if (isExam) {
        await exams.assertSlotBlank(client, class_id, quarter, profile, body.slot);
      }
      const inserted = await client.query(
        `INSERT INTO quizzes
           (teacher_id, class_id, quarter, quiz_number, title, instructions, code,
            kind, slot, time_limit_minutes, opens_at, closes_at, shuffle)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
        [
          req.teacher.id,
          class_id,
          quarter,
          quiz_number,
          title,
          instructions,
          code,
          kind,
          isExam ? body.slot : null,
          isExam ? (body.time_limit_minutes ?? null) : null,
          isExam ? (body.opens_at ?? null) : null,
          isExam ? (body.closes_at ?? null) : null,
          // Shuffling is the exam default; quizzes keep their order.
          isExam ? body.shuffle !== false : false,
        ]
      );
      const created = await findQuiz(inserted.rows[0].id, req.teacher.id, client);
      if (isExam) {
        await ensureQuizColumn(client, created, profile);
        return findQuiz(created.id, req.teacher.id, client);
      }
      return created;
    });
  } catch (error) {
    if (error && error.code === '23505') {
      if (error.constraint === 'quizzes_class_quarter_slot_unique') {
        throw conflict(
          `${exams.slotLabel(body.slot)} already has an exam for ${klass.subject_name} · ${klass.section_name} in this period. Choose a blank slot.`,
          { errors: { slot: `${exams.slotLabel(body.slot)}: already has an exam.` } }
        );
      }
      throw conflict(
        `${isExam ? 'Exam' : 'Quiz'} ${quiz_number} already exists for ${klass.subject_name} · ${klass.section_name} in this period. Choose another number.`,
        { errors: { quiz_number: 'This number is already used for this class and period.' } }
      );
    }
    throw error;
  }
  res.status(201).json({ quiz });
}

// GET /api/teacher/quizzes/:id  (the quiz, its questions with the answer
// key, every attempt, the full roster with who has taken it, and how each
// question went; add ?format=csv to download the results instead)
async function getQuiz(req, res) {
  const { id } = req.valid.params;
  // An online exam whose time ran out is graded from its auto-saved
  // draft before the results are read, so the teacher never sees a
  // stale in-progress attempt (fix 36).
  await finalizeExpiredAttempts(db);
  const quiz = await findQuiz(id, req.teacher.id);
  const profile = await grading.getClassGradingProfile(db, quiz.class_id);
  const questions = await listQuestions(db, id, true);

  const roster = await db.query(
    `SELECT l.id, l.first_name, l.middle_name, l.last_name, l.learner_id, l.sex,
            a.id AS attempt_id, a.score::text AS score, a.total_points::text AS total_points,
            a.submitted_at, a.source, a.checking_status, a.status AS attempt_status,
            a.started_at, a.deadline_at,
            (SELECT COUNT(*)::int FROM quiz_focus_events fe WHERE fe.attempt_id = a.id) AS leave_count
       FROM class_learners cl JOIN learners l ON l.id = cl.learner_id
       LEFT JOIN quiz_attempts a ON a.quiz_id = $1 AND a.learner_id = l.id
      WHERE cl.class_id = $2 ORDER BY CASE WHEN l.sex = 'Male' THEN 0 ELSE 1 END, l.last_name, l.first_name, l.middle_name, l.id`,
    [id, quiz.class_id]
  );

  if (req.valid.query && req.valid.query.format === 'csv') {
    const safe = (value) => String(value).replace(/[^A-Za-z0-9]+/g, '-').toLowerCase();
    sendCsv(
      res,
      `${quiz.kind === 'online_exam' ? 'online-exam' : 'quiz'}-${quiz.quiz_number}-${safe(quiz.subject_name)}-${safe(quiz.section_name)}.csv`,
      [
        { header: 'Learner', value: (row) => `${row.last_name}, ${row.first_name}${row.middle_name ? ` ${row.middle_name}` : ''}` },
        { header: 'Learner ID', value: (row) => row.learner_id },
        { header: 'Sex', value: (row) => row.sex },
        { header: 'Score', value: (row) => (row.score === null ? '' : row.score) },
        { header: 'Total points', value: (row) => quiz.total_points },
        {
          header: 'Checking status',
          value: (row) =>
            row.checking_status === 'needs_checking' ? 'Needs checking' : row.submitted_at ? 'Checked' : '',
        },
        {
          header: 'Submitted at',
          value: (row) =>
            row.submitted_at && row.attempt_status !== 'in_progress' ? new Date(row.submitted_at).toISOString() : '',
        },
        { header: 'Source', value: (row) => (row.source === 'manual' ? 'Manual' : row.source === 'online' ? 'Online' : '') },
        // Online exam only (fix 36): how the attempt ended and how
        // many times the learner left the exam page (focus mode logs;
        // it never submits or deducts by itself).
        ...(quiz.kind === 'online_exam'
          ? [
              {
                header: 'Attempt',
                value: (row) =>
                  row.attempt_status === 'in_progress'
                    ? 'In progress'
                    : row.attempt_status === 'quit'
                      ? 'Quit'
                      : row.attempt_status === 'expired'
                        ? 'Time expired'
                        : row.attempt_status
                          ? 'Submitted'
                          : '',
              },
              { header: 'Times left exam page', value: (row) => (row.attempt_id ? row.leave_count : '') },
            ]
          : []),
      ],
      roster.rows.map((row) => ({ ...row, score: row.score === null ? null : Number(row.score) }))
    );
    return;
  }

  const attempts = await db.query(
    `SELECT a.id, a.learner_id, l.first_name, l.middle_name, l.last_name, l.learner_id AS learner_code,
            a.score::text AS score, a.total_points::text AS total_points, a.submitted_at, a.source,
            a.checking_status, a.status, a.started_at, a.deadline_at,
            (SELECT COUNT(*)::int FROM quiz_focus_events fe WHERE fe.attempt_id = a.id) AS leave_count
       FROM quiz_attempts a JOIN learners l ON l.id = a.learner_id
      WHERE a.quiz_id = $1 ORDER BY a.submitted_at, a.id`,
    [id]
  );

  // Every online answer, for the checking view: the essay/flagged
  // answers the teacher scores, and the reviewed ones they can edit.
  // Teacher-only, so the key material in config may ride along.
  const answerRows = await db.query(
    `SELECT ans.id, ans.attempt_id, ans.question_id, ans.selected_index,
            ans.answer_text, ans.answer_json, ans.is_correct,
            ans.points_earned::text AS points_earned, ans.needs_review,
            ans.teacher_comment, ans.reviewed_at,
            qq.position, qq.question_type, qq.question_text, qq.points, qq.config
       FROM quiz_answers ans
       JOIN quiz_attempts a ON a.id = ans.attempt_id
       JOIN quiz_questions qq ON qq.id = ans.question_id
      WHERE a.quiz_id = $1 ORDER BY qq.position, ans.id`,
    [id]
  );
  const answersByAttempt = new Map();
  for (const row of answerRows.rows) {
    if (!answersByAttempt.has(row.attempt_id)) answersByAttempt.set(row.attempt_id, []);
    answersByAttempt.get(row.attempt_id).push({
      id: row.id,
      question_id: row.question_id,
      position: row.position,
      question_type: row.question_type,
      question_text: row.question_text,
      max_points: Number(row.points),
      selected_index: row.selected_index,
      answer_text: row.answer_text,
      answer_json: row.answer_json,
      is_correct: row.is_correct,
      points_earned: Number(row.points_earned),
      needs_review: row.needs_review,
      teacher_comment: row.teacher_comment,
      reviewed_at: row.reviewed_at,
      config: row.config || {},
    });
  }

  // Focus-mode log (online exam, fix 36): when each learner left the
  // exam page. Teacher-only; the learner was warned on screen and
  // nothing was submitted or deducted automatically.
  const focusRows = await db.query(
    `SELECT fe.attempt_id, fe.kind, fe.created_at
       FROM quiz_focus_events fe JOIN quiz_attempts a ON a.id = fe.attempt_id
      WHERE a.quiz_id = $1 ORDER BY fe.created_at, fe.id`,
    [id]
  );
  const focusByAttempt = new Map();
  for (const row of focusRows.rows) {
    if (!focusByAttempt.has(row.attempt_id)) focusByAttempt.set(row.attempt_id, []);
    focusByAttempt.get(row.attempt_id).push({ kind: row.kind, created_at: row.created_at });
  }

  // How each question went, across every attempt: right answers over
  // attempts that answered it (a blank answer counts as answered wrong,
  // so the denominator is every attempt).
  const questionStats = await db.query(
    `SELECT qq.id AS question_id,
            COUNT(a.id)::int AS attempts,
            COALESCE(SUM(CASE WHEN ans.is_correct THEN 1 ELSE 0 END), 0)::int AS correct
       FROM quiz_questions qq
       LEFT JOIN quiz_answers ans ON ans.question_id = qq.id
       LEFT JOIN quiz_attempts a ON a.id = ans.attempt_id AND a.source = 'online'
      WHERE qq.quiz_id = $1 GROUP BY qq.id`,
    [id]
  );
  const statsByQuestion = new Map(questionStats.rows.map((row) => [row.question_id, row]));

  res.json({
    quiz,
    grading: grading.gradingInfo(profile, quiz.academic_year),
    questions,
    roster: roster.rows.map((row) => ({
      id: row.id,
      first_name: row.first_name,
      middle_name: row.middle_name,
      last_name: row.last_name,
      learner_id: row.learner_id,
      sex: row.sex,
      attempt:
        row.attempt_id === null
          ? null
          : {
              id: row.attempt_id,
              score: row.score === null ? null : Number(row.score),
              total_points: Number(row.total_points),
              submitted_at: row.attempt_status === 'in_progress' ? null : row.submitted_at,
              source: row.source,
              checking_status: row.checking_status,
              status: row.attempt_status,
              started_at: row.started_at,
              deadline_at: row.deadline_at,
              leave_count: Number(row.leave_count || 0),
            },
    })),
    attempts: attempts.rows.map((row) => ({
      id: row.id,
      learner_id: row.learner_id,
      first_name: row.first_name,
      middle_name: row.middle_name,
      last_name: row.last_name,
      learner_code: row.learner_code,
      score: row.score === null ? null : Number(row.score),
      total_points: Number(row.total_points),
      submitted_at: row.status === 'in_progress' ? null : row.submitted_at,
      source: row.source,
      checking_status: row.checking_status,
      status: row.status,
      started_at: row.started_at,
      deadline_at: row.deadline_at,
      leave_count: Number(row.leave_count || 0),
      focus_events: focusByAttempt.get(row.id) || [],
      answers: answersByAttempt.get(row.id) || [],
    })),
    question_stats: questions.map((question) => {
      const stats = statsByQuestion.get(question.id) || { attempts: 0, correct: 0 };
      return { question_id: question.id, attempts: stats.attempts, correct: stats.correct };
    }),
  });
}

// PATCH /api/teacher/quizzes/:id  { title, instructions, deadline,
// slot, time_limit_minutes, opens_at, closes_at, shuffle,
// results_released }
// Online-exam controls (slot, time limit, window, shuffling) lock once
// an attempt exists, like the questions; releasing results is always
// allowed. A slot change frees the old slot column and claims the new
// one, like a paper exam.
async function updateQuiz(req, res) {
  const { id } = req.valid.params;
  const quiz = await findQuiz(id, req.teacher.id);
  const body = req.valid.body;
  const isExam = quiz.kind === 'online_exam';
  // Only an actual change counts: the teacher page resends the whole
  // details form, so unchanged controls must stay saveable (title,
  // instructions) even after attempts exist.
  const sameMoment = (a, b) =>
    (a ? new Date(a).getTime() : null) === (b ? new Date(b).getTime() : null);
  const controlsChanging =
    (body.slot !== undefined && body.slot !== quiz.slot) ||
    (body.time_limit_minutes !== undefined &&
      (body.time_limit_minutes ?? null) !== (quiz.time_limit_minutes ?? null)) ||
    (body.opens_at !== undefined && !sameMoment(body.opens_at, quiz.opens_at)) ||
    (body.closes_at !== undefined && !sameMoment(body.closes_at, quiz.closes_at)) ||
    (body.shuffle !== undefined && Boolean(body.shuffle) !== Boolean(quiz.shuffle));
  if (controlsChanging && !isExam) {
    throw badRequest('Those settings belong to an online exam, not a quiz.');
  }
  if (body.results_released !== undefined && !isExam) {
    throw badRequest('Quiz scores are shown as soon as a learner submits; only an online exam withholds them.');
  }
  const nextOpens = body.opens_at !== undefined ? body.opens_at : quiz.opens_at;
  const nextCloses = body.closes_at !== undefined ? body.closes_at : quiz.closes_at;
  if (nextOpens && nextCloses && new Date(nextOpens) >= new Date(nextCloses)) {
    throw badRequest('The closing time must be after the opening time.', {
      errors: { closes_at: 'The closing time must be after the opening time.' },
    });
  }

  const updated = await db.withTransaction(async (client) => {
    if (controlsChanging) {
      const count = await attemptCount(client, id);
      if (count > 0) {
        throw badRequest(
          `${count} learner${count === 1 ? ' has' : 's have'} already started this exam, so its slot, time limit, window and shuffling can no longer be changed.`,
          { errors: { slot: 'This exam already has attempts.' } }
        );
      }
    }
    if (isExam && body.slot !== undefined && body.slot !== quiz.slot) {
      const profile = await checkQuizPeriod(client, quiz.class_id, quiz.quarter);
      await exams.assertSlotBlank(client, quiz.class_id, quiz.quarter, profile, body.slot, null, id);
      await exams.releaseSlotColumn(client, quiz.grade_column_id);
      await client.query('UPDATE quizzes SET slot = $1, grade_column_id = NULL, updated_at = NOW() WHERE id = $2', [
        body.slot,
        id,
      ]);
      const moved = await findQuiz(id, req.teacher.id, client);
      await ensureQuizColumn(client, moved, profile);
    }
    const sets = [];
    const params = [];
    const set = (column, value) => {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    };
    if (body.title !== undefined) set('title', body.title);
    if (body.instructions !== undefined) set('instructions', body.instructions);
    if (body.clear_deadline) sets.push('deadline = NULL');
    else if (body.deadline !== undefined) set('deadline', body.deadline);
    if (body.time_limit_minutes !== undefined) set('time_limit_minutes', body.time_limit_minutes);
    if (body.opens_at !== undefined) set('opens_at', body.opens_at);
    if (body.closes_at !== undefined) set('closes_at', body.closes_at);
    if (body.shuffle !== undefined) set('shuffle', body.shuffle);
    if (body.results_released !== undefined) set('results_released', body.results_released);
    if (sets.length > 0) {
      params.push(id);
      await client.query(`UPDATE quizzes SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${params.length}`, params);
    }
    return findQuiz(id, req.teacher.id, client);
  });
  res.json({ quiz: updated });
}

// POST /api/teacher/quizzes/:id/publish
// Needs at least one question. Publishing a quiz creates its Written
// Works column; an online exam's slot column was linked at creation
// and its highest possible is synced to the question total here.
// Reopening a closed quiz or exam reuses the same column.
async function publishQuiz(req, res) {
  const { id } = req.valid.params;
  const quiz = await findQuiz(id, req.teacher.id);
  const noun = quiz.kind === 'online_exam' ? 'exam' : 'quiz';
  if (quiz.status === 'published') return res.json({ quiz, message: `This ${noun} is already published.` });
  if (quiz.deadline && new Date(quiz.deadline) <= new Date()) {
    throw badRequest('The deadline has already passed. Change it or remove it before publishing.', {
      errors: { deadline: 'The deadline has already passed.' },
    });
  }
  if (quiz.closes_at && new Date(quiz.closes_at) <= new Date()) {
    throw badRequest('The closing time has already passed. Change it or remove it before publishing.', {
      errors: { closes_at: 'The closing time has already passed.' },
    });
  }
  const profile = await checkQuizPeriod(db, quiz.class_id, quiz.quarter);
  const published = await db.withTransaction(async (client) => {
    const questions = await listQuestions(client, id, true);
    if (questions.length === 0) {
      throw badRequest('Add at least one question before publishing.', {
        errors: { questions: 'Add at least one question.' },
      });
    }
    await ensureQuizColumn(client, quiz, profile);
    await syncColumnTotal(client, await findQuiz(id, req.teacher.id, client));
    await client.query("UPDATE quizzes SET status = 'published', updated_at = NOW() WHERE id = $1", [id]);
    return findQuiz(id, req.teacher.id, client);
  });
  res.json({
    quiz: published,
    message:
      quiz.kind === 'online_exam'
        ? 'Online exam published. Share its link with your learners.'
        : 'Quiz published. Share its link with your learners.',
  });
}

// POST /api/teacher/quizzes/:id/close
async function closeQuiz(req, res) {
  const { id } = req.valid.params;
  const quiz = await findQuiz(id, req.teacher.id);
  const noun = quiz.kind === 'online_exam' ? 'exam' : 'quiz';
  if (quiz.status !== 'published') {
    throw badRequest(`Only a published ${noun} can be closed.`, { errors: { status: `This ${noun} is not published.` } });
  }
  await db.query("UPDATE quizzes SET status = 'closed', updated_at = NOW() WHERE id = $1", [id]);
  res.json({
    quiz: await findQuiz(id, req.teacher.id),
    message: `${quiz.kind === 'online_exam' ? 'Exam' : 'Quiz'} closed. The link no longer works, and the scores stay in the Grades page.`,
  });
}

// DELETE /api/teacher/quizzes/:id
// A quiz, its questions, its attempts, and its Written Works column
// (with the scores in it) all go together, so no orphan column is left
// behind in the Grades page. An online exam instead frees its slot
// like a paper exam: its scores leave the standard slot column, the
// column stays at the standard highest possible, and the slot is
// blank again for either format.
async function deleteQuiz(req, res) {
  const { id } = req.valid.params;
  const quiz = await findQuiz(id, req.teacher.id);
  await db.withTransaction(async (client) => {
    if (quiz.kind === 'online_exam') {
      if (quiz.grade_column_id) {
        await client.query(
          `DELETE FROM grade_scores
            WHERE column_id = $1
              AND learner_id IN (SELECT learner_id FROM quiz_attempts WHERE quiz_id = $2)`,
          [quiz.grade_column_id, id]
        );
        await exams.releaseSlotColumn(client, quiz.grade_column_id);
      }
      await client.query('DELETE FROM quizzes WHERE id = $1', [id]);
      const klass = await findClass(quiz.class_id, quiz.teacher_id, client);
      await grades.clearSubmission(client, quiz.class_id, quiz.quarter, klass.academic_year);
    } else {
      if (quiz.grade_column_id) {
        await client.query('DELETE FROM grade_columns WHERE id = $1', [quiz.grade_column_id]);
      }
      await client.query('DELETE FROM quizzes WHERE id = $1', [id]);
    }
  });
  res.json({
    message:
      quiz.kind === 'online_exam'
        ? `"${quiz.title}" and its attempts were deleted. The ${quiz.slot_label} slot is blank again.`
        : `"${quiz.title}" and its scores were deleted.`,
  });
}

// ---------- Teacher: questions ----------

// POST /api/teacher/quizzes/:id/questions
async function addQuestion(req, res) {
  const { id } = req.valid.params;
  const quiz = await findQuiz(id, req.teacher.id);
  const normalized = normalizeQuestionBody(req.valid.body);
  const question = await db.withTransaction(async (client) => {
    await assertQuestionsEditable(client, id, quiz.kind);
    const count = await client.query('SELECT COUNT(*)::int AS count FROM quiz_questions WHERE quiz_id = $1', [id]);
    const inserted = await client.query(
      `INSERT INTO quiz_questions (quiz_id, position, question_type, question_text, options, correct_index, points, config)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8::jsonb)
       RETURNING id, quiz_id, position, question_type, question_text, options, correct_index, points, config`,
      [
        id,
        count.rows[0].count + 1,
        req.valid.body.question_type,
        req.valid.body.question_text,
        normalized.options === null ? null : JSON.stringify(normalized.options),
        normalized.correct_index,
        normalized.points,
        JSON.stringify(normalized.config),
      ]
    );
    const row = inserted.rows[0];
    await syncColumnTotal(client, quiz);
    return { ...row, options: row.options || [], points: Number(row.points) };
  });
  res.status(201).json({ question });
}

// PATCH /api/teacher/quizzes/:id/questions/:questionId
async function updateQuestion(req, res) {
  const { id, questionId } = req.valid.params;
  const quiz = await findQuiz(id, req.teacher.id);
  const normalized = normalizeQuestionBody(req.valid.body);
  const question = await db.withTransaction(async (client) => {
    await assertQuestionsEditable(client, id, quiz.kind);
    const found = await client.query('SELECT id FROM quiz_questions WHERE id = $1 AND quiz_id = $2', [questionId, id]);
    if (found.rowCount === 0) throw notFound('Question not found.');
    const updated = await client.query(
      `UPDATE quiz_questions
          SET question_type = $1, question_text = $2, options = $3::jsonb, correct_index = $4, points = $5,
              config = $6::jsonb, updated_at = NOW()
        WHERE id = $7
        RETURNING id, quiz_id, position, question_type, question_text, options, correct_index, points, config`,
      [
        req.valid.body.question_type,
        req.valid.body.question_text,
        normalized.options === null ? null : JSON.stringify(normalized.options),
        normalized.correct_index,
        normalized.points,
        JSON.stringify(normalized.config),
        questionId,
      ]
    );
    const row = updated.rows[0];
    await syncColumnTotal(client, quiz);
    return { ...row, options: row.options || [], points: Number(row.points) };
  });
  res.json({ question });
}

// DELETE /api/teacher/quizzes/:id/questions/:questionId
async function deleteQuestion(req, res) {
  const { id, questionId } = req.valid.params;
  const quiz = await findQuiz(id, req.teacher.id);
  await db.withTransaction(async (client) => {
    await assertQuestionsEditable(client, id, quiz.kind);
    const found = await client.query('SELECT id, position FROM quiz_questions WHERE id = $1 AND quiz_id = $2', [questionId, id]);
    if (found.rowCount === 0) throw notFound('Question not found.');
    const remaining = await client.query('SELECT COUNT(*)::int AS count FROM quiz_questions WHERE quiz_id = $1', [id]);
    if (remaining.rows[0].count <= 1 && quiz.status === 'published') {
      throw badRequest('A published quiz needs at least one question. Close the quiz first if you want to remove its last question.', {
        errors: { questions: 'A published quiz needs at least one question.' },
      });
    }
    await client.query('DELETE FROM quiz_questions WHERE id = $1', [questionId]);
    await client.query(
      'UPDATE quiz_questions SET position = position - 1 WHERE quiz_id = $1 AND position > $2',
      [id, found.rows[0].position]
    );
    await syncColumnTotal(client, quiz);
  });
  res.json({ message: 'Question deleted.' });
}

// POST /api/teacher/quizzes/:id/attempts/:attemptId/reset
// The learner can take the quiz again, and the old score leaves the
// Grades page with the attempt.
async function resetAttempt(req, res) {
  const { id, attemptId } = req.valid.params;
  const quiz = await findQuiz(id, req.teacher.id);
  const removed = await db.withTransaction(async (client) => {
    const found = await client.query(
      `SELECT a.id, l.first_name, l.middle_name, l.last_name, a.learner_id
         FROM quiz_attempts a JOIN learners l ON l.id = a.learner_id
        WHERE a.id = $1 AND a.quiz_id = $2`,
      [attemptId, id]
    );
    if (found.rowCount === 0) throw notFound('Attempt not found.');
    if (quiz.grade_column_id) {
      await client.query('DELETE FROM grade_scores WHERE column_id = $1 AND learner_id = $2', [quiz.grade_column_id, found.rows[0].learner_id]);
    }
    await client.query('DELETE FROM quiz_attempts WHERE id = $1', [attemptId]);
    return found.rows[0];
  });
  res.json({
    message: `${removed.first_name} ${removed.last_name} can take the ${quiz.kind === 'online_exam' ? 'exam' : 'quiz'} again. Their old score was removed from the Grades page.`,
  });
}

// PUT /api/teacher/quizzes/:id/attempts/:attemptId/review  { reviews }
// The teacher checks the pending answers (essays and flagged
// identifications) and may later edit a reviewed score. When no
// pending answer is left, the attempt becomes checked and its final
// total is written into the Written Works column; until then no score
// sits in Grades.
async function reviewAttempt(req, res) {
  const { id, attemptId } = req.valid.params;
  const quiz = await findQuiz(id, req.teacher.id);
  const result = await db.withTransaction(async (client) => {
    const found = await client.query(
      `SELECT a.id, a.learner_id, a.source, l.first_name, l.last_name
         FROM quiz_attempts a JOIN learners l ON l.id = a.learner_id
        WHERE a.id = $1 AND a.quiz_id = $2`,
      [attemptId, id]
    );
    if (found.rowCount === 0) throw notFound('Attempt not found.');
    const attempt = found.rows[0];
    if (attempt.source !== 'online') {
      throw badRequest('A manual score is already final. Edit the manual score itself instead.');
    }
    for (const review of req.valid.body.reviews) {
      const answer = await client.query(
        `SELECT ans.id, qq.question_type, qq.points
           FROM quiz_answers ans JOIN quiz_questions qq ON qq.id = ans.question_id
          WHERE ans.attempt_id = $1 AND ans.question_id = $2`,
        [attemptId, review.question_id]
      );
      if (answer.rowCount === 0) throw badRequest('One of the answers is not part of this attempt.');
      const row = answer.rows[0];
      if (row.question_type !== 'essay' && row.question_type !== 'identification') {
        throw badRequest('Only essay and identification answers are checked by hand.');
      }
      if (review.points_earned > Number(row.points)) {
        throw badRequest(`Points cannot be more than the question's ${Number(row.points)}.`, {
          errors: { reviews: `At most ${Number(row.points)} points for that question.` },
        });
      }
      await client.query(
        `UPDATE quiz_answers
            SET points_earned = $1, is_correct = $2, needs_review = FALSE,
                teacher_comment = $3, reviewed_at = NOW()
          WHERE id = $4`,
        [
          review.points_earned,
          review.points_earned >= Number(row.points),
          review.comment ? review.comment.trim() : null,
          row.id,
        ]
      );
    }
    const totals = await client.query(
      `SELECT COALESCE(SUM(points_earned), 0)::numeric AS total,
              COUNT(*) FILTER (WHERE needs_review)::int AS pending
         FROM quiz_answers WHERE attempt_id = $1`,
      [attemptId]
    );
    const pending = totals.rows[0].pending;
    const total = Number(totals.rows[0].total);
    if (pending > 0) {
      await client.query(
        "UPDATE quiz_attempts SET checking_status = 'needs_checking', score = NULL WHERE id = $1",
        [attemptId]
      );
      if (quiz.grade_column_id) {
        await client.query('DELETE FROM grade_scores WHERE column_id = $1 AND learner_id = $2', [
          quiz.grade_column_id,
          attempt.learner_id,
        ]);
      }
      return { checking_status: 'needs_checking', score: null, pending, learner: attempt };
    }
    await client.query(
      "UPDATE quiz_attempts SET checking_status = 'checked', score = $1 WHERE id = $2",
      [total, attemptId]
    );
    if (quiz.grade_column_id) {
      await client.query(
        `INSERT INTO grade_scores (column_id, learner_id, score) VALUES ($1, $2, $3)
         ON CONFLICT (column_id, learner_id) DO UPDATE SET score = $3, updated_at = NOW()`,
        [quiz.grade_column_id, attempt.learner_id, total]
      );
      const klass = await findClass(quiz.class_id, quiz.teacher_id, client);
      await grades.clearSubmission(client, quiz.class_id, quiz.quarter, klass.academic_year);
    }
    return { checking_status: 'checked', score: total, pending: 0, learner: attempt };
  });
  res.json({
    checking_status: result.checking_status,
    score: result.score,
    total_points: quiz.total_points,
    pending: result.pending,
    message:
      result.checking_status === 'checked'
        ? `Checked. ${result.learner.first_name} ${result.learner.last_name}: ${result.score} of ${quiz.total_points}, in the ${quiz.grade_column_name || 'Written Works'} column.`
        : `${result.pending} answer${result.pending === 1 ? '' : 's'} still need${result.pending === 1 ? 's' : ''} checking before the score goes to Grades.`,
  });
}

// ---------- Manual scores (learners with no cellphone) ----------

// A manual score needs the quiz's Written Works column, so the quiz must
// be published or closed. A draft has no column yet.
function assertManualScoreAllowed(quiz) {
  if (quiz.status === 'draft' || !quiz.grade_column_id) {
    throw badRequest(
      quiz.kind === 'online_exam'
        ? 'Publish the exam first — a manual score goes into its slot column beside the online scores.'
        : 'Publish the quiz first — a manual score goes into its Written Works column, which is created when the quiz is published.',
      { errors: { status: quiz.kind === 'online_exam' ? 'Publish the exam first.' : 'Publish the quiz first.' } }
    );
  }
}

async function writeManualScore(client, quiz, learnerDbId, score) {
  await client.query(
    `INSERT INTO quiz_attempts (quiz_id, learner_id, score, total_points, source, checking_status, status)
     VALUES ($1, $2, $3, $4, 'manual', 'checked', 'submitted')
     ON CONFLICT (quiz_id, learner_id)
     DO UPDATE SET score = $3, total_points = $4, submitted_at = NOW(), checking_status = 'checked', status = 'submitted'`,
    [quiz.id, learnerDbId, score, quiz.total_points]
  );
  await client.query(
    `INSERT INTO grade_scores (column_id, learner_id, score) VALUES ($1, $2, $3)
     ON CONFLICT (column_id, learner_id) DO UPDATE SET score = $3, updated_at = NOW()`,
    [quiz.grade_column_id, learnerDbId, score]
  );
  const klass = await findClass(quiz.class_id, quiz.teacher_id, client);
  await grades.clearSubmission(client, quiz.class_id, quiz.quarter, klass.academic_year);
}

// PUT /api/teacher/quizzes/:id/manual-scores/:learnerId  { score }
// Encodes (or corrects) one learner's score by hand. A learner who took
// the quiz online cannot be given a manual score — reset the attempt
// first, so there is never a question about which score counts.
async function saveManualScore(req, res) {
  const { id, learnerId } = req.valid.params;
  const { score } = req.valid.body;
  const quiz = await findQuiz(id, req.teacher.id);
  assertManualScoreAllowed(quiz);
  if (score > quiz.total_points) {
    throw badRequest(`The score cannot be more than the quiz total of ${quiz.total_points}.`, {
      errors: { score: `At most ${quiz.total_points}.` },
    });
  }
  const learner = await db.withTransaction(async (client) => {
    const enrolled = await client.query(
      `SELECT l.id, l.first_name, l.last_name FROM class_learners cl
         JOIN learners l ON l.id = cl.learner_id
        WHERE cl.class_id = $1 AND cl.learner_id = $2`,
      [quiz.class_id, learnerId]
    );
    if (enrolled.rowCount === 0) throw notFound('That learner is not enrolled in this class.');
    const existing = await client.query(
      'SELECT source FROM quiz_attempts WHERE quiz_id = $1 AND learner_id = $2',
      [id, learnerId]
    );
    if (existing.rowCount > 0 && existing.rows[0].source === 'online') {
      throw conflict(`This learner already ${quiz.kind === 'online_exam' ? 'started the exam' : 'took the quiz'} online. Reset their attempt first if the manual score should replace it.`);
    }
    await writeManualScore(client, quiz, learnerId, score);
    return enrolled.rows[0];
  });
  res.json({
    message: `Manual score saved for ${learner.first_name} ${learner.last_name}: ${score} of ${quiz.total_points}, in the ${quiz.grade_column_name || 'Written Works'} column.`,
  });
}

// DELETE /api/teacher/quizzes/:id/manual-scores/:learnerId
// Removes a manual score and clears its Written Works cell, like
// resetting an online attempt. The learner can then take the link.
async function deleteManualScore(req, res) {
  const { id, learnerId } = req.valid.params;
  const quiz = await findQuiz(id, req.teacher.id);
  await db.withTransaction(async (client) => {
    const existing = await client.query(
      "SELECT id FROM quiz_attempts WHERE quiz_id = $1 AND learner_id = $2 AND source = 'manual'",
      [id, learnerId]
    );
    if (existing.rowCount === 0) throw notFound('That learner has no manual score for this quiz.');
    if (quiz.grade_column_id) {
      await client.query('DELETE FROM grade_scores WHERE column_id = $1 AND learner_id = $2', [
        quiz.grade_column_id,
        learnerId,
      ]);
    }
    await client.query('DELETE FROM quiz_attempts WHERE id = $1', [existing.rows[0].id]);
  });
  res.json({
    message: `Manual score removed. The ${quiz.grade_column_name || 'Written Works'} cell is blank again.`,
  });
}

// GET /api/teacher/quizzes/:id/manual-scores/template
async function downloadManualScoreTemplate(req, res) {
  const { id } = req.valid.params;
  await findQuiz(id, req.teacher.id);
  sendCsv(
    res,
    quiz.kind === 'online_exam' ? 'online-exam-manual-scores-template.csv' : 'quiz-manual-scores-template.csv',
    [
      { header: 'learner_id', value: () => '' },
      { header: 'score', value: () => '' },
    ],
    []
  );
}

// POST /api/teacher/quizzes/:id/manual-scores/upload  (multipart,
// field "file"; preview=true checks and saves nothing)
// Several manual scores at once: learner_id,score per row. Unknown or
// not-enrolled IDs, scores outside 0..total, a learner who already took
// it online, and a repeated ID are named per row; if any row has a
// mistake, nothing is saved.
async function uploadManualScores(req, res) {
  const { id } = req.valid.params;
  const quiz = await findQuiz(id, req.teacher.id);
  assertManualScoreAllowed(quiz);
  if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
    throw badRequest('Choose a CSV file to upload.', { errors: { file: 'Choose a CSV file.' } });
  }
  if (!String(req.file.originalname || '').toLowerCase().endsWith('.csv')) {
    throw badRequest('Upload a CSV file.', { errors: { file: 'Upload a CSV file.' } });
  }
  const preview = String((req.body && req.body.preview) || '') === 'true';
  const lines = req.file.buffer
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '');
  if (lines.length === 0) {
    throw badRequest('The file has no rows.', { errors: { file: 'The file is empty.' } });
  }
  const splitRow = (line) =>
    line.split(',').map((cell) => cell.trim().replace(/^"(.*)"$/, '$1').trim());
  const header = splitRow(lines[0]).map((cell) => cell.toLowerCase());
  const idIndex = header.findIndex((cell) => cell === 'learner_id' || cell === 'lrn');
  const scoreIndex = header.indexOf('score');
  if (idIndex === -1 || scoreIndex === -1 || header.length !== 2) {
    throw badRequest('The file must have the columns learner_id, score. Download the template and fill it in.', {
      errors: { file: 'Check the columns against the template.' },
    });
  }
  const dataLines = lines.slice(1);
  if (dataLines.length > 500) {
    throw badRequest(`The file has ${dataLines.length} rows. Upload at most 500 scores at a time.`, {
      errors: { file: 'At most 500 rows.' },
    });
  }

  const plan = await db.withTransaction(async (client) => {
    const roster = await client.query(
      `SELECT l.id, l.first_name, l.last_name, l.learner_id,
              a.source AS attempt_source
         FROM class_learners cl JOIN learners l ON l.id = cl.learner_id
         LEFT JOIN quiz_attempts a ON a.quiz_id = $1 AND a.learner_id = l.id
        WHERE cl.class_id = $2`,
      [id, quiz.class_id]
    );
    const byCode = new Map(roster.rows.map((row) => [row.learner_id.trim().toLowerCase(), row]));
    const results = [];
    const actions = [];
    const seen = new Set();
    let failed = 0;
    dataLines.forEach((line, index) => {
      const cells = splitRow(line);
      const learnerCode = cells[idIndex] || '';
      const scoreText = cells[scoreIndex] ?? '';
      const fail = (message) => {
        failed += 1;
        results.push({ row: index + 2, status: 'error', learner_id: learnerCode, message });
      };
      const learner = byCode.get(learnerCode.toLowerCase());
      if (!learner) {
        fail('No learner with this ID is enrolled in this class.');
        return;
      }
      if (seen.has(learner.id)) {
        fail('This learner appears twice in the file. Keep one row per learner.');
        return;
      }
      seen.add(learner.id);
      const score = Number(scoreText);
      if (scoreText === '' || !Number.isFinite(score) || score < 0 || score > quiz.total_points) {
        fail(`Score must be between 0 and ${quiz.total_points}.`);
        return;
      }
      if (learner.attempt_source === 'online') {
        fail(`This learner already ${quiz.kind === 'online_exam' ? 'started the exam' : 'took the quiz'} online. Reset their attempt first.`);
        return;
      }
      results.push({
        row: index + 2,
        status: learner.attempt_source === 'manual' ? 'updated' : 'added',
        learner_id: learnerCode,
        message: `${learner.last_name}, ${learner.first_name}: ${score} of ${quiz.total_points}.`,
      });
      actions.push({ learnerDbId: learner.id, score });
    });

    const summary = { saved: actions.length, failed, total: dataLines.length };
    if (preview) return { summary, results };
    if (failed > 0) {
      throw badRequest('Some rows have mistakes, so nothing was saved. Fix the file and upload it again.', {
        summary,
        results,
      });
    }
    for (const action of actions) {
      await writeManualScore(client, quiz, action.learnerDbId, action.score);
    }
    return { summary, results };
  });

  res.status(preview ? 200 : 201).json({ preview, ...plan });
}

// ---------- Public: taking a quiz / online exam ----------

// Whether new attempts may start right now: published, before any quiz
// deadline, and inside the online exam's open/close window when one is
// set. A learner who already started an exam may finish it (subject to
// the time limit) even if the window closes mid-attempt.
function quizOpen(quiz, now = new Date()) {
  if (quiz.status !== 'published') return false;
  if (quiz.deadline && new Date(quiz.deadline) <= now) return false;
  if (quiz.opens_at && new Date(quiz.opens_at) > now) return false;
  if (quiz.closes_at && new Date(quiz.closes_at) <= now) return false;
  return true;
}

function notOpenMessage(quiz) {
  const noun = quiz.kind === 'online_exam' ? 'exam' : 'quiz';
  if (quiz.status === 'closed') return `This ${noun} is closed. Ask your teacher if it will open again.`;
  if (quiz.opens_at && new Date(quiz.opens_at) > new Date()) {
    return `This ${noun} opens at ${new Date(quiz.opens_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}. Come back then.`;
  }
  if ((quiz.closes_at && new Date(quiz.closes_at) <= new Date()) || (quiz.deadline && new Date(quiz.deadline) <= new Date())) {
    return `The ${quiz.kind === 'online_exam' ? 'exam window has closed' : 'deadline for this quiz has passed'}. Ask your teacher if it will open again.`;
  }
  return `This ${noun} is not open yet. Ask your teacher for the link when it is published.`;
}

function publicQuizShape(quiz, profile, open) {
  return {
    code: quiz.code,
    kind: quiz.kind,
    slot_label: quiz.slot_label,
    title: quiz.title,
    instructions: quiz.instructions,
    status: quiz.status,
    deadline: quiz.deadline,
    quiz_number: quiz.quiz_number,
    quarter: quiz.quarter,
    period_label: profile.periodLabel,
    total_points: quiz.total_points,
    question_count: quiz.question_count,
    // Online-exam controls the learner page shows (fix 36). The score
    // itself stays withheld until results_released and fully checked.
    time_limit_minutes: quiz.time_limit_minutes,
    opens_at: quiz.opens_at,
    closes_at: quiz.closes_at,
    results_released: quiz.results_released,
    server_now: new Date().toISOString(),
    teacher_name: `${quiz.teacher_first_name} ${quiz.teacher_last_name}`,
    class: {
      subject_name: quiz.subject_name,
      grade_level: quiz.grade_level,
      section_name: quiz.section_name,
      academic_year: quiz.academic_year,
    },
    open,
  };
}

// GET /api/quiz/:code and /api/exam/:code  (no sign-in)
// The questions arrive without the answer key. An online exam sends no
// questions here at all: they come from the start call, so the time
// limit and the learner's shuffled order begin together. A draft or
// closed quiz/exam sends only its state.
async function getPublicQuiz(req, res) {
  const { code } = req.valid.params;
  await finalizeExpiredAttempts(db);
  const quiz = await findPublicQuiz(code);
  const profile = await grading.getClassGradingProfile(db, quiz.class_id);
  const open = quizOpen(quiz);
  const questions = open && quiz.kind !== 'online_exam' ? await listQuestions(db, quiz.id, false) : [];
  res.json({ quiz: publicQuizShape(quiz, profile, open), questions });
}

// The learner in the quiz's school, enrolled in the quiz's class. A
// Learner ID of another school, or of a learner not in this class, is
// simply not found — never the row.
async function findQuizLearner(client, quiz, learnerCode) {
  const school = await client.query('SELECT school_id FROM teachers WHERE id = $1', [quiz.teacher_id]);
  const schoolId = school.rows[0] ? school.rows[0].school_id : null;
  const found = await client.query(
    'SELECT id, first_name, middle_name, last_name, learner_id, sex FROM learners WHERE school_id = $1 AND LOWER(learner_id) = LOWER($2)',
    [schoolId, learnerCode]
  );
  if (found.rowCount === 0) {
    throw notFound('No learner with that ID is enrolled in this class. Check the ID and try again.');
  }
  const learner = found.rows[0];
  const enrolled = await client.query('SELECT 1 FROM class_learners WHERE class_id = $1 AND learner_id = $2', [quiz.class_id, learner.id]);
  if (enrolled.rowCount === 0) {
    throw notFound('No learner with that ID is enrolled in this class. Check the ID and try again.');
  }
  return learner;
}

// What the learner may see of their own attempt. An online exam's
// score is withheld until the teacher releases results, and a
// needs-checking attempt has no final score to show either way.
function attemptPublicShape(quiz, row) {
  if (!row) return null;
  const withheld = quiz.kind === 'online_exam' && !quiz.results_released;
  return {
    score: withheld || row.score === null ? null : Number(row.score),
    score_withheld: withheld && row.status !== 'in_progress',
    total_points: Number(row.total_points),
    submitted_at: row.status === 'in_progress' ? null : row.submitted_at,
    source: row.source,
    checking_status: row.checking_status,
    status: row.status,
    started_at: row.started_at || null,
    deadline_at: row.deadline_at || null,
    leave_count: Number(row.leave_count || 0),
  };
}

async function findAttemptRow(client, quizId, learnerDbId, forUpdate = false) {
  const result = await client.query(
    `SELECT a.id, a.quiz_id, a.learner_id, a.score::text AS score, a.total_points::text AS total_points,
            a.submitted_at, a.source, a.checking_status, a.status, a.started_at, a.deadline_at,
            a.display_order, a.draft_answers,
            (SELECT COUNT(*)::int FROM quiz_focus_events fe WHERE fe.attempt_id = a.id) AS leave_count
       FROM quiz_attempts a WHERE a.quiz_id = $1 AND a.learner_id = $2${forUpdate ? ' FOR UPDATE OF a' : ''}`,
    [quizId, learnerDbId]
  );
  return result.rows[0] || null;
}

// GET /api/quiz/:code/lookup?learner_id=  (no sign-in)
// Confirms who the learner is before the questions show, and says
// plainly when they have already submitted or have an exam in progress
// they can resume.
async function lookupPublicLearner(req, res) {
  const { code } = req.valid.params;
  await finalizeExpiredAttempts(db);
  const quiz = await findPublicQuiz(code);
  const learnerCode = learnerIdFromCode(req.valid.query.learner_id);
  const learner = await findQuizLearner(db, quiz, learnerCode);
  const attempt = await findAttemptRow(db, quiz.id, learner.id);
  const inProgress = Boolean(attempt && attempt.status === 'in_progress');
  res.json({
    learner: {
      first_name: learner.first_name,
      last_name: learner.last_name,
      learner_id: learner.learner_id,
      sex: learner.sex,
    },
    already_submitted: Boolean(attempt) && !inProgress,
    in_progress: inProgress,
    attempt: attemptPublicShape(quiz, attempt),
    // Resuming a started exam stays possible after the window closes;
    // starting a new one does not.
    open: quizOpen(quiz) || inProgress,
    server_now: new Date().toISOString(),
  });
}

// ---------- Grading an attempt (shared by quiz submit, exam submit,
// quit, and time-expired finalization) ----------

function validateAnswers(questions, answers) {
  const byId = new Map(questions.map((question) => [question.id, question]));
  const seen = new Set();
  for (const answer of answers) {
    if (!byId.has(answer.question_id)) throw badRequest('One of the answers is not for a question in this quiz.');
    if (seen.has(answer.question_id)) throw badRequest('An answer appears twice.');
    seen.add(answer.question_id);
    const question = byId.get(answer.question_id);
    if (question.question_type === 'mcq' || question.question_type === 'true_false') {
      if (answer.selected_index !== null && answer.selected_index !== undefined) {
        if (answer.selected_index < 0 || answer.selected_index >= question.options.length) {
          throw badRequest('One of the answers is not one of the choices.');
        }
      }
    } else if (question.question_type === 'matching') {
      const picks = answer.answer_json || {};
      if (typeof picks !== 'object' || Array.isArray(picks)) throw badRequest('One matching answer is not in the right form.');
      const pairs = question.config.pairs || [];
      const leftIds = new Set(pairs.map((pair) => pair.id));
      const rightIds = new Set(pairs.map((pair) => pair.right_id));
      for (const [leftId, rightId] of Object.entries(picks)) {
        if (!leftIds.has(leftId) || !rightIds.has(rightId)) {
          throw badRequest('One matching answer is not part of this question.');
        }
      }
    } else if (question.question_type === 'enumeration') {
      if (answer.answer_json !== null && answer.answer_json !== undefined && !Array.isArray(answer.answer_json)) {
        throw badRequest('One enumeration answer is not in the right form.');
      }
    }
  }
}

// Check answers from the stored key. selected_index arrives as the
// position the learner saw; for a shuffled online exam the display
// order maps it back to the stored choice before checking, and the
// stored answer keeps the original position so teacher statistics and
// item analysis read the same as an unshuffled attempt.
function gradeAnswers(questions, answers, displayOrder = null) {
  validateAnswers(questions, answers);
  const totalPoints = questions.reduce((sum, question) => sum + question.points, 0);
  let score = 0;
  let correctCount = 0;
  let pendingCount = 0;
  const rows = questions.map((question) => {
    const answer = answers.find((entry) => entry.question_id === question.id) || {};
    const row = {
      question_id: question.id,
      selected_index: null,
      answer_text: null,
      answer_json: null,
      is_correct: false,
      points_earned: 0,
      needs_review: false,
    };
    const config = question.config || {};
    if (question.question_type === 'mcq' || question.question_type === 'true_false') {
      const displayed = answer.selected_index ?? null;
      const order =
        displayOrder && displayOrder.choices ? displayOrder.choices[question.id] : null;
      row.selected_index =
        displayed !== null && Array.isArray(order) && order[displayed] !== undefined
          ? order[displayed]
          : displayed;
      row.is_correct = row.selected_index !== null && row.selected_index === question.correct_index;
      row.points_earned = row.is_correct ? question.points : 0;
    } else if (question.question_type === 'identification') {
      row.answer_text = (answer.answer_text || '').trim() || null;
      if (row.answer_text) {
        const normalized = normalizeAnswerText(row.answer_text);
        const accepted = (config.accepted_answers || []).map(normalizeAnswerText);
        if (accepted.includes(normalized)) {
          row.is_correct = true;
          row.points_earned = question.points;
        } else if (isNearMatch(normalized, accepted)) {
          // Close spelling: the teacher decides, not an auto-zero.
          row.needs_review = true;
        }
      }
    } else if (question.question_type === 'matching') {
      const picks = answer.answer_json && typeof answer.answer_json === 'object' ? answer.answer_json : {};
      row.answer_json = picks;
      const pairs = config.pairs || [];
      const rightPicks = pairs.filter((pair) => picks[pair.id] === pair.right_id).length;
      row.points_earned = rightPicks * (config.points_per_item || 1);
      row.is_correct = row.points_earned >= question.points;
    } else if (question.question_type === 'enumeration') {
      const given = Array.isArray(answer.answer_json) ? answer.answer_json : [];
      row.answer_json = given.map((item) => String(item).trim()).filter(Boolean);
      const items = config.items || [];
      const usedItems = new Set();
      const seenGiven = new Set();
      let matched = 0;
      for (const itemText of row.answer_json) {
        const normalized = normalizeAnswerText(itemText);
        if (!normalized || seenGiven.has(normalized)) continue; // duplicates count once
        seenGiven.add(normalized);
        const index = items.findIndex(
          (item, itemIndex) =>
            !usedItems.has(itemIndex) &&
            (item.accepted_answers || []).map(normalizeAnswerText).includes(normalized)
        );
        if (index >= 0) {
          usedItems.add(index);
          matched += 1;
        }
      }
      row.points_earned = matched * (config.points_per_item || 1);
      row.is_correct = row.points_earned >= question.points;
    } else if (question.question_type === 'numeric') {
      row.answer_text = (answer.answer_text || '').trim() || null;
      if (row.answer_text) {
        const parsed = parseNumericAnswer(row.answer_text, config.unit);
        // Outside tolerance (or a wrong unit) is simply wrong; no
        // checking flag for numeric answers.
        if (parsed !== null && Math.abs(parsed - config.correct_value) <= (config.tolerance || 0) + 1e-9) {
          row.is_correct = true;
          row.points_earned = question.points;
        }
      }
    } else if (question.question_type === 'essay') {
      row.answer_text = (answer.answer_text || '').trim() || null;
      // A blank essay earns 0 with no checking; a written one waits
      // for the teacher's points.
      if (row.answer_text) row.needs_review = true;
    }
    score += row.points_earned;
    if (row.is_correct) correctCount += 1;
    if (row.needs_review) pendingCount += 1;
    return row;
  });
  return { rows, score, correctCount, pendingCount, totalPoints };
}

// Finish an attempt: grade the answers, store them, and write the
// Grades score — but only once nothing needs checking, so a
// half-checked total never looks like a final score in either the
// Written Works column or the Examinations slot.
async function finalizeAttempt(client, quiz, attempt, answers, status, finishedAt) {
  const questions = await listQuestions(client, quiz.id, true);
  if (questions.length === 0) throw badRequest('This quiz has no questions yet.');
  const graded = gradeAnswers(questions, answers || [], attempt.display_order || null);
  const checkingStatus = graded.pendingCount > 0 ? 'needs_checking' : 'checked';

  await client.query('DELETE FROM quiz_answers WHERE attempt_id = $1', [attempt.id]);
  for (const row of graded.rows) {
    await client.query(
      `INSERT INTO quiz_answers
         (attempt_id, question_id, selected_index, answer_text, answer_json, is_correct, points_earned, needs_review)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)`,
      [
        attempt.id,
        row.question_id,
        row.selected_index,
        row.answer_text,
        row.answer_json === null ? null : JSON.stringify(row.answer_json),
        row.is_correct,
        row.points_earned,
        row.needs_review,
      ]
    );
  }
  await client.query(
    `UPDATE quiz_attempts
        SET score = $1, total_points = $2, checking_status = $3, status = $4,
            submitted_at = $5, draft_answers = NULL
      WHERE id = $6`,
    [
      checkingStatus === 'checked' ? graded.score : null,
      graded.totalPoints,
      checkingStatus,
      status,
      finishedAt,
      attempt.id,
    ]
  );

  if (quiz.grade_column_id) {
    if (checkingStatus === 'checked') {
      await client.query(
        `INSERT INTO grade_scores (column_id, learner_id, score) VALUES ($1, $2, $3)
         ON CONFLICT (column_id, learner_id) DO UPDATE SET score = $3, updated_at = NOW()`,
        [quiz.grade_column_id, attempt.learner_id, graded.score]
      );
    } else {
      await client.query('DELETE FROM grade_scores WHERE column_id = $1 AND learner_id = $2', [
        quiz.grade_column_id,
        attempt.learner_id,
      ]);
    }
    const klass = await findClass(quiz.class_id, quiz.teacher_id, client);
    await grades.clearSubmission(client, quiz.class_id, quiz.quarter, klass.academic_year);
  }

  return {
    score: checkingStatus === 'checked' ? graded.score : null,
    checking_status: checkingStatus,
    total_points: graded.totalPoints,
    correct_count: graded.correctCount,
    total_questions: questions.length,
    status,
    submitted_at: finishedAt,
  };
}

async function findQuizById(client, quizId) {
  const result = await client.query(`${QUIZ_SELECT} WHERE q.id = $1`, [quizId]);
  return result.rowCount === 0 ? null : quizShape(result.rows[0]);
}

// Time ran out and the learner never came back: grade the auto-saved
// draft as of the deadline. Runs lazily whenever results or the exam
// link are read — no background job to keep alive on a free host.
async function finalizeExpiredAttempts(client) {
  const expired = await client.query(
    `SELECT a.id, a.quiz_id FROM quiz_attempts a
       JOIN quizzes q ON q.id = a.quiz_id AND q.kind = 'online_exam'
      WHERE a.status = 'in_progress' AND a.deadline_at IS NOT NULL
        AND a.deadline_at < NOW() - ($1 || ' milliseconds')::interval
      ORDER BY a.deadline_at LIMIT 200`,
    [String(EXAM_GRACE_MS)]
  );
  for (const entry of expired.rows) {
    const run = async (tx) => {
      const attempt = await tx.query(
        'SELECT * FROM quiz_attempts WHERE id = $1 AND status = $2 FOR UPDATE',
        [entry.id, 'in_progress']
      );
      if (attempt.rowCount === 0) return;
      const quiz = await findQuizById(tx, entry.quiz_id);
      if (!quiz) return;
      const row = attempt.rows[0];
      await finalizeAttempt(
        tx,
        quiz,
        row,
        Array.isArray(row.draft_answers) ? row.draft_answers : [],
        'expired',
        row.deadline_at
      );
    };
    if (client === db) await db.withTransaction(run);
    else await run(client);
  }
}

function shuffled(values) {
  const copy = [...values];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// The order one learner sees an online exam in: questions and multiple
// choice options shuffled when the teacher left shuffling on, matching
// Column B always shuffled. Stored on the attempt at start.
function makeDisplayOrder(quiz, questions) {
  const order = { questions: questions.map((question) => question.id), choices: {}, matching: {} };
  if (quiz.shuffle) order.questions = shuffled(order.questions);
  for (const question of questions) {
    if (question.question_type === 'mcq' && quiz.shuffle) {
      order.choices[question.id] = shuffled(question.options.map((_, index) => index));
    }
    if (question.question_type === 'matching') {
      const pairs = (question.config && question.config.pairs) || [];
      order.matching[question.id] = shuffled(pairs.map((pair) => pair.right_id));
    }
  }
  return order;
}

async function startPayload(client, quiz, attempt) {
  const questions = await listQuestions(client, quiz.id, false, attempt.display_order || null);
  return {
    questions,
    draft_answers: Array.isArray(attempt.draft_answers) ? attempt.draft_answers : [],
    started_at: attempt.started_at,
    deadline_at: attempt.deadline_at,
    leave_count: Number(attempt.leave_count || 0),
    server_now: new Date().toISOString(),
  };
}

// POST /api/exam/:code/start  (no sign-in)  { learner_id }
// Begins (or resumes) the learner's one attempt: the server stamps the
// start and the deadline, fixes the shuffled order, and hands back the
// questions. Starting is only allowed while the exam is open; resuming
// a started attempt stays allowed until its time runs out.
async function startPublicExam(req, res) {
  const { code } = req.valid.params;
  const { learner_id } = req.valid.body;
  await finalizeExpiredAttempts(db);
  const quiz = await findPublicQuiz(code);
  if (quiz.kind !== 'online_exam') {
    throw badRequest('This link is a quiz, not an online exam. Open the quiz link your teacher sent.');
  }
  const result = await db.withTransaction(async (client) => {
    const learner = await findQuizLearner(client, quiz, learnerIdFromCode(learner_id));
    const existing = await findAttemptRow(client, quiz.id, learner.id, true);
    if (existing) {
      if (existing.status === 'in_progress') {
        return { resumed: true, payload: await startPayload(client, quiz, existing), learner };
      }
      throw conflict(
        existing.source === 'manual'
          ? 'Your teacher has already recorded a score for you for this exam. Ask your teacher if you should take it online instead.'
          : existing.status === 'expired'
            ? 'Your time for this exam already ran out and your answers were submitted. Ask your teacher to reset your attempt if something went wrong.'
            : 'You have already submitted this exam. Ask your teacher to reset your attempt if something went wrong.'
      );
    }
    if (!quizOpen(quiz)) {
      throw badRequest(notOpenMessage(quiz), { errors: { quiz: 'This exam is not open.' } });
    }
    const questions = await listQuestions(client, quiz.id, true);
    if (questions.length === 0) throw badRequest('This exam has no questions yet.');
    const now = new Date();
    const deadlineAt = quiz.time_limit_minutes
      ? new Date(now.getTime() + quiz.time_limit_minutes * 60 * 1000)
      : null;
    const displayOrder = makeDisplayOrder(quiz, questions);
    const totalPoints = questions.reduce((sum, question) => sum + question.points, 0);
    const inserted = await client.query(
      `INSERT INTO quiz_attempts
         (quiz_id, learner_id, score, total_points, checking_status, status,
          started_at, deadline_at, display_order, draft_answers, submitted_at)
       VALUES ($1, $2, NULL, $3, 'checked', 'in_progress', $4, $5, $6::jsonb, '[]'::jsonb, $4)
       RETURNING id`,
      [quiz.id, learner.id, totalPoints, now, deadlineAt, JSON.stringify(displayOrder)]
    );
    const attempt = await findAttemptRow(client, quiz.id, learner.id);
    void inserted;
    return { resumed: false, payload: await startPayload(client, quiz, attempt), learner };
  });
  res.status(result.resumed ? 200 : 201).json({
    ...result.payload,
    resumed: result.resumed,
    learner_name: `${result.learner.first_name} ${result.learner.last_name}`,
    message: result.resumed ? 'Welcome back. Your saved answers are here.' : 'Good luck.',
  });
}

// POST /api/exam/:code/draft  (no sign-in)  { learner_id, answers }
// Auto-save while the exam is in progress. Past the deadline (plus the
// short grace), the draft as of expiry is graded and the late answers
// are ignored, so nobody can keep answering past the limit.
async function savePublicDraft(req, res) {
  const { code } = req.valid.params;
  const { learner_id, answers } = req.valid.body;
  const quiz = await findPublicQuiz(code);
  if (quiz.kind !== 'online_exam') throw badRequest('This link is a quiz, not an online exam.');
  const result = await db.withTransaction(async (client) => {
    const learner = await findQuizLearner(client, quiz, learnerIdFromCode(learner_id));
    const attempt = await findAttemptRow(client, quiz.id, learner.id, true);
    if (!attempt || attempt.status !== 'in_progress') {
      throw conflict('This exam attempt is already finished.');
    }
    if (attempt.deadline_at && new Date(attempt.deadline_at).getTime() + EXAM_GRACE_MS < Date.now()) {
      const finished = await finalizeAttempt(
        client,
        quiz,
        attempt,
        Array.isArray(attempt.draft_answers) ? attempt.draft_answers : [],
        'expired',
        attempt.deadline_at
      );
      return { finalized: true, ...finished };
    }
    const questions = await listQuestions(client, quiz.id, true);
    validateAnswers(questions, answers);
    await client.query(
      'UPDATE quiz_attempts SET draft_answers = $1::jsonb, draft_saved_at = NOW() WHERE id = $2',
      [JSON.stringify(answers), attempt.id]
    );
    return { finalized: false, deadline_at: attempt.deadline_at };
  });
  res.json({ ...result, server_now: new Date().toISOString() });
}

// POST /api/exam/:code/violation  (no sign-in)  { learner_id, kind }
// Exam focus mode, warn and log only: leaving the exam page is recorded
// with the server time and the learner is warned on screen. Nothing is
// submitted and no points are deducted by the system — the teacher
// sees the log in the results and decides. One leave fires several
// browser events at once, so events within two seconds count once.
async function recordFocusViolation(req, res) {
  const { code } = req.valid.params;
  const { learner_id, kind } = req.valid.body;
  const quiz = await findPublicQuiz(code);
  if (quiz.kind !== 'online_exam') throw badRequest('This link is a quiz, not an online exam.');
  const result = await db.withTransaction(async (client) => {
    const learner = await findQuizLearner(client, quiz, learnerIdFromCode(learner_id));
    const attempt = await findAttemptRow(client, quiz.id, learner.id, true);
    if (!attempt || attempt.status !== 'in_progress') {
      throw conflict('This exam attempt is already finished.');
    }
    const last = await client.query(
      'SELECT created_at FROM quiz_focus_events WHERE attempt_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1',
      [attempt.id]
    );
    const deduped =
      last.rowCount > 0 && Date.now() - new Date(last.rows[0].created_at).getTime() < 2000;
    if (!deduped) {
      await client.query('INSERT INTO quiz_focus_events (attempt_id, kind) VALUES ($1, $2)', [
        attempt.id,
        kind,
      ]);
    }
    const count = await client.query(
      'SELECT COUNT(*)::int AS count FROM quiz_focus_events WHERE attempt_id = $1',
      [attempt.id]
    );
    return { leave_count: count.rows[0].count, deduped };
  });
  res.json({
    ...result,
    message: `You left the exam page. This has been recorded (${result.leave_count} time${result.leave_count === 1 ? '' : 's'}).`,
  });
}

// POST /api/quiz/:code/submit and /api/exam/:code/submit  (no sign-in)
// { learner_id, answers, quit? }
// Checking happens here, from the stored answer key. A quiz submits in
// one step as before; an online exam finishes the started attempt
// (submit, quit, or time expired), and its score stays withheld until
// the teacher releases results.
async function submitPublicQuiz(req, res) {
  const { code } = req.valid.params;
  const { learner_id, answers, quit } = req.valid.body;
  await finalizeExpiredAttempts(db);
  const quiz = await findPublicQuiz(code);
  const isExam = quiz.kind === 'online_exam';
  if (!isExam && !quizOpen(quiz)) {
    throw badRequest(notOpenMessage(quiz), { errors: { quiz: 'This quiz is not open.' } });
  }

  const result = await db.withTransaction(async (client) => {
    const learner = await findQuizLearner(client, quiz, learnerIdFromCode(learner_id));
    const existing = await findAttemptRow(client, quiz.id, learner.id, true);

    if (isExam) {
      if (!existing) {
        throw badRequest('Start the exam first, then submit it. Reload the exam link if the page looks stuck.');
      }
      if (existing.status !== 'in_progress') {
        throw conflict(
          existing.source === 'manual'
            ? 'Your teacher has already recorded a score for you for this exam.'
            : 'You have already submitted this exam. Ask your teacher to reset your attempt if something went wrong.'
        );
      }
      const expired =
        existing.deadline_at &&
        new Date(existing.deadline_at).getTime() + EXAM_GRACE_MS < Date.now();
      const finished = expired
        ? await finalizeAttempt(
            client,
            quiz,
            existing,
            Array.isArray(existing.draft_answers) ? existing.draft_answers : [],
            'expired',
            existing.deadline_at
          )
        : await finalizeAttempt(client, quiz, existing, answers, quit ? 'quit' : 'submitted', new Date());
      return { ...finished, learner_name: `${learner.first_name} ${learner.last_name}` };
    }

    if (existing) {
      throw conflict(
        existing.source === 'manual'
          ? 'Your teacher has already recorded a score for you for this quiz. Ask your teacher if you should take it online instead.'
          : 'You have already submitted this quiz. Ask your teacher to reset your attempt if something went wrong.'
      );
    }
    const questions = await listQuestions(client, quiz.id, true);
    if (questions.length === 0) throw badRequest('This quiz has no questions yet.');
    const totalPoints = questions.reduce((sum, question) => sum + question.points, 0);
    const inserted = await client.query(
      `INSERT INTO quiz_attempts (quiz_id, learner_id, score, total_points, checking_status, status)
       VALUES ($1, $2, NULL, $3, 'checked', 'submitted') RETURNING id`,
      [quiz.id, learner.id, totalPoints]
    );
    const attempt = { id: inserted.rows[0].id, learner_id: learner.id, display_order: null };
    const finished = await finalizeAttempt(client, quiz, attempt, answers, 'submitted', new Date());
    return { ...finished, learner_name: `${learner.first_name} ${learner.last_name}` };
  });

  const withheld = isExam && !quiz.results_released;
  res.status(201).json({
    ...result,
    score: withheld ? null : result.score,
    score_withheld: withheld,
    message: withheld
      ? result.status === 'expired'
        ? 'Time is up. Your answers were submitted. Your teacher will release the results.'
        : 'Submitted. Your teacher will release the results.'
      : result.checking_status === 'needs_checking'
        ? `Submitted. Your teacher still has to check part of this ${isExam ? 'exam' : 'quiz'}, so your final score is not ready yet.`
        : `Submitted. You scored ${result.score} out of ${result.total_points}.`,
  });
}

module.exports = {
  listQuizzes,
  createQuiz,
  getQuiz,
  updateQuiz,
  publishQuiz,
  closeQuiz,
  deleteQuiz,
  addQuestion,
  updateQuestion,
  deleteQuestion,
  resetAttempt,
  reviewAttempt,
  saveManualScore,
  deleteManualScore,
  downloadManualScoreTemplate,
  uploadManualScores,
  getPublicQuiz,
  lookupPublicLearner,
  startPublicExam,
  savePublicDraft,
  recordFocusViolation,
  submitPublicQuiz,
  quizOpen,
};
