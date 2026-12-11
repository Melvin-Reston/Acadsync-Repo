// Paper exam checker (Batch 10) tests: exam creation, the answer key
// with one choice count per question, saving a checked sheet (the
// score is recomputed from the stored key), the Examinations column
// in the Grades page, re-checking a learner, deleting a checked
// sheet, the key lock after a save, and deleting an exam together
// with its Grades column. Run with: npm test
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { api, pool, resetDatabase, signIn, bearer, SUPER, ADMIN, removeTestUploads } = require('./helpers');

let adminToken;
let schoolId;
let otherSchoolId;
let counter = 0;
let teacherToken;
let otherTeacherToken;
let otherSchoolTeacherToken;
let klass;
let learnerA;
let learnerB;

async function signup(overrides = {}) {
  counter += 1;
  const response = await api()
    .post('/api/teacher-auth/register')
    .send({
      first_name: 'Exam',
      last_name: `Teacher${counter}`,
      email: `examteacher${counter}@test.local`,
      mobile: '09171234567',
      school_id: overrides.school_id || schoolId,
      password: 'ExamPass123',
      terms_accepted: true,
      ...overrides,
    });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body;
}

async function makeClass(token, overrides = {}) {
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
      ...overrides,
    });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.class;
}

async function makeLearner(token, overrides = {}) {
  counter += 1;
  const response = await api()
    .post('/api/teacher/learners')
    .set(bearer(token))
    .send({ first_name: 'Learner', last_name: `Exam${counter}`, sex: 'Female', ...overrides, learner_id: `STU-2026-${3000 + counter}` });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.learner;
}

async function enrol(token, classId, learnerId) {
  const response = await api()
    .post(`/api/teacher/classes/${classId}/learners`)
    .set(bearer(token))
    .send({ learner_id: learnerId });
  assert.equal(response.status, 201, JSON.stringify(response.body));
}

async function createExam(token, overrides = {}) {
  return api()
    .post('/api/teacher/exams')
    .set(bearer(token))
    .send({
      class_id: klass.id,
      quarter: 1,
      slot: 'summative_1',
      exam_number: 1,
      title: 'Exam 1',
      instructions: 'Shade one circle per number.',
      question_count: 5,
      points_each: 2,
      ...overrides,
    });
}

async function getSheet(token, classId, quarter = 1) {
  const response = await api().get(`/api/teacher/grades/${classId}?quarter=${quarter}`).set(bearer(token));
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

// One key entry per question: its own choice count, its correct
// answer, and whether it is True/False. The default key mixes them:
// 5 choices, a True/False question, 3 choices, 4 choices, 2 choices.
function keyQuestions(correct = [0, 1, 2, 3, 0], counts = [5, 2, 3, 4, 2], kinds = ['mcq', 'true_false', 'mcq', 'mcq', 'mcq']) {
  return correct.map((entry, index) => ({ choices: counts[index], correct: entry, kind: kinds[index] }));
}

function answersFor(key, overrides = {}) {
  return key.map((correct, index) => ({
    selected: overrides[index] !== undefined ? overrides[index] : correct,
    uncertain: false,
    multiple: false,
  }));
}

before(async () => {
  await resetDatabase();
  adminToken = await signIn(ADMIN);
  await signIn(SUPER);

  const school = await api()
    .post('/api/schools')
    .set(bearer(adminToken))
    .send({ name: 'Exam Test School', category: 'Secondary', school_type: 'Private', city_region: 'Test City', principal_contact: 'Test Principal' });
  assert.equal(school.status, 201, JSON.stringify(school.body));
  schoolId = school.body.school.id;

  const otherSchool = await api()
    .post('/api/schools')
    .set(bearer(adminToken))
    .send({ name: 'Other Exam School', category: 'Secondary', school_type: 'Private', city_region: 'Test City', principal_contact: 'Test Principal' });
  assert.equal(otherSchool.status, 201, JSON.stringify(otherSchool.body));
  otherSchoolId = otherSchool.body.school.id;

  teacherToken = (await signup()).token;
  otherTeacherToken = (await signup()).token;
  otherSchoolTeacherToken = (await signup({ school_id: otherSchoolId })).token;
  klass = await makeClass(teacherToken);
  learnerA = await makeLearner(teacherToken);
  learnerB = await makeLearner(teacherToken);
  await enrol(teacherToken, klass.id, learnerA.id);
  await enrol(teacherToken, klass.id, learnerB.id);
});

after(async () => {
  await pool.end();
  removeTestUploads();
});

describe('creating an exam', () => {

  test('the exam roster and its CSV arrange learners Male first, then Female', async () => {
    const orderClass = await makeClass(teacherToken);
    const learners = [
      await makeLearner(teacherToken, { first_name: 'Ana', last_name: 'Aquino', sex: 'Female' }),
      await makeLearner(teacherToken, { first_name: 'Aaron', last_name: 'Zamora', sex: 'Male' }),
      await makeLearner(teacherToken, { first_name: 'Maria', last_name: 'Santos', sex: 'Female' }),
      await makeLearner(teacherToken, { first_name: 'Ben', last_name: 'Cruz', sex: 'Male' }),
    ];
    for (const learner of learners) await enrol(teacherToken, orderClass.id, learner.id);
    const created = await createExam(teacherToken, { class_id: orderClass.id });
    assert.equal(created.status, 201, JSON.stringify(created.body));

    const detail = await api().get(`/api/teacher/exams/${created.body.exam.id}`).set(bearer(teacherToken));
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    assert.deepEqual(
      detail.body.roster.map((learner) => `${learner.last_name}, ${learner.first_name} (${learner.sex})`),
      ['Cruz, Ben (Male)', 'Zamora, Aaron (Male)', 'Aquino, Ana (Female)', 'Santos, Maria (Female)'],
    );

    const csv = await api().get(`/api/teacher/exams/${created.body.exam.id}?format=csv`).set(bearer(teacherToken));
    assert.equal(csv.status, 200);
    const csvOrder = ['Cruz, Ben', 'Zamora, Aaron', 'Aquino, Ana', 'Santos, Maria']
      .map((name) => csv.text.indexOf(name));
    assert.ok(csvOrder.every((index) => index >= 0), csv.text);
    assert.deepEqual(csvOrder, [...csvOrder].sort((a, b) => a - b), csv.text);
  });
  test('an exam starts with an empty key and is not ready to check', async () => {
    const created = await createExam(teacherToken, { exam_number: 1, title: 'Exam 1' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual(
      created.body.exam.questions,
      Array.from({ length: 5 }, () => ({ choices: 4, correct: null, kind: 'mcq' }))
    );
    assert.equal(created.body.exam.key_complete, false);
    assert.equal(created.body.exam.total_points, 10);
  });

  test('the same exam number twice in one class and period is refused', async () => {
    const again = await createExam(teacherToken, { exam_number: 1, title: 'Again', slot: 'summative_2' });
    assert.equal(again.status, 409, JSON.stringify(again.body));
  });

  test('Term 4 does not exist under DO 015', async () => {
    const term4 = await createExam(teacherToken, { exam_number: 2, quarter: 4 });
    assert.equal(term4.status, 400, JSON.stringify(term4.body));
  });

  test('another teacher cannot see the exam, and a learner outside the school cannot be checked', async () => {
    const created = await createExam(teacherToken, { exam_number: 3, title: 'Exam 3', slot: 'summative_2' });
    const examId = created.body.exam.id;
    const other = await api().get(`/api/teacher/exams/${examId}`).set(bearer(otherTeacherToken));
    assert.equal(other.status, 404, JSON.stringify(other.body));
    const otherSchool = await api().get(`/api/teacher/exams/${examId}`).set(bearer(otherSchoolTeacherToken));
    assert.equal(otherSchool.status, 404, JSON.stringify(otherSchool.body));
  });
});

describe('the answer key', () => {
  let examId;

  before(async () => {
    const created = await createExam(teacherToken, { exam_number: 4, title: 'Exam 4', quarter: 2 });
    examId = created.body.exam.id;
  });

  test('a partial key saves, a wrong-length key and a True/False question with 4 choices are refused, and a complete mixed key is ready', async () => {
    const partial = await api()
      .put(`/api/teacher/exams/${examId}/key`)
      .set(bearer(teacherToken))
      .send({ questions: keyQuestions([0, 1, null, null, null]) });
    assert.equal(partial.status, 200, JSON.stringify(partial.body));
    assert.equal(partial.body.exam.key_complete, false);

    const short = await api()
      .put(`/api/teacher/exams/${examId}/key`)
      .set(bearer(teacherToken))
      .send({ questions: keyQuestions([0, 1]).slice(0, 2) });
    assert.equal(short.status, 400, JSON.stringify(short.body));

    const past = await api()
      .put(`/api/teacher/exams/${examId}/key`)
      .set(bearer(teacherToken))
      .send({ questions: keyQuestions([0, 1, 2, 4, 0], [5, 2, 3, 4, 2]) });
    assert.equal(past.status, 400, JSON.stringify(past.body));

    const trueFalse = await api()
      .put(`/api/teacher/exams/${examId}/key`)
      .set(bearer(teacherToken))
      .send({ questions: keyQuestions([0, 1, 2, 3, 0], [5, 4, 3, 4, 2], ['mcq', 'true_false', 'mcq', 'mcq', 'mcq']) });
    assert.equal(trueFalse.status, 400, JSON.stringify(trueFalse.body));

    const complete = await api()
      .put(`/api/teacher/exams/${examId}/key`)
      .set(bearer(teacherToken))
      .send({ questions: keyQuestions() });
    assert.equal(complete.status, 200, JSON.stringify(complete.body));
    assert.equal(complete.body.exam.key_complete, true);
    assert.deepEqual(complete.body.exam.questions, keyQuestions());
  });

  test('growing the question count pads the key and shrinking it trims the key', async () => {
    const created = await createExam(teacherToken, { exam_number: 7, title: 'Exam 7', quarter: 2, slot: 'summative_2' });
    const freshId = created.body.exam.id;
    await api().put(`/api/teacher/exams/${freshId}/key`).set(bearer(teacherToken)).send({ questions: keyQuestions() });
    const grown = await api().patch(`/api/teacher/exams/${freshId}`).set(bearer(teacherToken)).send({ question_count: 6 });
    assert.equal(grown.status, 200, JSON.stringify(grown.body));
    assert.equal(grown.body.exam.questions.length, 6);
    assert.deepEqual(grown.body.exam.questions[5], { choices: 4, correct: null, kind: 'mcq' });
    assert.equal(grown.body.exam.key_complete, false);
    const shrunk = await api().patch(`/api/teacher/exams/${freshId}`).set(bearer(teacherToken)).send({ question_count: 5 });
    assert.equal(shrunk.status, 200, JSON.stringify(shrunk.body));
    assert.equal(shrunk.body.exam.questions.length, 5);
    assert.equal(shrunk.body.exam.key_complete, true);
  });

  test('no sheet can be saved while the key is incomplete', async () => {
    const created = await createExam(teacherToken, { exam_number: 5, title: 'Exam 5', quarter: 3 });
    const freshId = created.body.exam.id;
    await api()
      .put(`/api/teacher/exams/${freshId}/key`)
      .set(bearer(teacherToken))
      .send({ questions: keyQuestions([0, 1, null, null, null]) });
    const saved = await api()
      .post(`/api/teacher/exams/${freshId}/scans`)
      .set(bearer(teacherToken))
      .send({ learner_id: learnerA.id, answers: answersFor([0, 1, 2, 3, 0]), source: 'photo' });
    assert.equal(saved.status, 400, JSON.stringify(saved.body));
  });
});

describe('checking sheets and the Grades column', () => {
  let examId;

  before(async () => {
    const created = await createExam(teacherToken, { exam_number: 6, title: 'Exam 6', slot: 'term_exam' });
    examId = created.body.exam.id;
    const keyed = await api()
      .put(`/api/teacher/exams/${examId}/key`)
      .set(bearer(teacherToken))
      .send({ questions: keyQuestions() });
    assert.equal(keyed.status, 200, JSON.stringify(keyed.body));
  });

  test('saving a sheet recomputes the score from the key into the existing Term Exam column, share kept', async () => {
    // 3 right of 5, at 2 points each = 6 of 10. One blank answer earns
    // nothing, and one wrong answer on the 2-choice question earns nothing.
    const saved = await api()
      .post(`/api/teacher/exams/${examId}/scans`)
      .set(bearer(teacherToken))
      .send({ learner_id: learnerA.id, answers: answersFor([0, 1, 2, 3, 0], { 3: null, 4: 1 }), source: 'photo' });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.equal(saved.body.score, 6);
    assert.equal(saved.body.total_points, 10);
    assert.equal(saved.body.correct_count, 3);

    const sheet = await getSheet(teacherToken, klass.id, 1);
    const examColumn = sheet.columns.find((column) => column.name === 'Term Exam');
    assert.ok(examColumn, JSON.stringify(sheet.columns.map((c) => c.name)));
    assert.equal(examColumn.component, 'EX');
    assert.equal(examColumn.sub_weight, 40);
    assert.equal(sheet.columns.filter((column) => column.component === 'EX').length, 3);
    assert.equal(sheet.columns.some((column) => column.name === 'Exam 6'), false);
    assert.equal(examColumn.highest_possible, 10);
    assert.equal(examColumn.exam_id, examId);
    const row = sheet.learners.find((learner) => learner.id === learnerA.id);
    assert.equal(row.scores[examColumn.id], 6);
  });

  test('an answer past its own question\'s choice count and a wrong number of answers are refused', async () => {
    // Question 2 has only 2 choices, so choice 2 there is past its count.
    const past = await api()
      .post(`/api/teacher/exams/${examId}/scans`)
      .set(bearer(teacherToken))
      .send({ learner_id: learnerB.id, answers: answersFor([0, 1, 2, 3, 0], { 1: 2 }), source: 'photo' });
    assert.equal(past.status, 400, JSON.stringify(past.body));
    const short = await api()
      .post(`/api/teacher/exams/${examId}/scans`)
      .set(bearer(teacherToken))
      .send({ learner_id: learnerB.id, answers: answersFor([0, 1]), source: 'photo' });
    assert.equal(short.status, 400, JSON.stringify(short.body));
  });

  test('checking the same learner again replaces the score, and the key and setup are now locked', async () => {
    const again = await api()
      .post(`/api/teacher/exams/${examId}/scans`)
      .set(bearer(teacherToken))
      .send({ learner_id: learnerA.id, answers: answersFor([0, 1, 2, 3, 0]), source: 'manual' });
    assert.equal(again.status, 201, JSON.stringify(again.body));
    assert.equal(again.body.score, 10);

    const detail = await api().get(`/api/teacher/exams/${examId}`).set(bearer(teacherToken));
    assert.equal(detail.body.scans.length, 1, JSON.stringify(detail.body.scans));
    assert.equal(detail.body.question_stats[0].correct, 1);

    const keyed = await api()
      .put(`/api/teacher/exams/${examId}/key`)
      .set(bearer(teacherToken))
      .send({ questions: keyQuestions([1, 1, 2, 3, 0]) });
    assert.equal(keyed.status, 400, JSON.stringify(keyed.body));
    const resized = await api().patch(`/api/teacher/exams/${examId}`).set(bearer(teacherToken)).send({ question_count: 6 });
    assert.equal(resized.status, 400, JSON.stringify(resized.body));
  });

  test('an exam column cannot be changed or deleted from the Grades page', async () => {
    const sheet = await getSheet(teacherToken, klass.id, 1);
    const examColumn = sheet.columns.find((column) => column.name === 'Term Exam');
    const updated = await api()
      .patch(`/api/teacher/grades/${klass.id}/columns/${examColumn.id}`)
      .set(bearer(teacherToken))
      .send({ highest_possible: 20 });
    assert.equal(updated.status, 400, JSON.stringify(updated.body));
    const deleted = await api().delete(`/api/teacher/grades/${klass.id}/columns/${examColumn.id}`).set(bearer(teacherToken));
    assert.equal(deleted.status, 400, JSON.stringify(deleted.body));
  });

  test('deleting a checked sheet removes its score, and the CSV lists the rest', async () => {
    const savedB = await api()
      .post(`/api/teacher/exams/${examId}/scans`)
      .set(bearer(teacherToken))
      .send({ learner_id: learnerB.id, answers: answersFor([0, 1, 2, 3, 0], { 4: 1 }), source: 'photo' });
    assert.equal(savedB.status, 201, JSON.stringify(savedB.body));

    const detail = await api().get(`/api/teacher/exams/${examId}`).set(bearer(teacherToken));
    const scanB = detail.body.scans.find((scan) => scan.learner_id === learnerB.id);
    const removed = await api().delete(`/api/teacher/exams/${examId}/scans/${scanB.id}`).set(bearer(teacherToken));
    assert.equal(removed.status, 200, JSON.stringify(removed.body));

    const sheet = await getSheet(teacherToken, klass.id, 1);
    const examColumn = sheet.columns.find((column) => column.name === 'Term Exam');
    const rowB = sheet.learners.find((learner) => learner.id === learnerB.id);
    assert.equal(rowB.scores[examColumn.id], null);

    const csv = await api().get(`/api/teacher/exams/${examId}?format=csv`).set(bearer(teacherToken));
    assert.equal(csv.status, 200, JSON.stringify(csv.body));
    assert.match(csv.text, /Exam/);
    assert.match(csv.text, /10/);
  });

  test('deleting a slot exam frees the slot and keeps the standard column, scores removed', async () => {
    const before = await getSheet(teacherToken, klass.id, 1);
    const beforeColumn = before.columns.find((c) => c.name === 'Term Exam');
    assert.ok(beforeColumn);
    assert.equal(beforeColumn.highest_possible, 10);
    const removed = await api().delete(`/api/teacher/exams/${examId}`).set(bearer(teacherToken));
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    const after = await getSheet(teacherToken, klass.id, 1);
    const afterColumn = after.columns.find((c) => c.name === 'Term Exam');
    assert.ok(afterColumn, 'the standard Term Exam column stays');
    assert.equal(afterColumn.id, beforeColumn.id);
    assert.equal(afterColumn.highest_possible, 50);
    assert.equal(afterColumn.exam_id, null);
    const rowA = after.learners.find((learner) => learner.id === learnerA.id);
    assert.equal(rowA.scores[afterColumn.id], null);
    const slots = await api()
      .get(`/api/teacher/exams/slots?class_id=${klass.id}&quarter=1`)
      .set(bearer(teacherToken));
    assert.equal(slots.body.slots.find((slot) => slot.slot === 'term_exam').available, true);
  });
});

describe('Examinations slots (Batch 13 fix 34)', () => {
  async function freshClassWithLearner(overrides = {}) {
    const fresh = await makeClass(teacherToken, overrides);
    await enrol(teacherToken, fresh.id, learnerA.id);
    return fresh;
  }

  async function getSlots(classId, quarter = 1, extra = '') {
    const response = await api()
      .get(`/api/teacher/exams/slots?class_id=${classId}&quarter=${quarter}${extra}`)
      .set(bearer(teacherToken));
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.slots;
  }

  test('a slot is required, an occupied slot and a slot with manual scores are refused, and all three taken blocks creation', async () => {
    const fresh = await freshClassWithLearner();
    const sheet = await getSheet(teacherToken, fresh.id, 1);
    const st2 = sheet.columns.find((column) => column.name === 'Summative Test 2');
    const manual = await api()
      .post(`/api/teacher/grades/${fresh.id}/scores`)
      .set(bearer(teacherToken))
      .send({ quarter: 1, scores: [{ column_id: st2.id, learner_id: learnerA.id, score: 40 }] });
    assert.equal(manual.status, 200, JSON.stringify(manual.body));

    let slots = await getSlots(fresh.id);
    assert.deepEqual(
      slots.map((slot) => [slot.slot, slot.available, slot.reason]),
      [
        ['summative_1', true, null],
        ['summative_2', false, 'Already has scores in Grades'],
        ['term_exam', true, null],
      ]
    );

    const noSlot = await api()
      .post('/api/teacher/exams')
      .set(bearer(teacherToken))
      .send({ class_id: fresh.id, quarter: 1, exam_number: 1, title: 'No slot', question_count: 5, points_each: 2 });
    assert.equal(noSlot.status, 400, JSON.stringify(noSlot.body));

    const manualSlot = await createExam(teacherToken, { class_id: fresh.id, slot: 'summative_2' });
    assert.equal(manualSlot.status, 409, JSON.stringify(manualSlot.body));
    assert.match(manualSlot.body.message, /already has scores in Grades/);

    const st1 = await createExam(teacherToken, { class_id: fresh.id, slot: 'summative_1' });
    assert.equal(st1.status, 201, JSON.stringify(st1.body));
    assert.equal(st1.body.exam.slot, 'summative_1');
    assert.equal(st1.body.exam.slot_label, 'Summative Test 1');
    const st1Column = sheet.columns.find((column) => column.name === 'Summative Test 1');
    assert.equal(st1.body.exam.grade_column_id, st1Column.id);

    const occupied = await createExam(teacherToken, { class_id: fresh.id, slot: 'summative_1', exam_number: 2 });
    assert.equal(occupied.status, 409, JSON.stringify(occupied.body));
    assert.match(occupied.body.message, /already has an exam/);

    const term = await createExam(teacherToken, { class_id: fresh.id, slot: 'term_exam', exam_number: 3 });
    assert.equal(term.status, 201, JSON.stringify(term.body));

    slots = await getSlots(fresh.id);
    assert.equal(slots.every((slot) => !slot.available), true, JSON.stringify(slots));
    const fourth = await createExam(teacherToken, { class_id: fresh.id, slot: 'term_exam', exam_number: 4 });
    assert.equal(fourth.status, 409, JSON.stringify(fourth.body));
  });

  test('a checked sheet writes into the existing Summative Test 1 column keeping its 30 share, and the slot then locks', async () => {
    const fresh = await freshClassWithLearner();
    const created = await createExam(teacherToken, { class_id: fresh.id, slot: 'summative_1' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const examId = created.body.exam.id;
    await api().put(`/api/teacher/exams/${examId}/key`).set(bearer(teacherToken)).send({ questions: keyQuestions() });
    const saved = await api()
      .post(`/api/teacher/exams/${examId}/scans`)
      .set(bearer(teacherToken))
      .send({ learner_id: learnerA.id, answers: answersFor([0, 1, 2, 3, 0]), source: 'manual' });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));

    const sheet = await getSheet(teacherToken, fresh.id, 1);
    const exColumns = sheet.columns.filter((column) => column.component === 'EX');
    assert.deepEqual(exColumns.map((column) => column.name), ['Summative Test 1', 'Summative Test 2', 'Term Exam']);
    const st1 = exColumns[0];
    assert.equal(st1.sub_weight, 30);
    assert.equal(st1.highest_possible, 10);
    assert.equal(st1.exam_id, examId);
    const row = sheet.learners.find((learner) => learner.id === learnerA.id);
    assert.equal(row.scores[st1.id], 10);

    const moved = await api()
      .patch(`/api/teacher/exams/${examId}`)
      .set(bearer(teacherToken))
      .send({ slot: 'summative_2' });
    assert.equal(moved.status, 400, JSON.stringify(moved.body));
  });

  test('changing the slot before any sheet frees the old slot, and deleting frees the new one for another exam', async () => {
    const fresh = await freshClassWithLearner();
    const created = await createExam(teacherToken, { class_id: fresh.id, slot: 'summative_1' });
    const examId = created.body.exam.id;

    const moved = await api()
      .patch(`/api/teacher/exams/${examId}`)
      .set(bearer(teacherToken))
      .send({ slot: 'summative_2' });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(moved.body.exam.slot_label, 'Summative Test 2');

    const slots = await getSlots(fresh.id);
    assert.equal(slots.find((slot) => slot.slot === 'summative_1').available, true);
    assert.equal(slots.find((slot) => slot.slot === 'summative_2').available, false);

    let sheet = await getSheet(teacherToken, fresh.id, 1);
    const st1 = sheet.columns.find((column) => column.name === 'Summative Test 1');
    const st2 = sheet.columns.find((column) => column.name === 'Summative Test 2');
    assert.equal(st1.highest_possible, 50);
    assert.equal(st1.exam_id, null);
    assert.equal(st2.highest_possible, 10);
    assert.equal(st2.exam_id, examId);
    assert.equal(st2.sub_weight, 30);

    const removed = await api().delete(`/api/teacher/exams/${examId}`).set(bearer(teacherToken));
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    sheet = await getSheet(teacherToken, fresh.id, 1);
    const freed = sheet.columns.find((column) => column.name === 'Summative Test 2');
    assert.ok(freed, 'the standard column stays after deletion');
    assert.equal(freed.highest_possible, 50);
    const again = await createExam(teacherToken, { class_id: fresh.id, slot: 'summative_2', exam_number: 2 });
    assert.equal(again.status, 201, JSON.stringify(again.body));
  });

  test('a deleted standard slot column is recreated with its label, share and position', async () => {
    const fresh = await freshClassWithLearner();
    const sheet = await getSheet(teacherToken, fresh.id, 1);
    const st1 = sheet.columns.find((column) => column.name === 'Summative Test 1');
    const deleted = await api()
      .delete(`/api/teacher/grades/${fresh.id}/columns/${st1.id}`)
      .set(bearer(teacherToken));
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));

    const created = await createExam(teacherToken, { class_id: fresh.id, slot: 'summative_1' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const after = await getSheet(teacherToken, fresh.id, 1);
    const exColumns = after.columns.filter((column) => column.component === 'EX');
    assert.deepEqual(exColumns.map((column) => column.name), ['Summative Test 1', 'Summative Test 2', 'Term Exam']);
    assert.equal(exColumns[0].position, 1);
    assert.equal(exColumns[0].sub_weight, 30);
    assert.equal(exColumns[0].highest_possible, 10);
    assert.equal(exColumns.reduce((sum, column) => sum + column.sub_weight, 0), 100);
  });

  test('two creates for the same slot at once: one wins, the other is refused', async () => {
    const fresh = await freshClassWithLearner();
    await getSheet(teacherToken, fresh.id, 1);
    const results = await Promise.all([
      createExam(teacherToken, { class_id: fresh.id, slot: 'summative_1', exam_number: 1 }),
      createExam(teacherToken, { class_id: fresh.id, slot: 'summative_1', exam_number: 2 }),
    ]);
    assert.deepEqual(results.map((result) => result.status).sort(), [201, 409]);
  });

  test('under DO 8 the only slot is Quarterly Assessment, and only one exam can take it', async () => {
    const fresh = await freshClassWithLearner({ academic_year: '2025-2026' });
    const slots = await getSlots(fresh.id);
    assert.deepEqual(slots.map((slot) => slot.slot), ['quarterly_assessment']);

    const wrong = await createExam(teacherToken, { class_id: fresh.id, slot: 'summative_1' });
    assert.equal(wrong.status, 400, JSON.stringify(wrong.body));

    const created = await createExam(teacherToken, { class_id: fresh.id, slot: 'quarterly_assessment' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.exam.slot_label, 'Quarterly Assessment');
    const examId = created.body.exam.id;
    await api().put(`/api/teacher/exams/${examId}/key`).set(bearer(teacherToken)).send({ questions: keyQuestions() });
    const saved = await api()
      .post(`/api/teacher/exams/${examId}/scans`)
      .set(bearer(teacherToken))
      .send({ learner_id: learnerA.id, answers: answersFor([0, 1, 2, 3, 0]), source: 'manual' });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));

    const sheet = await getSheet(teacherToken, fresh.id, 1);
    const qa = sheet.columns.find((column) => column.component === 'EX');
    assert.equal(qa.exam_id, examId);
    assert.equal(qa.highest_possible, 10);
    const row = sheet.learners.find((learner) => learner.id === learnerA.id);
    assert.equal(row.scores[qa.id], 10);

    const second = await createExam(teacherToken, {
      class_id: fresh.id,
      slot: 'quarterly_assessment',
      exam_number: 2,
    });
    assert.equal(second.status, 409, JSON.stringify(second.body));
  });

  test('a legacy exam with no slot keeps its own Exam N column and deletes with it', async () => {
    const fresh = await freshClassWithLearner();
    const inserted = await pool.query(
      `INSERT INTO exams (teacher_id, class_id, quarter, exam_number, title, instructions, question_count, points_each)
       SELECT teacher_id, id, 1, 9, 'Legacy Exam', '', 5, 2 FROM classes WHERE id = $1 RETURNING id`,
      [fresh.id]
    );
    const examId = inserted.rows[0].id;
    const detail = await api().get(`/api/teacher/exams/${examId}`).set(bearer(teacherToken));
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    assert.equal(detail.body.exam.slot, null);
    assert.equal(detail.body.exam.slot_label, null);

    await api().put(`/api/teacher/exams/${examId}/key`).set(bearer(teacherToken)).send({ questions: keyQuestions() });
    const saved = await api()
      .post(`/api/teacher/exams/${examId}/scans`)
      .set(bearer(teacherToken))
      .send({ learner_id: learnerA.id, answers: answersFor([0, 1, 2, 3, 0]), source: 'manual' });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));

    let sheet = await getSheet(teacherToken, fresh.id, 1);
    const legacyColumn = sheet.columns.find((column) => column.name === 'Exam 9');
    assert.ok(legacyColumn, JSON.stringify(sheet.columns.map((column) => column.name)));
    assert.equal(legacyColumn.exam_id, examId);
    const row = sheet.learners.find((learner) => learner.id === learnerA.id);
    assert.equal(row.scores[legacyColumn.id], 10);

    const removed = await api().delete(`/api/teacher/exams/${examId}`).set(bearer(teacherToken));
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    sheet = await getSheet(teacherToken, fresh.id, 1);
    assert.equal(sheet.columns.some((column) => column.name === 'Exam 9'), false);
  });
});

describe('manual portion for the paper exam (Batch 13 fix 35)', () => {
  test('manual parts count in the total, a pending sheet writes no Grades score, completing it does', async () => {
    const manualClass = await makeClass(teacherToken);
    const learner = await makeLearner(teacherToken);
    const learner2 = await makeLearner(teacherToken);
    await enrol(teacherToken, manualClass.id, learner.id);
    await enrol(teacherToken, manualClass.id, learner2.id);

    const created = await createExam(teacherToken, {
      class_id: manualClass.id,
      exam_number: 1,
      slot: 'summative_1',
      manual_parts: [
        { label: 'Identification', max_points: 10 },
        { label: 'Essay', max_points: 10 },
      ],
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const exam = created.body.exam;
    assert.equal(exam.mc_total_points, 10, '5 questions x 2 points');
    assert.equal(exam.manual_total_points, 20);
    assert.equal(exam.total_points, 30);

    // Parts can still change before any sheet is saved, and the column
    // highest-possible follows the full total.
    const edited = await api()
      .patch(`/api/teacher/exams/${exam.id}`)
      .set(bearer(teacherToken))
      .send({ manual_parts: [{ label: 'Identification', max_points: 5 }, { label: 'Essay', max_points: 10 }] });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(edited.body.exam.total_points, 25);
    const restored = await api()
      .patch(`/api/teacher/exams/${exam.id}`)
      .set(bearer(teacherToken))
      .send({ manual_parts: [{ label: 'Identification', max_points: 10 }, { label: 'Essay', max_points: 10 }] });
    assert.equal(restored.body.exam.total_points, 30);

    const keyed = await api()
      .put(`/api/teacher/exams/${exam.id}/key`)
      .set(bearer(teacherToken))
      .send({ questions: keyQuestions() });
    assert.equal(keyed.status, 200, JSON.stringify(keyed.body));

    // All circles right (10) but no manual scores yet: pending, and no
    // score in the Summative Test 1 column, whose highest possible is
    // the full 30.
    const saved = await api()
      .post(`/api/teacher/exams/${exam.id}/scans`)
      .set(bearer(teacherToken))
      .send({ learner_id: learner.id, answers: answersFor([0, 1, 2, 3, 0]), source: 'photo' });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.equal(saved.body.mc_score, 10);
    assert.equal(saved.body.checking_status, 'pending');
    assert.equal(saved.body.total_points, 30);

    let sheet = await getSheet(teacherToken, manualClass.id, 1);
    let column = sheet.columns.find((entry) => entry.name === 'Summative Test 1');
    assert.equal(column.highest_possible, 30);
    let row = sheet.learners.find((entry) => entry.id === learner.id);
    assert.equal(row.scores[column.id] ?? null, null, 'pending sheet reached Grades');

    // Manual parts lock once a sheet is saved, like the key.
    const locked = await api()
      .patch(`/api/teacher/exams/${exam.id}`)
      .set(bearer(teacherToken))
      .send({ manual_parts: [{ label: 'Essay', max_points: 20 }] });
    assert.equal(locked.status, 400, JSON.stringify(locked.body));

    const detail = await api().get(`/api/teacher/exams/${exam.id}`).set(bearer(teacherToken));
    assert.equal(detail.body.exam.pending_count, 1);
    const scan = detail.body.scans.find((entry) => entry.learner_id === learner.id);
    assert.equal(scan.checking_status, 'pending');

    const otherTeacher = await api()
      .put(`/api/teacher/exams/${exam.id}/scans/${scan.id}/manual-scores`)
      .set(bearer(otherTeacherToken))
      .send({ manual_scores: [8, 9] });
    assert.equal(otherTeacher.status, 404, 'another teacher must not enter manual scores');

    const overMax = await api()
      .put(`/api/teacher/exams/${exam.id}/scans/${scan.id}/manual-scores`)
      .set(bearer(teacherToken))
      .send({ manual_scores: [11, 9] });
    assert.equal(overMax.status, 400, JSON.stringify(overMax.body));

    const completed = await api()
      .put(`/api/teacher/exams/${exam.id}/scans/${scan.id}/manual-scores`)
      .set(bearer(teacherToken))
      .send({ manual_scores: [8, 9] });
    assert.equal(completed.status, 200, JSON.stringify(completed.body));
    assert.equal(completed.body.score, 27, 'circles 10 + identification 8 + essay 9');
    assert.equal(completed.body.checking_status, 'complete');

    sheet = await getSheet(teacherToken, manualClass.id, 1);
    column = sheet.columns.find((entry) => entry.name === 'Summative Test 1');
    row = sheet.learners.find((entry) => entry.id === learner.id);
    assert.equal(row.scores[column.id], 27);

    // Editing manual scores afterwards updates Grades.
    const reEdited = await api()
      .put(`/api/teacher/exams/${exam.id}/scans/${scan.id}/manual-scores`)
      .set(bearer(teacherToken))
      .send({ manual_scores: [10, 10] });
    assert.equal(reEdited.body.score, 30);
    sheet = await getSheet(teacherToken, manualClass.id, 1);
    row = sheet.learners.find((entry) => entry.id === learner.id);
    assert.equal(row.scores[column.id], 30);

    // Manual scores can also ride along in the sheet review flow.
    const withManual = await api()
      .post(`/api/teacher/exams/${exam.id}/scans`)
      .set(bearer(teacherToken))
      .send({
        learner_id: learner2.id,
        answers: answersFor([0, 1, 2, 3, 0], { 0: null }),
        source: 'manual',
        manual_scores: [5, null],
      });
    assert.equal(withManual.status, 201, JSON.stringify(withManual.body));
    assert.equal(withManual.body.mc_score, 8);
    assert.equal(withManual.body.checking_status, 'pending', 'one blank part keeps it pending');

    const csv = await api().get(`/api/teacher/exams/${exam.id}?format=csv`).set(bearer(teacherToken));
    assert.ok(csv.text.includes('Identification (/10)'), csv.text);
    assert.ok(csv.text.includes('Pending manual scores'), csv.text);
    assert.ok(csv.text.includes('Complete'), csv.text);

    // Item analysis still works and averages the shaded circles only.
    const analysis = await api().get(`/api/teacher/exams/${exam.id}/item-analysis`).set(bearer(teacherToken));
    assert.equal(analysis.status, 200, JSON.stringify(analysis.body));
    assert.equal(analysis.body.total_points, 10, 'analysis total is the shaded-circle total');
  });

  test('an exam with no manual parts behaves exactly as before', async () => {
    const plainClass = await makeClass(teacherToken);
    const learner = await makeLearner(teacherToken);
    await enrol(teacherToken, plainClass.id, learner.id);
    const created = await createExam(teacherToken, { class_id: plainClass.id, exam_number: 1, slot: 'summative_2' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual(created.body.exam.manual_parts, []);
    assert.equal(created.body.exam.total_points, 10);
    const examId = created.body.exam.id;
    await api().put(`/api/teacher/exams/${examId}/key`).set(bearer(teacherToken)).send({ questions: keyQuestions() });
    const saved = await api()
      .post(`/api/teacher/exams/${examId}/scans`)
      .set(bearer(teacherToken))
      .send({ learner_id: learner.id, answers: answersFor([0, 1, 2, 3, 0]), source: 'photo' });
    assert.equal(saved.body.score, 10);
    assert.equal(saved.body.checking_status, 'complete');
    const sheet = await getSheet(teacherToken, plainClass.id, 1);
    const column = sheet.columns.find((entry) => entry.name === 'Summative Test 2');
    assert.equal(column.highest_possible, 10);
    assert.equal(sheet.learners.find((entry) => entry.id === learner.id).scores[column.id], 10);
  });
});
