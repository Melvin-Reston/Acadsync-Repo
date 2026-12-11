// Online exam (Batch 13 fix 36) tests: the quiz engine filling an
// Examinations slot — slot occupancy across paper and online formats,
// publish linking the slot column with its 30/30/40 share, start /
// draft / submit with a server time limit and open-close window,
// per-learner shuffling scored correctly, withheld results until the
// teacher releases them, focus-mode warn-and-log (never auto-submit),
// manual scores for learners with no device, and essay needs-checking
// keeping the slot column blank until reviewed. Run with: npm test
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { api, pool, resetDatabase, signIn, bearer, ADMIN } = require('./helpers');

let adminToken;
let schoolId;
let counter = 0;
let teacherToken;
let otherTeacherToken;

async function signup() {
  counter += 1;
  const response = await api()
    .post('/api/teacher-auth/register')
    .send({
      first_name: 'Exam',
      last_name: `Teacher${counter}`,
      email: `examteacher${counter}@test.local`,
      mobile: '09171234567',
      school_id: schoolId,
      password: 'TeacherPass123',
      terms_accepted: true,
    });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.token;
}

async function makeClass(token) {
  counter += 1;
  const subject = await api()
    .post('/api/teacher/subjects')
    .set(bearer(token))
    .send({ name: `ExamSubject${counter}`, grade_level: 10 });
  assert.equal(subject.status, 201, JSON.stringify(subject.body));
  const response = await api()
    .post('/api/teacher/classes')
    .set(bearer(token))
    .send({
      subject_id: subject.body.subject.id,
      grade_level: 10,
      section_name: `ExamSection${counter}`,
      room: 'Room 1',
      academic_year: '2026-2027',
    });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.class;
}

async function makeLearner(token, klass, sex = 'Female') {
  counter += 1;
  const response = await api()
    .post('/api/teacher/learners')
    .set(bearer(token))
    .send({ first_name: 'Learner', last_name: `Exam${counter}`, sex, learner_id: `STU-2026-${4000 + counter}` });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  const learner = response.body.learner;
  const enrolled = await api()
    .post(`/api/teacher/classes/${klass.id}/learners`)
    .set(bearer(token))
    .send({ learner_id: learner.id });
  assert.equal(enrolled.status, 201, JSON.stringify(enrolled.body));
  return learner;
}

async function createOnlineExam(token, klass, overrides = {}) {
  return api()
    .post('/api/teacher/quizzes')
    .set(bearer(token))
    .send({
      class_id: klass.id,
      quarter: 1,
      quiz_number: 1,
      title: 'Online Exam',
      instructions: 'Answer all questions.',
      kind: 'online_exam',
      slot: 'summative_1',
      ...overrides,
    });
}

async function addQuestion(token, quizId, body) {
  const response = await api().post(`/api/teacher/quizzes/${quizId}/questions`).set(bearer(token)).send(body);
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.question;
}

const DEFAULT_QUESTIONS = [
  { question_type: 'mcq', question_text: 'What is 2 + 2?', options: ['3', '4', '5', '6'], correct_index: 1, points: 2 },
  { question_type: 'true_false', question_text: 'The sun rises in the west.', correct_index: 1, points: 1 },
  { question_type: 'identification', question_text: 'Process plants use to make food?', points: 2, config: { accepted_answers: ['Photosynthesis'] } },
];

// A published online exam in a fresh class with enrolled learners.
async function publishedExam(overrides = {}, questions = DEFAULT_QUESTIONS, learnerCount = 3) {
  const klass = await makeClass(teacherToken);
  const learners = [];
  for (let i = 0; i < learnerCount; i += 1) {
    learners.push(await makeLearner(teacherToken, klass, i % 2 === 0 ? 'Male' : 'Female'));
  }
  const created = await createOnlineExam(teacherToken, klass, overrides);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const exam = created.body.quiz;
  for (const question of questions) await addQuestion(teacherToken, exam.id, question);
  const published = await api().post(`/api/teacher/quizzes/${exam.id}/publish`).set(bearer(teacherToken));
  assert.equal(published.status, 200, JSON.stringify(published.body));
  return { klass, learners, exam: published.body.quiz, code: exam.code };
}

async function getSheet(token, classId, quarter = 1) {
  const response = await api().get(`/api/teacher/grades/${classId}?quarter=${quarter}`).set(bearer(token));
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

async function slotScore(klass, examId, learner) {
  const sheet = await getSheet(teacherToken, klass.id, 1);
  const column = sheet.columns.find((entry) => entry.quiz_id === examId);
  assert.ok(column, JSON.stringify(sheet.columns));
  const row = sheet.learners.find((entry) => entry.learner_id === learner.learner_id);
  return { column, score: row.scores[column.id] ?? null };
}

async function startExam(code, learner) {
  return api().post(`/api/exam/${code}/start`).send({ learner_id: learner.learner_id });
}

// Answer every started question correctly, wherever shuffling put it:
// multiple choice by finding the right option's text, the rest by type.
function correctAnswers(started) {
  return started.questions.map((question) => {
    if (question.question_type === 'mcq') {
      const rightText = { 'What is 2 + 2?': '4' }[question.question_text];
      return { question_id: question.id, selected_index: question.options.indexOf(rightText) };
    }
    if (question.question_type === 'true_false') return { question_id: question.id, selected_index: 1 };
    if (question.question_type === 'identification') return { question_id: question.id, answer_text: 'photosynthesis' };
    if (question.question_type === 'essay') return { question_id: question.id, answer_text: 'My explanation.' };
    return { question_id: question.id, selected_index: null };
  });
}

before(async () => {
  await resetDatabase();
  adminToken = await signIn(ADMIN);
  const school = await api()
    .post('/api/schools')
    .set(bearer(adminToken))
    .send({ name: 'Online Exam Test School', category: 'Secondary', school_type: 'Private', city_region: 'Test City', principal_contact: 'Test Principal' });
  assert.equal(school.status, 201, JSON.stringify(school.body));
  schoolId = school.body.school.id;
  teacherToken = await signup();
  otherTeacherToken = await signup();
});

after(async () => {
  await pool.end();
});

describe('online exam slots (fix 36)', () => {
  test('slot required; paper and online block each other; publish links the slot column at 30/30/40; delete frees it', async () => {
    const klass = await makeClass(teacherToken);
    await makeLearner(teacherToken, klass);

    const noSlot = await createOnlineExam(teacherToken, klass, { slot: undefined });
    assert.equal(noSlot.status, 400, JSON.stringify(noSlot.body));

    // A paper exam in Summative Test 1 blocks an online exam there.
    const paper = await api()
      .post('/api/teacher/exams')
      .set(bearer(teacherToken))
      .send({ class_id: klass.id, quarter: 1, slot: 'summative_1', exam_number: 1, title: 'Paper ST1', question_count: 5, points_each: 2 });
    assert.equal(paper.status, 201, JSON.stringify(paper.body));
    const blocked = await createOnlineExam(teacherToken, klass, { slot: 'summative_1' });
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
    assert.match(blocked.body.message, /already has an exam/);

    // The online exam takes Term Exam; a paper exam is then blocked.
    const { exam } = await (async () => {
      const created = await createOnlineExam(teacherToken, klass, { slot: 'term_exam', quiz_number: 2 });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.quiz.kind, 'online_exam');
      assert.equal(created.body.quiz.slot_label, 'Term Exam');
      assert.equal(created.body.quiz.shuffle, true, 'shuffling defaults on for online exams');
      for (const question of DEFAULT_QUESTIONS) await addQuestion(teacherToken, created.body.quiz.id, question);
      const published = await api().post(`/api/teacher/quizzes/${created.body.quiz.id}/publish`).set(bearer(teacherToken));
      assert.equal(published.status, 200, JSON.stringify(published.body));
      return { exam: published.body.quiz };
    })();
    const paperBlocked = await api()
      .post('/api/teacher/exams')
      .set(bearer(teacherToken))
      .send({ class_id: klass.id, quarter: 1, slot: 'term_exam', exam_number: 2, title: 'Paper Term', question_count: 5, points_each: 2 });
    assert.equal(paperBlocked.status, 409, JSON.stringify(paperBlocked.body));

    // The slot column: standard label, 40 share, highest = question total.
    const sheet = await getSheet(teacherToken, klass.id, 1);
    const column = sheet.columns.find((entry) => entry.quiz_id === exam.id);
    assert.ok(column, JSON.stringify(sheet.columns));
    assert.equal(column.name, 'Term Exam');
    assert.equal(column.sub_weight, 40);
    assert.equal(column.highest_possible, 5);
    assert.equal(exam.grade_column_id, column.id);
    assert.equal(exam.grade_column_name, 'Term Exam');

    // Slots list shows both formats taken, with the reason.
    const slots = await api().get(`/api/teacher/exams/slots?class_id=${klass.id}&quarter=1`).set(bearer(teacherToken));
    assert.deepEqual(
      slots.body.slots.map((slot) => [slot.slot, slot.available]),
      [['summative_1', false], ['summative_2', true], ['term_exam', false]]
    );

    // Deleting the online exam frees the slot for a paper exam.
    const removed = await api().delete(`/api/teacher/quizzes/${exam.id}`).set(bearer(teacherToken));
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.match(removed.body.message, /slot is blank again/);
    const paperNow = await api()
      .post('/api/teacher/exams')
      .set(bearer(teacherToken))
      .send({ class_id: klass.id, quarter: 1, slot: 'term_exam', exam_number: 3, title: 'Paper Term', question_count: 5, points_each: 2 });
    assert.equal(paperNow.status, 201, JSON.stringify(paperNow.body));
  });

  test('quizzes list by kind; a plain quiz still scores into Written Works and shows its score', async () => {
    const klass = await makeClass(teacherToken);
    const learner = await makeLearner(teacherToken, klass);
    const quiz = await api()
      .post('/api/teacher/quizzes')
      .set(bearer(teacherToken))
      .send({ class_id: klass.id, quarter: 1, quiz_number: 1, title: 'Plain Quiz', instructions: '' });
    assert.equal(quiz.status, 201, JSON.stringify(quiz.body));
    assert.equal(quiz.body.quiz.kind, 'quiz');
    assert.equal(quiz.body.quiz.shuffle, false);
    await addQuestion(teacherToken, quiz.body.quiz.id, DEFAULT_QUESTIONS[0]);
    await api().post(`/api/teacher/quizzes/${quiz.body.quiz.id}/publish`).set(bearer(teacherToken));

    const quizzesOnly = await api().get('/api/teacher/quizzes?kind=quiz').set(bearer(teacherToken));
    assert.ok(quizzesOnly.body.items.some((item) => item.id === quiz.body.quiz.id));
    assert.ok(quizzesOnly.body.items.every((item) => item.kind === 'quiz'));
    const examsOnly = await api().get('/api/teacher/quizzes?kind=online_exam').set(bearer(teacherToken));
    assert.ok(examsOnly.body.items.every((item) => item.kind === 'online_exam'));

    const pub = await api().get(`/api/quiz/${quiz.body.quiz.code}`);
    const submitted = await api()
      .post(`/api/quiz/${quiz.body.quiz.code}/submit`)
      .send({ learner_id: learner.learner_id, answers: [{ question_id: pub.body.questions[0].id, selected_index: 1 }] });
    assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
    assert.equal(submitted.body.score, 2, 'quiz score is shown at once, as before');
  });
});

describe('taking an online exam (fix 36)', () => {
  test('start shuffles and scores correctly; score withheld until released; one attempt; ownership', async () => {
    const { klass, learners, exam, code } = await publishedExam({ time_limit_minutes: 60 });

    // The public read sends no questions and no key material.
    const pub = await api().get(`/api/exam/${code}`);
    assert.equal(pub.status, 200, JSON.stringify(pub.body));
    assert.equal(pub.body.quiz.kind, 'online_exam');
    assert.deepEqual(pub.body.questions, []);
    assert.equal(JSON.stringify(pub.body).includes('Photosynthesis'), false);

    const started = await startExam(code, learners[0]);
    assert.equal(started.status, 201, JSON.stringify(started.body));
    assert.equal(started.body.questions.length, 3);
    assert.ok(started.body.deadline_at, 'server deadline is set from the time limit');
    assert.equal(JSON.stringify(started.body).includes('Photosynthesis'), false, 'accepted answer leaked');
    assert.equal(JSON.stringify(started.body).includes('correct_index'), false, 'answer key leaked');

    // Resume returns the same attempt with the saved draft.
    const draft = await api()
      .post(`/api/exam/${code}/draft`)
      .send({ learner_id: learners[0].learner_id, answers: correctAnswers(started.body) });
    assert.equal(draft.status, 200, JSON.stringify(draft.body));
    const resumed = await startExam(code, learners[0]);
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.resumed, true);
    assert.equal(resumed.body.draft_answers.length, 3);
    assert.deepEqual(
      resumed.body.questions.map((q) => q.id),
      started.body.questions.map((q) => q.id),
      'resumed order is the same shuffled order'
    );

    const submitted = await api()
      .post(`/api/exam/${code}/submit`)
      .send({ learner_id: learners[0].learner_id, answers: correctAnswers(started.body) });
    assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
    assert.equal(submitted.body.score, null, 'score withheld before release');
    assert.equal(submitted.body.score_withheld, true);
    assert.equal((await slotScore(klass, exam.id, learners[0])).score, 5, 'full marks in the slot column');

    const lookup = await api().get(`/api/exam/${code}/lookup?learner_id=${learners[0].learner_id}`);
    assert.equal(lookup.body.already_submitted, true);
    assert.equal(lookup.body.attempt.score, null, 'lookup also withholds the score');

    const again = await startExam(code, learners[0]);
    assert.equal(again.status, 409, JSON.stringify(again.body));

    // Teacher releases results; the learner now sees the score.
    const released = await api()
      .patch(`/api/teacher/quizzes/${exam.id}`)
      .set(bearer(teacherToken))
      .send({ results_released: true });
    assert.equal(released.status, 200, JSON.stringify(released.body));
    const lookupAfter = await api().get(`/api/exam/${code}/lookup?learner_id=${learners[0].learner_id}`);
    assert.equal(lookupAfter.body.attempt.score, 5);

    // Another teacher cannot read or change this exam.
    const otherDetail = await api().get(`/api/teacher/quizzes/${exam.id}`).set(bearer(otherTeacherToken));
    assert.equal(otherDetail.status, 404);
    const otherPatch = await api()
      .patch(`/api/teacher/quizzes/${exam.id}`)
      .set(bearer(otherTeacherToken))
      .send({ results_released: false });
    assert.equal(otherPatch.status, 404);
  });

  test('essay needs checking: slot blank and score hidden until reviewed, even after release', async () => {
    const { klass, learners, exam, code } = await publishedExam({}, [
      DEFAULT_QUESTIONS[0],
      { question_type: 'essay', question_text: 'Explain your answer.', points: 10, config: { scoring_guide: 'Steps 5, final 5.' } },
    ]);
    const started = await startExam(code, learners[0]);
    assert.equal(started.status, 201, JSON.stringify(started.body));
    assert.equal(JSON.stringify(started.body).includes('Steps 5'), false, 'scoring guide leaked');
    const submitted = await api()
      .post(`/api/exam/${code}/submit`)
      .send({ learner_id: learners[0].learner_id, answers: correctAnswers(started.body) });
    assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
    assert.equal(submitted.body.checking_status, 'needs_checking');
    assert.equal((await slotScore(klass, exam.id, learners[0])).score, null, 'pending score reached the slot');

    await api().patch(`/api/teacher/quizzes/${exam.id}`).set(bearer(teacherToken)).send({ results_released: true });
    const lookup = await api().get(`/api/exam/${code}/lookup?learner_id=${learners[0].learner_id}`);
    assert.equal(lookup.body.attempt.score, null, 'release does not reveal a pending score');

    const detail = await api().get(`/api/teacher/quizzes/${exam.id}`).set(bearer(teacherToken));
    const attempt = detail.body.attempts.find((entry) => entry.learner_id === learners[0].id);
    const essay = attempt.answers.find((answer) => answer.question_type === 'essay');
    const reviewed = await api()
      .put(`/api/teacher/quizzes/${exam.id}/attempts/${attempt.id}/review`)
      .set(bearer(teacherToken))
      .send({ reviews: [{ question_id: essay.question_id, points_earned: 8, comment: 'Good steps.' }] });
    assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body));
    assert.equal((await slotScore(klass, exam.id, learners[0])).score, 10, '2 + 8 in the slot after checking');
    const lookupAfter = await api().get(`/api/exam/${code}/lookup?learner_id=${learners[0].learner_id}`);
    assert.equal(lookupAfter.body.attempt.score, 10);
  });

  test('focus mode warns and logs only: deduped, counted in results and CSV, never auto-submits', async () => {
    const { learners, exam, code } = await publishedExam({ time_limit_minutes: 60 });
    const started = await startExam(code, learners[0]);
    assert.equal(started.status, 201, JSON.stringify(started.body));

    const first = await api().post(`/api/exam/${code}/violation`).send({ learner_id: learners[0].learner_id, kind: 'visibility' });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.leave_count, 1);
    assert.match(first.body.message, /has been recorded/);
    // The blur that fires with the same leave counts once.
    const blur = await api().post(`/api/exam/${code}/violation`).send({ learner_id: learners[0].learner_id, kind: 'blur' });
    assert.equal(blur.body.leave_count, 1);
    assert.equal(blur.body.deduped, true);

    // A later leave counts again.
    await pool.query("UPDATE quiz_focus_events SET created_at = NOW() - INTERVAL '10 seconds'");
    const second = await api().post(`/api/exam/${code}/violation`).send({ learner_id: learners[0].learner_id, kind: 'fullscreen' });
    assert.equal(second.body.leave_count, 2);

    // Still in progress: warn and log only, no auto-submit.
    const lookup = await api().get(`/api/exam/${code}/lookup?learner_id=${learners[0].learner_id}`);
    assert.equal(lookup.body.in_progress, true);
    assert.equal(lookup.body.attempt.leave_count, 2);

    const submitted = await api()
      .post(`/api/exam/${code}/submit`)
      .send({ learner_id: learners[0].learner_id, answers: correctAnswers(started.body) });
    assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
    assert.equal(submitted.body.status, 'submitted');

    const detail = await api().get(`/api/teacher/quizzes/${exam.id}`).set(bearer(teacherToken));
    const attempt = detail.body.attempts.find((entry) => entry.learner_id === learners[0].id);
    assert.equal(attempt.leave_count, 2);
    assert.equal(attempt.focus_events.length, 2);
    assert.equal(attempt.score, 5, 'leaving deducts nothing by itself');

    const csv = await api().get(`/api/teacher/quizzes/${exam.id}?format=csv`).set(bearer(teacherToken));
    assert.equal(csv.status, 200);
    assert.match(csv.text, /Times left exam page/);
    assert.match(csv.text, /,2(\r?\n|$)/);
  });

  test('quit ends the attempt with the answers so far, marked quit', async () => {
    const { klass, learners, exam, code } = await publishedExam({});
    const started = await startExam(code, learners[0]);
    const answers = correctAnswers(started.body).slice(0, 1);
    const quit = await api()
      .post(`/api/exam/${code}/submit`)
      .send({ learner_id: learners[0].learner_id, answers, quit: true });
    assert.equal(quit.status, 201, JSON.stringify(quit.body));
    assert.equal(quit.body.status, 'quit');
    const detail = await api().get(`/api/teacher/quizzes/${exam.id}`).set(bearer(teacherToken));
    assert.equal(detail.body.attempts[0].status, 'quit');
    assert.ok((await slotScore(klass, exam.id, learners[0])).score !== null);
  });
});

describe('time limit and window (fix 36)', () => {
  test('expired attempt is graded from the draft; a late submit cannot improve it', async () => {
    const { klass, learners, exam, code } = await publishedExam({ time_limit_minutes: 30 });
    const started = await startExam(code, learners[0]);
    assert.equal(started.status, 201, JSON.stringify(started.body));
    // Draft: only the True/False right (1 of 5).
    const draftAnswers = started.body.questions.map((question) => ({
      question_id: question.id,
      selected_index: question.question_type === 'true_false' ? 1 : null,
      answer_text: null,
    }));
    const draft = await api().post(`/api/exam/${code}/draft`).send({ learner_id: learners[0].learner_id, answers: draftAnswers });
    assert.equal(draft.status, 200, JSON.stringify(draft.body));

    // Time runs out (past the grace) before the learner returns.
    await pool.query(
      "UPDATE quiz_attempts SET deadline_at = NOW() - INTERVAL '5 minutes' WHERE quiz_id = $1",
      [exam.id]
    );
    // A late submit with perfect answers is ignored; the draft counts.
    const late = await api()
      .post(`/api/exam/${code}/submit`)
      .send({ learner_id: learners[0].learner_id, answers: correctAnswers(started.body) });
    assert.equal(late.status, 409, JSON.stringify(late.body));
    const detail = await api().get(`/api/teacher/quizzes/${exam.id}`).set(bearer(teacherToken));
    const attempt = detail.body.attempts.find((entry) => entry.learner_id === learners[0].id);
    assert.equal(attempt.status, 'expired');
    assert.equal(attempt.score, 1, 'graded from the auto-saved draft');
    assert.equal((await slotScore(klass, exam.id, learners[0])).score, 1);
  });

  test('window: cannot start before opening; started inside may finish after closing', async () => {
    const opens = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const { learners, exam, code } = await publishedExam({ opens_at: opens });
    const early = await startExam(code, learners[0]);
    assert.equal(early.status, 400, JSON.stringify(early.body));
    assert.match(early.body.message, /opens at/);

    // Open it now, start, then close the window mid-attempt.
    await pool.query('UPDATE quizzes SET opens_at = NOW() - INTERVAL \'1 minute\', closes_at = NOW() + INTERVAL \'1 hour\' WHERE id = $1', [exam.id]);
    const started = await startExam(code, learners[0]);
    assert.equal(started.status, 201, JSON.stringify(started.body));
    await pool.query('UPDATE quizzes SET closes_at = NOW() - INTERVAL \'1 minute\' WHERE id = $1', [exam.id]);

    const lateStart = await startExam(code, learners[1]);
    assert.equal(lateStart.status, 400, JSON.stringify(lateStart.body));

    const submitted = await api()
      .post(`/api/exam/${code}/submit`)
      .send({ learner_id: learners[0].learner_id, answers: correctAnswers(started.body) });
    assert.equal(submitted.status, 201, JSON.stringify(submitted.body));
    assert.equal(submitted.body.status, 'submitted');
  });

  test('controls lock once an attempt exists', async () => {
    const { learners, exam, code } = await publishedExam({ time_limit_minutes: 60 });
    const before = await api()
      .patch(`/api/teacher/quizzes/${exam.id}`)
      .set(bearer(teacherToken))
      .send({ time_limit_minutes: 45 });
    assert.equal(before.status, 200, JSON.stringify(before.body));
    assert.equal(before.body.quiz.time_limit_minutes, 45);

    await startExam(code, learners[0]);
    const locked = await api()
      .patch(`/api/teacher/quizzes/${exam.id}`)
      .set(bearer(teacherToken))
      .send({ time_limit_minutes: 10 });
    assert.equal(locked.status, 400, JSON.stringify(locked.body));
    assert.match(locked.body.message, /already started/);

    // Resending the unchanged controls (as the details form does)
    // with a new title still saves.
    const renamed = await api()
      .patch(`/api/teacher/quizzes/${exam.id}`)
      .set(bearer(teacherToken))
      .send({ title: 'Renamed exam', time_limit_minutes: 45, shuffle: true });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(renamed.body.quiz.title, 'Renamed exam');
  });
});

describe('manual scores for the online exam (fix 36)', () => {
  test('typed manual score lands in the slot marked Manual; online attempt blocks it', async () => {
    const { klass, learners, exam, code } = await publishedExam({});
    const manual = await api()
      .put(`/api/teacher/quizzes/${exam.id}/manual-scores/${learners[0].id}`)
      .set(bearer(teacherToken))
      .send({ score: 4 });
    assert.equal(manual.status, 200, JSON.stringify(manual.body));
    assert.match(manual.body.message, /Summative Test 1/);
    assert.equal((await slotScore(klass, exam.id, learners[0])).score, 4);

    const detail = await api().get(`/api/teacher/quizzes/${exam.id}`).set(bearer(teacherToken));
    const row = detail.body.roster.find((entry) => entry.id === learners[0].id);
    assert.equal(row.attempt.source, 'manual');
    assert.equal(row.attempt.checking_status, 'checked');

    // The manual learner cannot also take it online.
    const start = await startExam(code, learners[0]);
    assert.equal(start.status, 409, JSON.stringify(start.body));

    // And an online learner cannot be given a manual score over it.
    await startExam(code, learners[1]);
    const over = await api()
      .put(`/api/teacher/quizzes/${exam.id}/manual-scores/${learners[1].id}`)
      .set(bearer(teacherToken))
      .send({ score: 5 });
    assert.equal(over.status, 409, JSON.stringify(over.body));
  });
});
