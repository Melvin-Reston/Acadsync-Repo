// Teacher Batch 8 tests: the DepEd print forms — migration 010 and the
// teacher-entered school details on the profile, the saved-scores final
// grades data (period_grades) behind the Final Grades tab, and the SF2
// daily attendance report. Batch 8 fix 2 adds: migration 011 (school head
// name), Male-then-Female ordering, the Combined TOTAL Per Day row, and the
// footer summary computations.
// Batch 8 fix 5 replaces the fix-3 blank-means-present rule: SF2 marks come
// only from the saved daily roll, days after today (Asia/Manila) show no
// value and count in neither total, and past days with no saved row mark X.
// Batch 8 fix 10 adds the school calendar (migration 013): the first and
// last day of classes on the teacher's record, and the teacher's own
// holiday list. Weekdays outside the calendar are not school days in SF2:
// no column, no mark, and they count in nothing.
// Batch 8 fix 11: a TOTAL Per Day day cell after today is null — blank on
// the form, never 0 — and the footer summary counts only school days up
// to today, so mid-month totals are never dragged down by future dates.
// Run with: npm test
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { api, pool, resetDatabase, signIn, bearer, SUPER, ADMIN } = require('./helpers');

let superToken;
let adminToken;
let schoolId;
let otherSchoolId;
let counter = 0;

const TEACHER_PASSWORD = ['Teacher', 'Pass', '123'].join('');

before(async () => {
  await resetDatabase();
  superToken = await signIn(SUPER);
  adminToken = await signIn(ADMIN);

  const school = await api()
    .post('/api/schools')
    .set(bearer(adminToken))
    .send({ name: 'DepEd Forms Test School', category: 'Secondary', school_type: 'Private', city_region: 'Test City', principal_contact: 'Test Principal' });
  assert.equal(school.status, 201, JSON.stringify(school.body));
  schoolId = school.body.school.id;

  const other = await api()
    .post('/api/schools')
    .set(bearer(adminToken))
    .send({ name: 'Other DepEd Forms School', category: 'Secondary', school_type: 'Private', city_region: 'Other City', principal_contact: 'Other Principal' });
  otherSchoolId = other.body.school.id;
});

after(async () => {
  await pool.end();
});

// ---------- Small helpers ----------

async function signup(overrides = {}) {
  counter += 1;
  const response = await api()
    .post('/api/teacher-auth/register')
    .send({
      first_name: 'DepEd',
      last_name: `Teacher${counter}`,
      email: `depedteacher${counter}@test.local`,
      mobile: '09171234567',
      school_id: overrides.school_id || schoolId,
      password: TEACHER_PASSWORD,
      terms_accepted: true,
      ...overrides,
    });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body;
}

async function makeSubject(token, overrides = {}) {
  counter += 1;
  const response = await api()
    .post('/api/teacher/subjects')
    .set(bearer(token))
    .send({ name: `Subject${counter}`, grade_level: 10, ...overrides });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.subject;
}

async function makeClass(token, overrides = {}) {
  const subject = overrides.subject || (await makeSubject(token));
  const response = await api()
    .post('/api/teacher/classes')
    .set(bearer(token))
    .send({
      subject_id: subject.id,
      grade_level: subject.grade_level,
      section_name: `Section${counter}`,
      room: 'Room 1',
      academic_year: '2026-2027',
      ...overrides,
      subject_id: overrides.subject_id ?? subject.id,
    });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.class;
}

async function makeLearner(token, overrides = {}) {
  counter += 1;
  const response = await api()
    .post('/api/teacher/learners')
    .set(bearer(token))
    .send({ first_name: 'Learner', last_name: `Test${counter}`, sex: 'Female', ...overrides, learner_id: `STU-2026-${1000 + counter}` });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.learner;
}

async function enrol(token, classId, learnerId, extra = {}) {
  const response = await api()
    .post(`/api/teacher/classes/${classId}/learners`)
    .set(bearer(token))
    // The school year in these tests starts in June 2026, so enrolments
    // carry a first day in the class before the months the forms cover;
    // a transferee test passes its own mid-month first day instead.
    .send({ learner_id: learnerId, enrolled_on: '2026-06-01', ...extra });
  assert.equal(response.status, 201, JSON.stringify(response.body));
}

async function getSheet(token, classId, quarter = 1) {
  const response = await api().get(`/api/teacher/grades/${classId}?quarter=${quarter}`).set(bearer(token));
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

function scoresFor(sheet, learner, values) {
  const byKey = new Map(sheet.columns.map((column) => [`${column.component}:${column.position}`, column]));
  const out = [];
  for (const [component, list] of Object.entries(values)) {
    list.forEach((score, index) => {
      out.push({ column_id: byKey.get(`${component.toUpperCase()}:${index + 1}`).id, learner_id: learner.id, score });
    });
  }
  return out;
}

async function saveScores(token, classId, quarter, scores) {
  const response = await api()
    .post(`/api/teacher/grades/${classId}/scores`)
    .set(bearer(token))
    .send({ quarter, scores });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

async function submitQuarter(token, classId, quarter) {
  const response = await api()
    .post(`/api/teacher/grades/${classId}/submit`)
    .set(bearer(token))
    .send({ quarter, confirm_blanks: true });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

async function saveRoll(token, classId, date, marks) {
  const response = await api()
    .post('/api/teacher/attendance')
    .set(bearer(token))
    .send({ class_id: classId, date, marks });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

async function getSf2(token, classId, month) {
  return api().get(`/api/teacher/attendance/sf2?class_id=${classId}&month=${month}`).set(bearer(token));
}

// The worked example under the default profile for 2026-2027 (DO 015
// adjusted, core weights 20/50/30): initial 88.01, term grade 90.
const WORKED = { ww: [20, 22, 25, 18], pt: [45, 48, 50, 40], ex: [42, 45, 40] };
const LOW = { ww: [10, 10, 10, 10], pt: [20, 20, 20, 20], ex: [20, 20, 20] }; // initial 40 -> term grade 68
const PERFECT = { ww: [25, 25, 25, 25], pt: [50, 50, 50, 50], ex: [50, 50, 50] }; // initial 100 -> 100

// ---------- Migration 010: school details on the teacher profile ----------

describe('School details for DepEd forms', () => {
  test('the profile returns the three school detail fields, null when unset', async () => {
    const { token } = await signup();
    const me = await api().get('/api/teacher/me').set(bearer(token));
    assert.equal(me.status, 200, JSON.stringify(me.body));
    assert.equal(me.body.teacher.region, null);
    assert.equal(me.body.teacher.division, null);
    assert.equal(me.body.teacher.deped_school_id, null);
  });

  test('the teacher can save school details through the profile update, and they come back on the next read', async () => {
    const { token } = await signup();
    const updated = await api()
      .patch('/api/teacher/me')
      .set(bearer(token))
      .send({ region: 'Region VIII', division: 'Leyte', deped_school_id: '502717' });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.teacher.region, 'Region VIII');
    assert.equal(updated.body.teacher.division, 'Leyte');
    assert.equal(updated.body.teacher.deped_school_id, '502717');

    const me = await api().get('/api/teacher/me').set(bearer(token));
    assert.equal(me.body.teacher.region, 'Region VIII');
    assert.equal(me.body.teacher.division, 'Leyte');
    assert.equal(me.body.teacher.deped_school_id, '502717');
  });

  test('updating one detail leaves the others alone, and an empty string clears a detail back to null', async () => {
    const { token } = await signup();
    await api().patch('/api/teacher/me').set(bearer(token)).send({ region: 'Region VIII', division: 'Leyte', deped_school_id: '502717' });

    const one = await api().patch('/api/teacher/me').set(bearer(token)).send({ division: 'Tacloban City' });
    assert.equal(one.status, 200, JSON.stringify(one.body));
    assert.equal(one.body.teacher.region, 'Region VIII');
    assert.equal(one.body.teacher.division, 'Tacloban City');
    assert.equal(one.body.teacher.deped_school_id, '502717');

    const cleared = await api().patch('/api/teacher/me').set(bearer(token)).send({ region: '' });
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    assert.equal(cleared.body.teacher.region, null);
    assert.equal(cleared.body.teacher.division, 'Tacloban City');
  });

  test('the locked-fields rule still holds: school and assignment cannot change through the profile update', async () => {
    const { token } = await signup();
    const refused = await api().patch('/api/teacher/me').set(bearer(token)).send({ school_id: otherSchoolId });
    assert.equal(refused.status, 400, JSON.stringify(refused.body));

    const me = await api().get('/api/teacher/me').set(bearer(token));
    assert.equal(me.body.teacher.school_id, schoolId);
  });

  test('overlong school details are refused', async () => {
    const { token } = await signup();
    const longRegion = await api().patch('/api/teacher/me').set(bearer(token)).send({ region: 'R'.repeat(61) });
    assert.equal(longRegion.status, 400, JSON.stringify(longRegion.body));
    const longId = await api().patch('/api/teacher/me').set(bearer(token)).send({ deped_school_id: '1'.repeat(21) });
    assert.equal(longId.status, 400, JSON.stringify(longId.body));
  });
});

// ---------- Migration 011: school head name for the SF2 footer ----------

describe('School head name for the SF2 footer', () => {
  test('the profile returns the school head name, null when unset', async () => {
    const { token } = await signup();
    const me = await api().get('/api/teacher/me').set(bearer(token));
    assert.equal(me.status, 200, JSON.stringify(me.body));
    assert.equal(me.body.teacher.school_head_name, null);
  });

  test('the teacher can save the school head name, clear it, and it prints on the SF2 report with the adviser name', async () => {
    const { token } = await signup();
    const updated = await api()
      .patch('/api/teacher/me')
      .set(bearer(token))
      .send({ school_head_name: 'Jonathan D. Bacallo' });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.teacher.school_head_name, 'Jonathan D. Bacallo');

    const me = await api().get('/api/teacher/me').set(bearer(token));
    assert.equal(me.body.teacher.school_head_name, 'Jonathan D. Bacallo');

    const klass = await makeClass(token, { section_name: 'Luke' });
    const alex = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', sex: 'Male' });
    await enrol(token, klass.id, alex.id);
    const report = await getSf2(token, klass.id, '2026-07');
    assert.equal(report.status, 200, JSON.stringify(report.body));
    assert.equal(report.body.school.school_head_name, 'Jonathan D. Bacallo');
    assert.equal(report.body.adviser_name, `${me.body.teacher.first_name} ${me.body.teacher.last_name}`);

    const cleared = await api().patch('/api/teacher/me').set(bearer(token)).send({ school_head_name: '' });
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    assert.equal(cleared.body.teacher.school_head_name, null);
  });

  test('an overlong school head name is refused', async () => {
    const { token } = await signup();
    const refused = await api()
      .patch('/api/teacher/me')
      .set(bearer(token))
      .send({ school_head_name: 'N'.repeat(101) });
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
  });
});

// ---------- Final grades data (saved scores) ----------

describe('Final grades data', () => {
  test('period_grades follow the saved-scores rule under the active profile, and no final appears until every period is complete', async () => {
    const { token } = await signup();
    const klass = await makeClass(token, { section_name: 'Luke' });
    const alex = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', sex: 'Male' });
    const isabella = await makeLearner(token, { first_name: 'Isabella', last_name: 'Flores', sex: 'Female' });
    await enrol(token, klass.id, alex.id);
    await enrol(token, klass.id, isabella.id);

    const sheet = await getSheet(token, klass.id, 1);
    assert.equal(sheet.grading.code, 'do015_adjusted');
    assert.deepEqual(sheet.grading.periods, [1, 2, 3]);

    // Only Term 1 filed, for Alex only.
    await saveScores(token, klass.id, 1, scoresFor(sheet, alex, WORKED));
    await submitQuarter(token, klass.id, 1);

    const afterOne = await getSheet(token, klass.id, 1);
    assert.equal(afterOne.finals.filed_periods, 1);
    assert.equal(afterOne.finals.total_periods, 3);
    assert.deepEqual(afterOne.finals.period_grades[alex.id], { 1: 90, 2: null, 3: null });
    assert.deepEqual(afterOne.finals.period_grades[isabella.id], { 1: null, 2: null, 3: null });
    assert.equal(afterOne.finals.grades[alex.id], null);
    assert.equal(afterOne.finals.grades[isabella.id], null);

    // File Terms 2 and 3 for Alex: the final appears as the mean.
    const sheet2 = await getSheet(token, klass.id, 2);
    await saveScores(token, klass.id, 2, scoresFor(sheet2, alex, WORKED));
    await submitQuarter(token, klass.id, 2);
    const sheet3 = await getSheet(token, klass.id, 3);
    await saveScores(token, klass.id, 3, scoresFor(sheet3, alex, WORKED));
    await submitQuarter(token, klass.id, 3);

    const filed = await getSheet(token, klass.id, 1);
    assert.equal(filed.finals.filed_periods, 3);
    assert.deepEqual(filed.finals.period_grades[alex.id], { 1: 90, 2: 90, 3: 90 });
    assert.equal(filed.finals.grades[alex.id], 90);
    assert.equal(filed.finals.grades[isabella.id], null);

    // Editing Term 1 after filing clears that term's filing — the
    // period grade and the final follow the saved scores (Batch 8 fix 15).
    const edited = scoresFor(sheet, alex, WORKED);
    edited[0].score = 10;
    await saveScores(token, klass.id, 1, edited);
    const cleared = await getSheet(token, klass.id, 1);
    const alexTerm1 = cleared.learners.find((learner) => learner.id === alex.id).computed.qg;
    assert.equal(cleared.finals.filed_periods, 2);
    assert.equal(cleared.finals.period_grades[alex.id][1], alexTerm1);
    assert.equal(cleared.finals.period_grades[alex.id][2], 90);
    assert.equal(cleared.finals.grades[alex.id], Math.round((alexTerm1 + 90 + 90) / 3));
  });

  test('the final grade is the rounded mean of the filed period grades', async () => {
    const { token } = await signup();
    const klass = await makeClass(token, { section_name: 'Luke' });
    const alex = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', sex: 'Male' });
    await enrol(token, klass.id, alex.id);

    // Term grades 90, 68 and 100 -> mean 86.
    const sheet1 = await getSheet(token, klass.id, 1);
    await saveScores(token, klass.id, 1, scoresFor(sheet1, alex, WORKED));
    await submitQuarter(token, klass.id, 1);
    const sheet2 = await getSheet(token, klass.id, 2);
    await saveScores(token, klass.id, 2, scoresFor(sheet2, alex, LOW));
    await submitQuarter(token, klass.id, 2);
    const sheet3 = await getSheet(token, klass.id, 3);
    await saveScores(token, klass.id, 3, scoresFor(sheet3, alex, PERFECT));
    await submitQuarter(token, klass.id, 3);

    const filed = await getSheet(token, klass.id, 1);
    assert.deepEqual(filed.finals.period_grades[alex.id], { 1: 90, 2: 68, 3: 100 });
    assert.equal(filed.finals.grades[alex.id], 86);
  });
});

// ---------- SF2 ----------

describe('SF2 daily attendance report', () => {
  test('day columns are Monday–Friday only, with the right weekday letters, and weekend rolls never appear', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { grade_level: 7 });
    const klass = await makeClass(token, { subject, section_name: 'Luke', grade_level: 7 });
    const alex = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', sex: 'Male' });
    await enrol(token, klass.id, alex.id);

    // July 2026: the 1st is a Wednesday. Rolls saved on the weekend too —
    // the report must still exclude them.
    await saveRoll(token, klass.id, '2026-07-03', [{ learner_id: alex.id, status: 'present', method: 'manual', time_in: '07:30' }]);
    await saveRoll(token, klass.id, '2026-07-04', [{ learner_id: alex.id, status: 'absent', method: 'manual' }]);
    await saveRoll(token, klass.id, '2026-07-05', [{ learner_id: alex.id, status: 'absent', method: 'manual' }]);
    await saveRoll(token, klass.id, '2026-07-06', [{ learner_id: alex.id, status: 'absent', method: 'manual' }]);

    const response = await getSf2(token, klass.id, '2026-07');
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const report = response.body;
    assert.equal(report.days.length, 23);
    assert.deepEqual(report.days[0], { date: '2026-07-01', day: 1, weekday: 'W' });
    assert.deepEqual(report.days[2], { date: '2026-07-03', day: 3, weekday: 'F' });
    assert.deepEqual(report.days[3], { date: '2026-07-06', day: 6, weekday: 'M' });
    assert.ok(!report.days.some((day) => day.date === '2026-07-04' || day.date === '2026-07-05'));

    const row = report.learners.find((learner) => learner.id === alex.id);
    assert.equal(row.marks['2026-07-03'], 'present');
    assert.equal(row.marks['2026-07-06'], 'absent');
    assert.equal(row.marks['2026-07-04'], undefined);
    assert.equal(row.marks['2026-07-05'], undefined);
    // Past school days with no saved roll mark X — only future days stay
    // blank. (July 2026 is entirely past.)
    assert.equal(row.marks['2026-07-01'], 'absent');
    assert.equal(row.marks['2026-07-02'], 'absent');
    // The weekend absences are out of the totals too. Only the one saved
    // Present counts as present; every other July school day marks X.
    assert.deepEqual(row.totals, { present: 1, absent: 22 });
  });

  test('marks and totals come only from the saved roll: unmarked past days mark X, excused stays separate', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { grade_level: 7 });
    const klass = await makeClass(token, { subject, section_name: 'Luke', grade_level: 7 });
    const alex = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', sex: 'Male' });
    const isabella = await makeLearner(token, { first_name: 'Isabella', last_name: 'Flores', sex: 'Female' });
    await enrol(token, klass.id, alex.id);
    await enrol(token, klass.id, isabella.id);

    await saveRoll(token, klass.id, '2026-07-06', [
      { learner_id: alex.id, status: 'present', method: 'manual', time_in: '07:30' },
      { learner_id: isabella.id, status: 'excused', method: 'manual' },
    ]);
    await saveRoll(token, klass.id, '2026-07-07', [
      { learner_id: alex.id, status: 'excused', method: 'manual' },
      { learner_id: isabella.id, status: 'late', method: 'manual', time_in: '07:45' },
    ]);
    await saveRoll(token, klass.id, '2026-07-08', [
      { learner_id: alex.id, status: 'absent', method: 'manual' },
    ]);
    // 2026-07-09: no roll saved at all.

    const response = await getSf2(token, klass.id, '2026-07');
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const alexRow = response.body.learners.find((learner) => learner.id === alex.id);
    const isabellaRow = response.body.learners.find((learner) => learner.id === isabella.id);

    // July 2026 is entirely past, so every school day without a saved row
    // marks X and counts absent — including the day with no roll at all
    // and the learner missing from a saved roll.
    assert.equal(alexRow.marks['2026-07-06'], 'present');
    assert.equal(alexRow.marks['2026-07-07'], 'excused');
    assert.equal(alexRow.marks['2026-07-08'], 'absent');
    assert.equal(alexRow.marks['2026-07-09'], 'absent');
    assert.equal(alexRow.marks['2026-07-01'], 'absent');
    assert.deepEqual(alexRow.totals, { present: 1, absent: 21 });

    // Late counts as present; the excused day is in neither total.
    assert.equal(isabellaRow.marks['2026-07-06'], 'excused');
    assert.equal(isabellaRow.marks['2026-07-07'], 'late');
    assert.equal(isabellaRow.marks['2026-07-08'], 'absent');
    assert.equal(isabellaRow.marks['2026-07-09'], 'absent');
    assert.deepEqual(isabellaRow.totals, { present: 1, absent: 21 });
  });

  test('the report carries the class, school and month header fields, including the teacher-entered school details', async () => {
    const { token } = await signup();
    await api().patch('/api/teacher/me').set(bearer(token)).send({ region: 'Region VIII', division: 'Leyte', deped_school_id: '502717' });
    const subject = await makeSubject(token, { grade_level: 7 });
    const klass = await makeClass(token, { subject, section_name: 'Tatus', grade_level: 7 });
    const alex = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', sex: 'Male' });
    await enrol(token, klass.id, alex.id);

    const response = await getSf2(token, klass.id, '2026-07');
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const report = response.body;
    assert.equal(report.month, '2026-07');
    assert.equal(report.month_label, 'JULY');
    assert.equal(report.school_year, '2026 - 2027');
    assert.equal(report.school.name, 'DepEd Forms Test School');
    assert.equal(report.school.region, 'Region VIII');
    assert.equal(report.school.division, 'Leyte');
    assert.equal(report.school.deped_school_id, '502717');
    assert.equal(report.class.grade_level, 7);
    assert.equal(report.class.section_name, 'Tatus');
    // No rolls saved: every past school day marks X, so all 23 July
    // school days are absent and the marks map carries them all.
    assert.deepEqual(report.learners[0].totals, { present: 0, absent: 23 });
    assert.equal(Object.keys(report.learners[0].marks).length, 23);
    assert.ok(Object.values(report.learners[0].marks).every((mark) => mark === 'absent'));
  });

  test('learners are Male first, then Female, each group alphabetical by last name', async () => {
    const { token } = await signup();
    const klass = await makeClass(token, { section_name: 'Luke' });
    const zed = await makeLearner(token, { first_name: 'Zed', last_name: 'Zulu', sex: 'Male' });
    const amy = await makeLearner(token, { first_name: 'Amy', last_name: 'Abad', sex: 'Female' });
    const bob = await makeLearner(token, { first_name: 'Bob', last_name: 'Mora', sex: 'Male' });
    const eve = await makeLearner(token, { first_name: 'Eve', last_name: 'Aquino', sex: 'Female' });
    await enrol(token, klass.id, zed.id);
    await enrol(token, klass.id, amy.id);
    await enrol(token, klass.id, bob.id);
    await enrol(token, klass.id, eve.id);

    const response = await getSf2(token, klass.id, '2026-07');
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(
      response.body.learners.map((learner) => `${learner.last_name} (${learner.sex})`),
      ['Mora (Male)', 'Zulu (Male)', 'Abad (Female)', 'Aquino (Female)'],
    );
  });

  test('the Combined TOTAL Per Day row counts present and late per day, and its totals sum the month', async () => {
    const { token } = await signup();
    const klass = await makeClass(token, { section_name: 'Luke' });
    const alex = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', sex: 'Male' });
    const isabella = await makeLearner(token, { first_name: 'Isabella', last_name: 'Flores', sex: 'Female' });
    await enrol(token, klass.id, alex.id);
    await enrol(token, klass.id, isabella.id);

    await saveRoll(token, klass.id, '2026-07-06', [
      { learner_id: alex.id, status: 'present', method: 'manual', time_in: '07:30' },
      { learner_id: isabella.id, status: 'late', method: 'manual', time_in: '07:45' },
    ]);
    await saveRoll(token, klass.id, '2026-07-07', [
      { learner_id: alex.id, status: 'absent', method: 'manual' },
      { learner_id: isabella.id, status: 'excused', method: 'manual' },
    ]);
    // 2026-07-08: no roll saved at all.

    const response = await getSf2(token, klass.id, '2026-07');
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const { combined } = response.body;
    assert.equal(combined.present_by_day['2026-07-06'], 2);
    assert.equal(combined.present_by_day['2026-07-07'], 0);
    // No roll on 2026-07-08: both learners mark X, as on every other
    // unmarked July school day. Only the two saved Present/Late marks on
    // the 6th count as present.
    assert.equal(combined.present_by_day['2026-07-08'], 0);
    assert.deepEqual(combined.totals, { present: 2, absent: 43 });
  });

  test('the footer summary follows the form formulas: registered, average daily attendance, percentage, five consecutive days', async () => {
    const { token } = await signup();
    const klass = await makeClass(token, { section_name: 'Luke' });
    const alex = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', sex: 'Male' });
    const bob = await makeLearner(token, { first_name: 'Bob', last_name: 'Mora', sex: 'Male' });
    const isabella = await makeLearner(token, { first_name: 'Isabella', last_name: 'Flores', sex: 'Female' });
    await enrol(token, klass.id, alex.id);
    await enrol(token, klass.id, bob.id);
    await enrol(token, klass.id, isabella.id);

    const present = (learner_id) => ({ learner_id, status: 'present', method: 'manual', time_in: '07:30' });
    const absent = (learner_id) => ({ learner_id, status: 'absent', method: 'manual' });
    const late = (learner_id) => ({ learner_id, status: 'late', method: 'manual', time_in: '07:45' });
    const excused = (learner_id) => ({ learner_id, status: 'excused', method: 'manual' });
    // July 2026 has 23 Monday–Friday days. Alex: 5 present, then 5 absent
    // in a row (13–17 July), then 1 present. Bob: 3 present, 3 absent over
    // a weekend (9, 10, 13 July — consecutive school days, but only 3), 1
    // excused. Isabella: 6 days, one of them late.
    await saveRoll(token, klass.id, '2026-07-06', [present(alex.id), present(bob.id), late(isabella.id)]);
    await saveRoll(token, klass.id, '2026-07-07', [present(alex.id), present(bob.id), present(isabella.id)]);
    await saveRoll(token, klass.id, '2026-07-08', [present(alex.id), present(bob.id), present(isabella.id)]);
    await saveRoll(token, klass.id, '2026-07-09', [present(alex.id), absent(bob.id), present(isabella.id)]);
    await saveRoll(token, klass.id, '2026-07-10', [present(alex.id), absent(bob.id), present(isabella.id)]);
    await saveRoll(token, klass.id, '2026-07-13', [absent(alex.id), absent(bob.id), present(isabella.id)]);
    await saveRoll(token, klass.id, '2026-07-14', [absent(alex.id), excused(bob.id)]);
    await saveRoll(token, klass.id, '2026-07-15', [absent(alex.id)]);
    await saveRoll(token, klass.id, '2026-07-16', [absent(alex.id)]);
    await saveRoll(token, klass.id, '2026-07-17', [absent(alex.id)]);
    await saveRoll(token, klass.id, '2026-07-20', [present(alex.id)]);

    const response = await getSf2(token, klass.id, '2026-07');
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const { summary } = response.body;
    assert.equal(summary.days_of_classes, 23);
    // Present-days come only from the saved roll: unmarked days mark X.
    // Male present-days: Alex 6 + Bob 3 = 9; female: Isabella 6.
    // Five-day runs count unmarked days as X, so all three learners hit.
    assert.deepEqual(summary.male, {
      registered: 2,
      average_daily_attendance: 0.4,
      percentage_of_attendance: 19.6,
      absent_five_days: 2,
      transferred_in: 0,
      transferred_out: 0,
    });
    assert.deepEqual(summary.female, {
      registered: 1,
      average_daily_attendance: 0.3,
      percentage_of_attendance: 26.1,
      absent_five_days: 1,
      transferred_in: 0,
      transferred_out: 0,
    });
    assert.deepEqual(summary.total, {
      registered: 3,
      average_daily_attendance: 0.7,
      percentage_of_attendance: 21.7,
      absent_five_days: 3,
      transferred_in: 0,
      transferred_out: 0,
    });
  });

  test('the gender TOTAL rows count their own group per day, and the combined row is their sum', async () => {
    const { token } = await signup();
    const klass = await makeClass(token, { section_name: 'Luke' });
    const alex = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', sex: 'Male' });
    const bob = await makeLearner(token, { first_name: 'Bob', last_name: 'Mora', sex: 'Male' });
    const isabella = await makeLearner(token, { first_name: 'Isabella', last_name: 'Flores', sex: 'Female' });
    await enrol(token, klass.id, alex.id);
    await enrol(token, klass.id, bob.id);
    await enrol(token, klass.id, isabella.id);

    await saveRoll(token, klass.id, '2026-07-06', [
      { learner_id: alex.id, status: 'present', method: 'manual', time_in: '07:30' },
      { learner_id: bob.id, status: 'absent', method: 'manual' },
      { learner_id: isabella.id, status: 'excused', method: 'manual' },
    ]);
    await saveRoll(token, klass.id, '2026-07-07', [
      { learner_id: alex.id, status: 'absent', method: 'manual' },
      { learner_id: bob.id, status: 'present', method: 'manual', time_in: '07:30' },
      { learner_id: isabella.id, status: 'late', method: 'manual', time_in: '07:45' },
    ]);
    // No other rolls: every other July school day marks X.

    const response = await getSf2(token, klass.id, '2026-07');
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const { totals_by_gender: gender, combined } = response.body;

    // Male: 1 present on each marked day, 0 on every unmarked day (X).
    assert.equal(gender.male.present_by_day['2026-07-06'], 1);
    assert.equal(gender.male.present_by_day['2026-07-07'], 1);
    assert.equal(gender.male.present_by_day['2026-07-08'], 0);
    assert.deepEqual(gender.male.totals, { present: 2, absent: 44 });
    // Female: excused on the 6th, late on the 7th, X after.
    assert.equal(gender.female.present_by_day['2026-07-06'], 0);
    assert.equal(gender.female.present_by_day['2026-07-07'], 1);
    assert.equal(gender.female.present_by_day['2026-07-08'], 0);
    assert.deepEqual(gender.female.totals, { present: 1, absent: 21 });
    // The combined row is the sum of the two gender rows, day by day.
    for (const date of Object.keys(combined.present_by_day)) {
      assert.equal(
        combined.present_by_day[date],
        gender.male.present_by_day[date] + gender.female.present_by_day[date],
      );
    }
    assert.deepEqual(combined.totals, {
      present: gender.male.totals.present + gender.female.totals.present,
      absent: gender.male.totals.absent + gender.female.totals.absent,
    });
    // Learner totals follow the same rule: only saved marks count.
    const rows = Object.fromEntries(response.body.learners.map((learner) => [learner.id, learner]));
    assert.deepEqual(rows[alex.id].totals, { present: 1, absent: 22 });
    assert.deepEqual(rows[bob.id].totals, { present: 1, absent: 22 });
    assert.deepEqual(rows[isabella.id].totals, { present: 1, absent: 21 });
  });

  test('a gender with no learners has no total row', async () => {
    const { token } = await signup();
    const boys = await makeClass(token, { section_name: 'Luke' });
    const alex = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', sex: 'Male' });
    await enrol(token, boys.id, alex.id);
    const girls = await makeClass(token, { section_name: 'Mark' });
    const isabella = await makeLearner(token, { first_name: 'Isabella', last_name: 'Flores', sex: 'Female' });
    await enrol(token, girls.id, isabella.id);

    const boysReport = await getSf2(token, boys.id, '2026-07');
    assert.equal(boysReport.status, 200, JSON.stringify(boysReport.body));
    assert.notEqual(boysReport.body.totals_by_gender.male, null);
    assert.equal(boysReport.body.totals_by_gender.female, null);
    assert.deepEqual(boysReport.body.totals_by_gender.male.totals, { present: 0, absent: 23 });

    const girlsReport = await getSf2(token, girls.id, '2026-07');
    assert.equal(girlsReport.status, 200, JSON.stringify(girlsReport.body));
    assert.equal(girlsReport.body.totals_by_gender.male, null);
    assert.notEqual(girlsReport.body.totals_by_gender.female, null);
    assert.deepEqual(girlsReport.body.totals_by_gender.female.totals, { present: 0, absent: 23 });
  });

  test('future days show no value and count in neither total; unmarked past days mark X', async () => {
    const { token } = await signup();
    const klass = await makeClass(token, { section_name: 'Luke' });
    const alex = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', sex: 'Male' });
    const isabella = await makeLearner(token, { first_name: 'Isabella', last_name: 'Flores', sex: 'Female' });
    await enrol(token, klass.id, alex.id);
    await enrol(token, klass.id, isabella.id);

    // "Today" in Asia/Manila, worked out the same way the server does.
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());
    const month = today.slice(0, 7);
    const [year, monthNumber] = month.split('-').map(Number);
    const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
    const schoolDays = [];
    for (let day = 1; day <= daysInMonth; day += 1) {
      const date = new Date(Date.UTC(year, monthNumber - 1, day));
      const weekday = date.getUTCDay();
      if (weekday >= 1 && weekday <= 5) schoolDays.push(`${month}-${String(day).padStart(2, '0')}`);
    }
    const past = schoolDays.filter((date) => date <= today);
    const future = schoolDays.filter((date) => date > today);

    // One saved roll on the last past school day, if the month has one:
    // Alex present, Isabella absent. Every other past day is unmarked.
    const rolled = past.length > 0 ? past[past.length - 1] : null;
    if (rolled) {
      await saveRoll(token, klass.id, rolled, [
        { learner_id: alex.id, status: 'present', method: 'manual', time_in: '07:30' },
        { learner_id: isabella.id, status: 'absent', method: 'manual' },
      ]);
    }

    const response = await getSf2(token, klass.id, month);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const rows = Object.fromEntries(response.body.learners.map((learner) => [learner.id, learner]));

    // Future days: no value anywhere, and they count in neither total.
    // The TOTAL rows send null there, so the form shows them blank.
    for (const date of future) {
      assert.equal(rows[alex.id].marks[date], undefined);
      assert.equal(rows[isabella.id].marks[date], undefined);
      assert.equal(response.body.combined.present_by_day[date], null);
      assert.equal(response.body.totals_by_gender.male.present_by_day[date], null);
      assert.equal(response.body.totals_by_gender.female.present_by_day[date], null);
    }
    // Past days have computed totals: a number, never null.
    for (const date of past) {
      assert.equal(typeof response.body.combined.present_by_day[date], 'number');
    }
    if (rolled) assert.equal(response.body.combined.present_by_day[rolled], 1);
    // Unmarked past days mark X for both learners.
    for (const date of past) {
      if (date === rolled) continue;
      assert.equal(rows[alex.id].marks[date], 'absent');
      assert.equal(rows[isabella.id].marks[date], 'absent');
    }
    if (rolled) {
      assert.equal(rows[alex.id].marks[rolled], 'present');
      assert.equal(rows[isabella.id].marks[rolled], 'absent');
      assert.deepEqual(rows[alex.id].totals, { present: 1, absent: past.length - 1 });
      assert.deepEqual(rows[isabella.id].totals, { present: 0, absent: past.length });
      assert.deepEqual(response.body.combined.totals, { present: 1, absent: 2 * past.length - 1 });
    } else {
      // The month has no past school day yet: nothing counts at all.
      assert.deepEqual(rows[alex.id].totals, { present: 0, absent: 0 });
      assert.deepEqual(rows[isabella.id].totals, { present: 0, absent: 0 });
    }
    // The summary counts only school days up to today: future days are
    // never computed, so days of classes and the average cover the
    // elapsed days only.
    assert.equal(response.body.summary.days_of_classes, past.length);
    if (rolled) {
      assert.equal(
        response.body.summary.total.average_daily_attendance,
        Math.round((1 / past.length) * 10) / 10,
      );
    }
  });

  test('a month entirely in the future shows no marks and zero totals', async () => {
    const { token } = await signup();
    const klass = await makeClass(token, { section_name: 'Luke' });
    const alex = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', sex: 'Male' });
    await enrol(token, klass.id, alex.id);

    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());
    const [year, monthNumber] = today.split('-').map(Number);
    const ahead = new Date(Date.UTC(year, monthNumber + 1, 1)); // two months ahead
    const futureMonth = `${ahead.getUTCFullYear()}-${String(ahead.getUTCMonth() + 1).padStart(2, '0')}`;

    const response = await getSf2(token, klass.id, futureMonth);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const row = response.body.learners[0];
    assert.equal(Object.keys(row.marks).length, 0);
    assert.deepEqual(row.totals, { present: 0, absent: 0 });
    assert.ok(Object.values(response.body.combined.present_by_day).every((count) => count === null));
    assert.deepEqual(response.body.combined.totals, { present: 0, absent: 0 });
    assert.equal(response.body.summary.days_of_classes, 0);
    assert.equal(response.body.summary.total.average_daily_attendance, 0);
    assert.equal(response.body.summary.total.percentage_of_attendance, 0);
  });

  test('SF2 refuses a bad month, another teacher’s class, and anonymous requests', async () => {
    const { token } = await signup();
    const klass = await makeClass(token, { section_name: 'Luke' });
    const alex = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', sex: 'Male' });
    await enrol(token, klass.id, alex.id);

    const badMonth = await getSf2(token, klass.id, '2026-13');
    assert.equal(badMonth.status, 400, JSON.stringify(badMonth.body));
    const wordMonth = await getSf2(token, klass.id, 'July');
    assert.equal(wordMonth.status, 400, JSON.stringify(wordMonth.body));
    const missingMonth = await api().get(`/api/teacher/attendance/sf2?class_id=${klass.id}`).set(bearer(token));
    assert.equal(missingMonth.status, 400, JSON.stringify(missingMonth.body));

    const other = await signup({ school_id: otherSchoolId });
    const foreign = await getSf2(other.token, klass.id, '2026-07');
    assert.equal(foreign.status, 404, JSON.stringify(foreign.body));

    const anon = await api().get(`/api/teacher/attendance/sf2?class_id=${klass.id}&month=2026-07`);
    assert.equal(anon.status, 401, JSON.stringify(anon.body));
  });
});

// ---------- School calendar for SF2 (Batch 8 fix 10, migration 013) ----------

describe('School calendar for SF2', () => {
  test('the calendar dates start null, save through the profile update, and an empty value clears them', async () => {
    const { token } = await signup();
    const me = await api().get('/api/teacher/me').set(bearer(token));
    assert.equal(me.body.teacher.classes_start_date, null);
    assert.equal(me.body.teacher.classes_end_date, null);

    const updated = await api()
      .patch('/api/teacher/me')
      .set(bearer(token))
      .send({ classes_start_date: '2026-06-15', classes_end_date: '2027-03-27' });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.teacher.classes_start_date, '2026-06-15');
    assert.equal(updated.body.teacher.classes_end_date, '2027-03-27');

    const cleared = await api()
      .patch('/api/teacher/me')
      .set(bearer(token))
      .send({ classes_end_date: '' });
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    assert.equal(cleared.body.teacher.classes_start_date, '2026-06-15');
    assert.equal(cleared.body.teacher.classes_end_date, null);
  });

  test('the last day must not come before the first day, counting the date already stored, and bad dates are refused', async () => {
    const { token } = await signup();

    const both = await api()
      .patch('/api/teacher/me')
      .set(bearer(token))
      .send({ classes_start_date: '2026-06-15', classes_end_date: '2026-06-14' });
    assert.equal(both.status, 400, JSON.stringify(both.body));
    assert.equal(both.body.errors.classes_end_date, 'The last day of classes must be on or after the first day of classes.');

    const bad = await api()
      .patch('/api/teacher/me')
      .set(bearer(token))
      .send({ classes_start_date: '2026-02-31' });
    assert.equal(bad.status, 400, JSON.stringify(bad.body));

    // One-sided: the stored start date still bounds a later end date.
    const start = await api().patch('/api/teacher/me').set(bearer(token)).send({ classes_start_date: '2026-06-15' });
    assert.equal(start.status, 200, JSON.stringify(start.body));
    const early = await api().patch('/api/teacher/me').set(bearer(token)).send({ classes_end_date: '2026-06-10' });
    assert.equal(early.status, 400, JSON.stringify(early.body));
    const me = await api().get('/api/teacher/me').set(bearer(token));
    assert.equal(me.body.teacher.classes_end_date, null);
    assert.equal(me.body.teacher.classes_start_date, '2026-06-15');
  });

  test('holidays can be added, listed on the dashboard, and removed; a date can be a holiday only once', async () => {
    const { token } = await signup();
    const dashboard = await api().get('/api/teacher/dashboard').set(bearer(token));
    assert.equal(dashboard.status, 200, JSON.stringify(dashboard.body));
    assert.deepEqual(dashboard.body.holidays, []);

    const added = await api()
      .post('/api/teacher/holidays')
      .set(bearer(token))
      .send({ date: '2026-06-12', name: 'Independence Day' });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.equal(added.body.holiday.date, '2026-06-12');
    assert.equal(added.body.holiday.name, 'Independence Day');

    const duplicate = await api()
      .post('/api/teacher/holidays')
      .set(bearer(token))
      .send({ date: '2026-06-12', name: 'Independence Day again' });
    assert.equal(duplicate.status, 400, JSON.stringify(duplicate.body));
    assert.equal(duplicate.body.errors.date, 'That date is already a holiday.');

    const unnamed = await api().post('/api/teacher/holidays').set(bearer(token)).send({ date: '2026-08-21' });
    assert.equal(unnamed.status, 400, JSON.stringify(unnamed.body));

    const listed = await api().get('/api/teacher/dashboard').set(bearer(token));
    assert.equal(listed.body.holidays.length, 1);
    assert.equal(listed.body.holidays[0].name, 'Independence Day');

    const removed = await api().delete(`/api/teacher/holidays/${added.body.holiday.id}`).set(bearer(token));
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    const empty = await api().get('/api/teacher/dashboard').set(bearer(token));
    assert.deepEqual(empty.body.holidays, []);
  });

  test('holidays belong to one teacher, and anonymous requests are refused', async () => {
    const { token } = await signup();
    const added = await api()
      .post('/api/teacher/holidays')
      .set(bearer(token))
      .send({ date: '2026-06-12', name: 'Independence Day' });
    assert.equal(added.status, 201, JSON.stringify(added.body));

    const other = await signup({ school_id: otherSchoolId });
    const foreign = await api().delete(`/api/teacher/holidays/${added.body.holiday.id}`).set(bearer(other.token));
    assert.equal(foreign.status, 404, JSON.stringify(foreign.body));

    const anon = await api().post('/api/teacher/holidays').send({ date: '2026-08-21', name: 'Ninoy Aquino Day' });
    assert.equal(anon.status, 401, JSON.stringify(anon.body));
    const anonList = await api().get('/api/teacher/holidays');
    assert.equal(anonList.status, 401, JSON.stringify(anonList.body));
  });

  test('SF2 with no calendar set counts every weekday, as before', async () => {
    const { token } = await signup();
    const klass = await makeClass(token, { section_name: 'Luke' });
    const alex = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', sex: 'Male' });
    await enrol(token, klass.id, alex.id);

    const response = await getSf2(token, klass.id, '2026-06');
    assert.equal(response.status, 200, JSON.stringify(response.body));
    // June 2026 has 22 weekdays.
    assert.equal(response.body.days.length, 22);
    assert.deepEqual(response.body.non_school_days, []);
    assert.equal(response.body.summary.days_of_classes, 22);
    assert.deepEqual(response.body.learners[0].totals, { present: 0, absent: 22 });
  });

  test('SF2 excludes the weekdays before the first day of classes, and a roll saved on one is ignored', async () => {
    const { token } = await signup();
    await api().patch('/api/teacher/me').set(bearer(token)).send({ classes_start_date: '2026-06-15' });
    const klass = await makeClass(token, { section_name: 'Luke' });
    const alex = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', sex: 'Male' });
    await enrol(token, klass.id, alex.id);

    // A roll saved before classes open must not appear on the form.
    await saveRoll(token, klass.id, '2026-06-10', [{ learner_id: alex.id, status: 'present', method: 'manual', time_in: '07:30' }]);

    const response = await getSf2(token, klass.id, '2026-06');
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const report = response.body;
    // June 15–30 holds 12 weekdays.
    assert.equal(report.days.length, 12);
    assert.deepEqual(report.days[0], { date: '2026-06-15', day: 15, weekday: 'M' });
    assert.ok(!report.days.some((day) => day.date < '2026-06-15'));
    assert.equal(report.non_school_days.length, 10);
    assert.ok(report.non_school_days.every((day) => day.reason === 'before_first_day'));
    assert.equal(report.summary.days_of_classes, 12);
    assert.equal(report.learners[0].marks['2026-06-10'], undefined);
    assert.equal(report.learners[0].marks['2026-06-15'], 'absent');
    assert.deepEqual(report.learners[0].totals, { present: 0, absent: 12 });
  });

  test('SF2 excludes holidays even when a roll was saved that day, and names them in the non-school days', async () => {
    const { token } = await signup();
    await api().patch('/api/teacher/me').set(bearer(token)).send({ classes_start_date: '2026-06-15' });
    const added = await api()
      .post('/api/teacher/holidays')
      .set(bearer(token))
      .send({ date: '2026-06-17', name: 'Independence Day' });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    const klass = await makeClass(token, { section_name: 'Luke' });
    const alex = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', sex: 'Male' });
    await enrol(token, klass.id, alex.id);

    await saveRoll(token, klass.id, '2026-06-16', [{ learner_id: alex.id, status: 'present', method: 'manual', time_in: '07:30' }]);
    await saveRoll(token, klass.id, '2026-06-17', [{ learner_id: alex.id, status: 'present', method: 'manual', time_in: '07:30' }]);

    const response = await getSf2(token, klass.id, '2026-06');
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const report = response.body;
    assert.equal(report.days.length, 11);
    assert.ok(!report.days.some((day) => day.date === '2026-06-17'));
    const holiday = report.non_school_days.find((day) => day.date === '2026-06-17');
    assert.deepEqual(holiday, { date: '2026-06-17', day: 17, weekday: 'W', reason: 'holiday', name: 'Independence Day' });
    assert.equal(report.learners[0].marks['2026-06-16'], 'present');
    assert.equal(report.learners[0].marks['2026-06-17'], undefined);
    assert.deepEqual(report.learners[0].totals, { present: 1, absent: 10 });
    assert.equal(report.combined.present_by_day['2026-06-16'], 1);
    assert.equal(report.combined.present_by_day['2026-06-17'], undefined);
    assert.equal(report.summary.days_of_classes, 11);
  });

  test('SF2 excludes the weekdays after the last day of classes', async () => {
    const { token } = await signup();
    await api()
      .patch('/api/teacher/me')
      .set(bearer(token))
      .send({ classes_start_date: '2026-06-15', classes_end_date: '2026-06-19' });
    const klass = await makeClass(token, { section_name: 'Luke' });
    const alex = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', sex: 'Male' });
    await enrol(token, klass.id, alex.id);

    const response = await getSf2(token, klass.id, '2026-06');
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const report = response.body;
    assert.equal(report.days.length, 5);
    assert.deepEqual(report.days[4], { date: '2026-06-19', day: 19, weekday: 'F' });
    // 10 days before opening, 7 weekdays after the last day.
    assert.equal(report.non_school_days.length, 17);
    assert.equal(report.non_school_days.filter((day) => day.reason === 'after_last_day').length, 7);
    assert.equal(report.summary.days_of_classes, 5);
    assert.deepEqual(report.learners[0].totals, { present: 0, absent: 5 });
  });

  test('days before classes open do not feed the five-consecutive-absences count', async () => {
    const { token } = await signup();
    await api()
      .patch('/api/teacher/me')
      .set(bearer(token))
      .send({ classes_start_date: '2026-06-15', classes_end_date: '2026-06-19' });
    const klass = await makeClass(token, { section_name: 'Luke' });
    const alex = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', sex: 'Male' });
    await enrol(token, klass.id, alex.id);

    // Present on the first day, then four school days with no roll: a run
    // of four, not five — the ten weekdays before opening must not extend it.
    await saveRoll(token, klass.id, '2026-06-15', [{ learner_id: alex.id, status: 'present', method: 'manual', time_in: '07:30' }]);

    const response = await getSf2(token, klass.id, '2026-06');
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(response.body.learners[0].totals, { present: 1, absent: 4 });
    assert.equal(response.body.summary.total.absent_five_days, 0);
  });
});

// ---------- Transferee handling (Batch 13 fix 17) ----------
// enrolled_on is the first day in the class and transferred_out_on the
// last day: days outside that window stay blank on SF2, count in
// neither total, and break a five-consecutive-absent run. The footer
// counts transferred in/out for the month, and the REMARKS cell carries
// the school name in the transfer month.

describe('Transferee handling', () => {
  async function getRoll(token, classId, date) {
    return api().get(`/api/teacher/attendance?class_id=${classId}&date=${date}`).set(bearer(token));
  }

  function schoolDays(from, to) {
    const days = [];
    const date = new Date(`${from}T00:00:00Z`);
    const end = new Date(`${to}T00:00:00Z`);
    while (date <= end) {
      const day = date.getUTCDay();
      if (day !== 0 && day !== 6) days.push(date.toISOString().slice(0, 10));
      date.setUTCDate(date.getUTCDate() + 1);
    }
    return days;
  }

  const present = (learner_id) => ({ learner_id, status: 'present', method: 'manual', time_in: '07:30' });

  test('a transferee-in is blank before the first day, counts no absents there, and is counted in the transfer month only', async () => {
    const { token } = await signup();
    const klass = await makeClass(token, { section_name: 'Luke' });
    const regular = await makeLearner(token, { first_name: 'Regular', last_name: 'Learner', sex: 'Male' });
    const transferee = await makeLearner(token, { first_name: 'Transferee', last_name: 'Learner', sex: 'Male' });
    await enrol(token, klass.id, regular.id);
    await enrol(token, klass.id, transferee.id, {
      transfer_in: true,
      enrolled_on: '2026-07-13',
      previous_school: 'Old School',
    });
    for (const day of schoolDays('2026-07-01', '2026-07-31')) {
      const marks = [present(regular.id)];
      if (day >= '2026-07-13') marks.push(present(transferee.id));
      await saveRoll(token, klass.id, day, marks);
    }

    const response = await getSf2(token, klass.id, '2026-07');
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const row = response.body.learners.find((learner) => learner.id === transferee.id);
    assert.ok(row, 'the transferee is listed in the transfer month');
    assert.equal(row.transfer_in, true);
    assert.equal(row.enrolled_on, '2026-07-13');
    assert.equal(row.remark, 'Old School');
    assert.deepEqual(Object.keys(row.marks).filter((date) => date < '2026-07-13'), []);
    assert.deepEqual(row.totals, { present: 15, absent: 0 });
    assert.equal(response.body.summary.male.transferred_in, 1);
    assert.equal(response.body.summary.total.transferred_in, 1);
    assert.equal(response.body.summary.female.transferred_in, 0);
    // The unmarked days before enrolment must not start a five-day run.
    assert.equal(response.body.summary.male.absent_five_days, 0);

    const june = await getSf2(token, klass.id, '2026-06');
    assert.equal(june.body.learners.some((learner) => learner.id === transferee.id), false);
    assert.equal(june.body.summary.male.transferred_in, 0);
    assert.equal(june.body.summary.male.registered, 1);
  });

  test('a learner added in AcadSync now, without the transfer flag, is on an earlier month\u2019s SF2 with their saved marks', async () => {
    const { token } = await signup();
    const klass = await makeClass(token, { section_name: 'Luke' });
    const learner = await makeLearner(token, { first_name: 'Added', last_name: 'Now', sex: 'Female' });
    // No first day is sent, so enrolled_on defaults to today — months
    // before today, when this learner was already in the class.
    const enrolled = await api()
      .post(`/api/teacher/classes/${klass.id}/learners`)
      .set(bearer(token))
      .send({ learner_id: learner.id });
    assert.equal(enrolled.status, 201, JSON.stringify(enrolled.body));

    await saveRoll(token, klass.id, '2026-07-01', [present(learner.id)]);

    const july = await getSf2(token, klass.id, '2026-07');
    assert.equal(july.status, 200, JSON.stringify(july.body));
    const row = july.body.learners.find((item) => item.id === learner.id);
    assert.ok(row, 'the learner is on the July SF2');
    assert.equal(row.marks['2026-07-01'], 'present');
    assert.equal(july.body.summary.female.transferred_in, 0);
  });

  test('a transferred-out learner is blank after the last day, stays on the leaving month, and leaves the next month', async () => {
    const { token } = await signup();
    const klass = await makeClass(token, { section_name: 'Luke' });
    const learner = await makeLearner(token, { first_name: 'Leaving', last_name: 'Learner', sex: 'Female' });
    await enrol(token, klass.id, learner.id);
    const patch = await api()
      .patch(`/api/teacher/classes/${klass.id}/learners/${learner.id}`)
      .set(bearer(token))
      .send({ transferred_out_on: '2026-07-10', transfer_to_school: 'New School' });
    assert.equal(patch.status, 200, JSON.stringify(patch.body));
    for (const day of schoolDays('2026-07-01', '2026-07-31')) {
      if (day <= '2026-07-10') await saveRoll(token, klass.id, day, [present(learner.id)]);
    }

    const july = await getSf2(token, klass.id, '2026-07');
    const row = july.body.learners.find((item) => item.id === learner.id);
    assert.ok(row, 'the learner stays on the leaving month');
    assert.equal(row.transferred_out_on, '2026-07-10');
    assert.equal(row.remark, 'New School');
    assert.deepEqual(Object.keys(row.marks).filter((date) => date > '2026-07-10'), []);
    assert.deepEqual(row.totals, { present: 8, absent: 0 });
    assert.equal(july.body.summary.female.transferred_out, 1);
    assert.equal(july.body.summary.total.transferred_out, 1);

    const august = await getSf2(token, klass.id, '2026-08');
    assert.equal(august.body.learners.some((item) => item.id === learner.id), false);
    assert.equal(august.body.summary.female.transferred_out, 0);
    assert.equal(august.body.summary.female.registered, 0);

    const after = await getRoll(token, klass.id, '2026-07-20');
    assert.equal(after.body.learners.some((item) => item.id === learner.id), false);
    const before = await getRoll(token, klass.id, '2026-07-09');
    assert.equal(before.body.learners.some((item) => item.id === learner.id), true);
  });

  test('a QR check-in outside the enrolment window is refused like a learner who is not enrolled', async () => {
    const { token } = await signup();
    const klass = await makeClass(token, { section_name: 'Luke' });
    const learner = await makeLearner(token, { first_name: 'Future', last_name: 'Learner', sex: 'Male' });
    await enrol(token, klass.id, learner.id, {
      transfer_in: true,
      enrolled_on: '2026-07-13',
      previous_school: 'Old School',
    });
    const refused = await api()
      .post('/api/teacher/attendance/check-in')
      .set(bearer(token))
      .send({ class_id: klass.id, date: '2026-07-06', learner_id: learner.id });
    assert.equal(refused.status, 404, JSON.stringify(refused.body));
    assert.match(refused.body.message, /is not enrolled in/);
  });
});
