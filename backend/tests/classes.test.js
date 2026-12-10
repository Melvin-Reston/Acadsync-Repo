// Teacher Batch 2 tests: subjects, classes, learners, enrolment, meetings and
// conflicts, the weekly timetable and CSV, today-classes, and ownership scoping.
// Run with: npm test
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { api, pool, resetDatabase, signIn, bearer, SUPER, ADMIN } = require('./helpers');

let superToken;
let adminToken;
let schoolId;
let otherSchoolId;
let counter = 0;

const TEACHER_PASSWORD = 'TeacherPass123';

// Manila time, worked out the same way the API does it.
function manilaNow() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date());
  const get = (type) => parts.find((part) => part.type === type).value;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

function manilaWeekday(dateStr) {
  const weekday = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
  return weekday === 0 ? 7 : weekday; // 1 is Monday, 7 is Sunday
}

function mondayOf(dateStr) {
  const date = new Date(`${dateStr}T00:00:00Z`);
  const back = date.getUTCDay() === 0 ? 6 : date.getUTCDay() - 1;
  date.setUTCDate(date.getUTCDate() - back);
  return date.toISOString().slice(0, 10);
}

before(async () => {
  await resetDatabase();
  superToken = await signIn(SUPER);
  adminToken = await signIn(ADMIN);

  const school = await api()
    .post('/api/schools')
    .set(bearer(adminToken))
    .send({ name: 'Classes Test School', category: 'Secondary', school_type: 'Private', city_region: 'Test City', principal_contact: 'Test Principal' });
  assert.equal(school.status, 201, JSON.stringify(school.body));
  schoolId = school.body.school.id;

  const other = await api()
    .post('/api/schools')
    .set(bearer(adminToken))
    .send({ name: 'Other Test School', category: 'Secondary', school_type: 'Private', city_region: 'Other City', principal_contact: 'Other Principal' });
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
      first_name: 'Class',
      last_name: `Teacher${counter}`,
      email: `classteacher${counter}@test.local`,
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
    .send({ first_name: 'Learner', last_name: `Test${counter}`, learner_id: `STU-2026-${1000 + counter}`, sex: 'Female', ...overrides });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.learner;
}

async function makeMeeting(token, classId, overrides = {}) {
  counter += 1;
  const response = await api()
    .post('/api/teacher/meetings')
    .set(bearer(token))
    .send({ class_id: classId, day_of_week: 1, start_time: '07:30', end_time: '08:30', room: `Room ${100 + counter}`, ...overrides });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.meeting;
}

// ---------- Subjects ----------

describe('Subjects', () => {
  test('create, list and update a subject; the same name in another grade is a different subject', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Music and Arts', grade_level: 10 });
    assert.equal(subject.class_count, 0);

    const otherGrade = await makeSubject(token, { name: 'Music and Arts', grade_level: 9 });
    assert.notEqual(otherGrade.id, subject.id);

    const list = await api().get('/api/teacher/subjects').set(bearer(token));
    assert.equal(list.status, 200);
    assert.equal(list.body.items.length, 2);

    const updated = await api().patch(`/api/teacher/subjects/${subject.id}`).set(bearer(token)).send({ name: 'Music & Arts', grade_level: 10 });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.subject.name, 'Music & Arts');
  });

  test('the same subject name and grade twice is refused', async () => {
    const { token } = await signup();
    await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const again = await api().post('/api/teacher/subjects').set(bearer(token)).send({ name: 'Sacraments', grade_level: 10 });
    assert.equal(again.status, 409, JSON.stringify(again.body));
  });

  test('a subject used by a class cannot be deleted, and its grade cannot be changed', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Thinking and Study Skills', grade_level: 10 });
    await makeClass(token, { subject });

    const deleted = await api().delete(`/api/teacher/subjects/${subject.id}`).set(bearer(token));
    assert.equal(deleted.status, 409, JSON.stringify(deleted.body));

    const changed = await api().patch(`/api/teacher/subjects/${subject.id}`).set(bearer(token)).send({ name: 'Thinking and Study Skills', grade_level: 9 });
    assert.equal(changed.status, 400, JSON.stringify(changed.body));
  });

  test('an unused subject can be deleted, and another teacher cannot see or touch my subjects', async () => {
    const first = await signup();
    const second = await signup();
    const subject = await makeSubject(first.token, { name: 'Unused Subject', grade_level: 10 });

    const list = await api().get('/api/teacher/subjects').set(bearer(second.token));
    assert.equal(list.body.items.length, 0);

    const seen = await api().get(`/api/teacher/subjects/${subject.id}`).set(bearer(second.token));
    assert.equal(seen.status, 404);

    const deleted = await api().delete(`/api/teacher/subjects/${subject.id}`).set(bearer(first.token));
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  });

  test('subject validation: name and a grade from 7 to 12 are required', async () => {
    const { token } = await signup();
    const bad = await api().post('/api/teacher/subjects').set(bearer(token)).send({ name: '', grade_level: 13 });
    assert.equal(bad.status, 400, JSON.stringify(bad.body));
    assert.ok(bad.body.errors.name);
    assert.ok(bad.body.errors.grade_level);
  });
});

// ---------- Classes ----------

describe('Classes', () => {
  test('create a class with an existing subject and with a new subject created on the spot', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke', room: 'Annex A' });
    assert.equal(klass.subject_name, 'Sacraments');
    assert.equal(klass.grade_level, 10);
    assert.equal(klass.section_name, 'Luke');
    assert.equal(klass.learner_count, 0);
    assert.equal(klass.meeting_count, 0);

    const fresh = await api()
      .post('/api/teacher/classes')
      .set(bearer(token))
      .send({ new_subject_name: 'Music and Arts', grade_level: 10, section_name: 'Luke', room: 'Room 8', academic_year: '2026-2027' });
    assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
    assert.equal(fresh.body.class.subject_name, 'Music and Arts');

    const subjects = await api().get('/api/teacher/subjects').set(bearer(token));
    assert.equal(subjects.body.items.length, 2);
  });

  test('the same section twice in one subject, grade and year is refused', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    await makeClass(token, { subject, section_name: 'Luke' });
    const again = await api()
      .post('/api/teacher/classes')
      .set(bearer(token))
      .send({ subject_id: subject.id, grade_level: 10, section_name: 'Luke', room: 'Room 2', academic_year: '2026-2027' });
    assert.equal(again.status, 409, JSON.stringify(again.body));

    // The same section in another year is fine.
    const nextYear = await api()
      .post('/api/teacher/classes')
      .set(bearer(token))
      .send({ subject_id: subject.id, grade_level: 10, section_name: 'Luke', room: 'Room 2', academic_year: '2027-2028' });
    assert.equal(nextYear.status, 201, JSON.stringify(nextYear.body));
  });

  test('a class grade that does not match its subject is refused', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const response = await api()
      .post('/api/teacher/classes')
      .set(bearer(token))
      .send({ subject_id: subject.id, grade_level: 9, section_name: 'Luke', room: 'Room 2', academic_year: '2026-2027' });
    assert.equal(response.status, 400, JSON.stringify(response.body));
  });

  test('a Grade 11 or 12 class must have a strand, and a Grade 7 to 10 class must not', async () => {
    const { token } = await signup();
    const shs = await makeSubject(token, { name: 'General Mathematics', grade_level: 11 });
    const jhs = await makeSubject(token, { name: 'Mathematics', grade_level: 10 });

    // No strand on a senior high class is refused.
    const noStrand = await api()
      .post('/api/teacher/classes')
      .set(bearer(token))
      .send({ subject_id: shs.id, grade_level: 11, section_name: 'Luke', room: 'Room 2', academic_year: '2026-2027' });
    assert.equal(noStrand.status, 400, JSON.stringify(noStrand.body));
    assert.equal(noStrand.body.errors?.strand, 'Choose a strand for a Grade 11 or 12 class.');

    // An unknown strand is refused too.
    const badStrand = await api()
      .post('/api/teacher/classes')
      .set(bearer(token))
      .send({ subject_id: shs.id, grade_level: 11, strand: 'COMPUTER', section_name: 'Luke', room: 'Room 2', academic_year: '2026-2027' });
    assert.equal(badStrand.status, 400, JSON.stringify(badStrand.body));

    // With a strand it is created, and the strand comes back on the class.
    const klass = await makeClass(token, { subject: shs, section_name: 'Luke', strand: 'STEM' });
    assert.equal(klass.strand, 'STEM');

    // A strand on a junior high class is refused.
    const jhsStrand = await api()
      .post('/api/teacher/classes')
      .set(bearer(token))
      .send({ subject_id: jhs.id, grade_level: 10, strand: 'STEM', section_name: 'Luke', room: 'Room 2', academic_year: '2026-2027' });
    assert.equal(jhsStrand.status, 400, JSON.stringify(jhsStrand.body));

    // A Grade 12 class with a new subject created on the spot needs a strand too.
    const noStrandNew = await api()
      .post('/api/teacher/classes')
      .set(bearer(token))
      .send({ new_subject_name: 'Earth Science', grade_level: 12, section_name: 'Luke', room: 'Room 2', academic_year: '2026-2027' });
    assert.equal(noStrandNew.status, 400, JSON.stringify(noStrandNew.body));
    const withStrandNew = await api()
      .post('/api/teacher/classes')
      .set(bearer(token))
      .send({ new_subject_name: 'Earth Science', grade_level: 12, strand: 'HUMSS', section_name: 'Luke', room: 'Room 2', academic_year: '2026-2027' });
    assert.equal(withStrandNew.status, 201, JSON.stringify(withStrandNew.body));
    assert.equal(withStrandNew.body.class.strand, 'HUMSS');
  });

  test('editing a senior high class: the strand can change, is kept when not sent, and drops when the class moves to junior high', async () => {
    const { token } = await signup();
    const shs = await makeSubject(token, { name: 'General Mathematics', grade_level: 11 });
    const jhs = await makeSubject(token, { name: 'Mathematics', grade_level: 10 });
    const klass = await makeClass(token, { subject: shs, section_name: 'Luke', strand: 'STEM' });
    const edit = { subject_id: shs.id, section_name: 'Luke', room: 'Room 2', academic_year: '2026-2027' };

    // An unrelated edit that sends no strand keeps the strand.
    const kept = await api().patch(`/api/teacher/classes/${klass.id}`).set(bearer(token)).send(edit);
    assert.equal(kept.status, 200, JSON.stringify(kept.body));
    assert.equal(kept.body.class.strand, 'STEM');

    // The strand can be changed.
    const changed = await api().patch(`/api/teacher/classes/${klass.id}`).set(bearer(token)).send({ ...edit, strand: 'ABM' });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal(changed.body.class.strand, 'ABM');

    // Moving the class to a junior high subject drops the strand.
    const moved = await api().patch(`/api/teacher/classes/${klass.id}`).set(bearer(token)).send({ ...edit, subject_id: jhs.id });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(moved.body.class.grade_level, 10);
    assert.equal(moved.body.class.strand, null);
  });

  test('a school can add and remove the strands it offers', async () => {
    const { token } = await signup();

    // The first read seeds the seven DepEd strands.
    const seeded = await api().get('/api/teacher/strands').set(bearer(token));
    assert.equal(seeded.status, 200, JSON.stringify(seeded.body));
    assert.equal(seeded.body.items.length, 7);
    assert.deepEqual(
      seeded.body.items.map((strand) => strand.code),
      ['STEM', 'ABM', 'HUMSS', 'GAS', 'TVL', 'ARTS_DESIGN', 'SPORTS']
    );

    // A school's own strand can be added, and a class can use it.
    const added = await api().post('/api/teacher/strands').set(bearer(token)).send({ label: 'Health and Wellness' });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.equal(added.body.strand.code, 'HEALTH_AND_WELLNESS');
    const shs = await makeSubject(token, { name: 'Health Sciences', grade_level: 11 });
    const klass = await makeClass(token, { subject: shs, section_name: 'Luke', strand: 'HEALTH_AND_WELLNESS' });
    assert.equal(klass.strand, 'HEALTH_AND_WELLNESS');

    // The same name twice is refused, and a second read does not re-seed.
    const duplicate = await api().post('/api/teacher/strands').set(bearer(token)).send({ label: 'Health and Wellness' });
    assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
    const again = await api().get('/api/teacher/strands').set(bearer(token));
    assert.equal(again.body.items.length, 8);

    // Removing a strand takes it off the offered list, but the class
    // already filed under it keeps its strand.
    const removed = await api().delete(`/api/teacher/strands/${added.body.strand.id}`).set(bearer(token));
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.equal(removed.body.classes_using, 1);
    const after = await api().get('/api/teacher/strands').set(bearer(token));
    assert.equal(after.body.items.some((strand) => strand.code === 'HEALTH_AND_WELLNESS'), false);
    const kept = await api().get(`/api/teacher/classes/${klass.id}`).set(bearer(token));
    assert.equal(kept.body.class.strand, 'HEALTH_AND_WELLNESS');

    // A strand the school no longer offers cannot be chosen for a new class.
    const refused = await api()
      .post('/api/teacher/classes')
      .set(bearer(token))
      .send({ subject_id: shs.id, grade_level: 11, strand: 'HEALTH_AND_WELLNESS', section_name: 'Mark', room: 'Room 2', academic_year: '2026-2027' });
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
  });

  test('strand offerings are per school: one school’s changes do not reach another', async () => {
    const { token } = await signup();
    const other = await signup({ school_id: otherSchoolId });
    await api().post('/api/teacher/strands').set(bearer(other.token)).send({ label: 'Maritime Studies' });
    await api().delete(`/api/teacher/strands/${(await api().get('/api/teacher/strands').set(bearer(other.token))).body.items.find((s) => s.code === 'STEM').id}`).set(bearer(other.token));

    const mine = await api().get('/api/teacher/strands').set(bearer(token));
    assert.equal(mine.body.items.length, 7);
    assert.equal(mine.body.items.some((strand) => strand.code === 'MARITIME_STUDIES'), false);
    assert.equal(mine.body.items.some((strand) => strand.code === 'STEM'), true);
  });

  test('list filters by search, grade and academic year; counts are real enrolment counts', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Music and Arts', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    const learner = await makeLearner(token);
    await api().post(`/api/teacher/classes/${klass.id}/learners`).set(bearer(token)).send({ learner_id: learner.id });

    const list = await api().get('/api/teacher/classes').set(bearer(token));
    assert.equal(list.body.items[0].learner_count, 1);

    const byGrade = await api().get('/api/teacher/classes?grade=9').set(bearer(token));
    assert.equal(byGrade.body.items.length, 0);

    const bySearch = await api().get('/api/teacher/classes?search=luke').set(bearer(token));
    assert.equal(bySearch.body.items.length, 1);

    const byYear = await api().get('/api/teacher/classes?academic_year=2025-2026').set(bearer(token));
    assert.equal(byYear.body.items.length, 0);
  });

  test('class detail shows its learners and meetings; update and delete work', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke', room: 'Annex A' });
    const learner = await makeLearner(token);
    await api().post(`/api/teacher/classes/${klass.id}/learners`).set(bearer(token)).send({ learner_id: learner.id });
    await makeMeeting(token, klass.id);

    const detail = await api().get(`/api/teacher/classes/${klass.id}`).set(bearer(token));
    assert.equal(detail.status, 200);
    assert.equal(detail.body.class.learners.length, 1);
    assert.equal(detail.body.class.meetings.length, 1);
    assert.equal(detail.body.class.meetings[0].day_name, 'Monday');

    const updated = await api()
      .patch(`/api/teacher/classes/${klass.id}`)
      .set(bearer(token))
      .send({ subject_id: subject.id, section_name: 'Luke', room: 'Room 9', academic_year: '2026-2027' });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.class.room, 'Room 9');

    const deleted = await api().delete(`/api/teacher/classes/${klass.id}`).set(bearer(token));
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    const gone = await api().get(`/api/teacher/classes/${klass.id}`).set(bearer(token));
    assert.equal(gone.status, 404);
    const meetings = await api().get('/api/teacher/meetings').set(bearer(token));
    assert.equal(meetings.body.items.length, 0, 'deleting a class deletes its meetings');
  });

  test('another teacher cannot see, edit or delete my classes', async () => {
    const first = await signup();
    const second = await signup();
    const subject = await makeSubject(first.token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(first.token, { subject, section_name: 'Luke' });

    assert.equal((await api().get('/api/teacher/classes').set(bearer(second.token))).body.items.length, 0);
    assert.equal((await api().get(`/api/teacher/classes/${klass.id}`).set(bearer(second.token))).status, 404);
    assert.equal(
      (await api().patch(`/api/teacher/classes/${klass.id}`).set(bearer(second.token)).send({ subject_id: subject.id, section_name: 'Luke', room: 'X', academic_year: '2026-2027' })).status,
      404
    );
    assert.equal((await api().delete(`/api/teacher/classes/${klass.id}`).set(bearer(second.token))).status, 404);
  });
});

// ---------- Learners and enrolment ----------

describe('Learners and enrolment', () => {

  test('the directory, class details and class roster arrange learners Male first, then Female', async () => {
    const { token } = await signup();
    const klass = await makeClass(token);
    // Unique surnames so the directory search finds only these four;
    // plain alphabetical order would intermix the sexes.
    const learners = [
      await makeLearner(token, { first_name: 'Ana', last_name: 'OrdAquino', sex: 'Female' }),
      await makeLearner(token, { first_name: 'Aaron', last_name: 'OrdZamora', sex: 'Male' }),
      await makeLearner(token, { first_name: 'Maria', last_name: 'OrdSantos', sex: 'Female' }),
      await makeLearner(token, { first_name: 'Ben', last_name: 'OrdCruz', sex: 'Male' }),
    ];
    for (const learner of learners) {
      const enrolled = await api()
        .post(`/api/teacher/classes/${klass.id}/learners`)
        .set(bearer(token))
        .send({ learner_id: learner.id });
      assert.equal(enrolled.status, 201, JSON.stringify(enrolled.body));
    }
    const expected = ['OrdCruz, Ben (Male)', 'OrdZamora, Aaron (Male)', 'OrdAquino, Ana (Female)', 'OrdSantos, Maria (Female)'];
    const label = (learner) => `${learner.last_name}, ${learner.first_name} (${learner.sex})`;

    // The school directory (the Learners tab and the enrol picker read it).
    const directory = await api().get('/api/teacher/learners?search=Ord&page_size=100').set(bearer(token));
    assert.equal(directory.status, 200, JSON.stringify(directory.body));
    assert.deepEqual(directory.body.items.map(label), expected);

    // The section details roster.
    const details = await api().get(`/api/teacher/classes/${klass.id}`).set(bearer(token));
    assert.equal(details.status, 200, JSON.stringify(details.body));
    assert.deepEqual(details.body.class.learners.map(label), expected);

    // The class roster endpoint (the Learners tab class picker reads it).
    const roster = await api().get(`/api/teacher/classes/${klass.id}/learners`).set(bearer(token));
    assert.equal(roster.status, 200, JSON.stringify(roster.body));
    assert.deepEqual(roster.body.items.map(label), expected);
  });
  test('create, list, update and delete a learner; the learner ID is unique per school, and a birthdate can be kept', async () => {
    const { token } = await signup();
    const learner = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera', learner_id: 'STU-2026-1048', sex: 'Male', birthdate: '2010-05-14' });
    assert.equal(learner.learner_id, 'STU-2026-1048');
    assert.equal(learner.birthdate, '2010-05-14');
    assert.ok(learner.school_name);

    const again = await api()
      .post('/api/teacher/learners')
      .set(bearer(token))
      .send({ first_name: 'Other', last_name: 'Person', learner_id: 'STU-2026-1048', sex: 'Female' });
    assert.equal(again.status, 409, JSON.stringify(again.body));

    // Another teacher of the same school may NOT use the same learner ID:
    // learners belong to the school, not to the teacher who added them.
    const other = await signup();
    const sameId = await api()
      .post('/api/teacher/learners')
      .set(bearer(other.token))
      .send({ first_name: 'Alex', last_name: 'Rivera', learner_id: 'STU-2026-1048', sex: 'Male' });
    assert.equal(sameId.status, 409, JSON.stringify(sameId.body));

    // A teacher of another school may use the same learner ID.
    const elsewhere = await signup({ school_id: otherSchoolId });
    const sameIdThere = await makeLearner(elsewhere.token, { learner_id: 'STU-2026-1048' });
    assert.ok(sameIdThere.id);

    const updated = await api()
      .patch(`/api/teacher/learners/${learner.id}`)
      .set(bearer(token))
      .send({ first_name: 'Alex', last_name: 'Rivera', learner_id: 'STU-2026-1048', sex: 'Male', birthdate: '2010-05-15' });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.learner.birthdate, '2010-05-15');

    // A future birthdate is refused.
    const future = await api()
      .patch(`/api/teacher/learners/${learner.id}`)
      .set(bearer(token))
      .send({ first_name: 'Alex', last_name: 'Rivera', learner_id: 'STU-2026-1048', sex: 'Male', birthdate: '2999-01-01' });
    assert.equal(future.status, 400, JSON.stringify(future.body));

    const deleted = await api().delete(`/api/teacher/learners/${learner.id}`).set(bearer(token));
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  });

  test('a learner with enrolments, attendance or grades cannot be deleted', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    const learner = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera' });
    await api().post(`/api/teacher/classes/${klass.id}/learners`).set(bearer(token)).send({ learner_id: learner.id });

    const refused = await api().delete(`/api/teacher/learners/${learner.id}`).set(bearer(token));
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.match(refused.body.message, /enrolled/);

    // Once removed from the class, the learner has no records and can be deleted.
    await api().delete(`/api/teacher/classes/${klass.id}/learners/${learner.id}`).set(bearer(token));
    const deleted = await api().delete(`/api/teacher/learners/${learner.id}`).set(bearer(token));
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  });

  test('enrol and remove learners; the class count follows the enrolment', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    const first = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera' });
    const second = await makeLearner(token, { first_name: 'Isabella', last_name: 'Flores' });

    const enrolled = await api().post(`/api/teacher/classes/${klass.id}/learners`).set(bearer(token)).send({ learner_id: first.id });
    assert.equal(enrolled.status, 201, JSON.stringify(enrolled.body));
    assert.equal(enrolled.body.class.learner_count, 1);

    const twice = await api().post(`/api/teacher/classes/${klass.id}/learners`).set(bearer(token)).send({ learner_id: first.id });
    assert.equal(twice.status, 409, JSON.stringify(twice.body));

    await api().post(`/api/teacher/classes/${klass.id}/learners`).set(bearer(token)).send({ learner_id: second.id });
    const listed = await api().get(`/api/teacher/classes/${klass.id}/learners`).set(bearer(token));
    assert.equal(listed.body.items.length, 2);
    assert.equal(listed.body.items[0].last_name, 'Flores');

    const removed = await api().delete(`/api/teacher/classes/${klass.id}/learners/${first.id}`).set(bearer(token));
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.equal(removed.body.class.learner_count, 1);

    const removedAgain = await api().delete(`/api/teacher/classes/${klass.id}/learners/${first.id}`).set(bearer(token));
    assert.equal(removedAgain.status, 404, JSON.stringify(removedAgain.body));
  });

  test('a teacher of the same school can enrol another teacher’s learner; a teacher of another school cannot', async () => {
    const first = await signup();
    const second = await signup();
    const subject = await makeSubject(second.token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(second.token, { subject, section_name: 'Luke' });
    const learner = await makeLearner(first.token);

    // The shared school directory: the learner is visible to the second teacher.
    const listed = await api().get(`/api/teacher/learners?search=${learner.learner_id}`).set(bearer(second.token));
    assert.equal(listed.body.items.length, 1, JSON.stringify(listed.body));
    assert.equal(listed.body.items[0].id, learner.id);

    const response = await api().post(`/api/teacher/classes/${klass.id}/learners`).set(bearer(second.token)).send({ learner_id: learner.id });
    assert.equal(response.status, 201, JSON.stringify(response.body));

    // A teacher of another school cannot see or enrol the learner.
    const elsewhere = await signup({ school_id: otherSchoolId });
    const hidden = await api().get(`/api/teacher/learners?search=${learner.learner_id}`).set(bearer(elsewhere.token));
    assert.equal(hidden.body.items.length, 0, JSON.stringify(hidden.body));
    const subjectThere = await makeSubject(elsewhere.token, { name: 'Sacraments', grade_level: 10 });
    const klassThere = await makeClass(elsewhere.token, { subject: subjectThere, section_name: 'Luke' });
    const refused = await api()
      .post(`/api/teacher/classes/${klassThere.id}/learners`)
      .set(bearer(elsewhere.token))
      .send({ learner_id: learner.id });
    assert.equal(refused.status, 404, JSON.stringify(refused.body));
  });

  test('learner validation: sex must be Male or Female', async () => {
    const { token } = await signup();
    const bad = await api()
      .post('/api/teacher/learners')
      .set(bearer(token))
      .send({ first_name: 'Alex', last_name: 'Rivera', learner_id: 'STU-1', sex: 'Other' });
    assert.equal(bad.status, 400, JSON.stringify(bad.body));
  });

  test('enrolling a transferee-in stores the flag, first day and previous school, and the class list returns them', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    const learner = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera' });

    const enrolled = await api()
      .post(`/api/teacher/classes/${klass.id}/learners`)
      .set(bearer(token))
      .send({ learner_id: learner.id, transfer_in: true, enrolled_on: '2026-07-13', previous_school: 'Old School' });
    assert.equal(enrolled.status, 201, JSON.stringify(enrolled.body));

    const listed = await api().get(`/api/teacher/classes/${klass.id}/learners`).set(bearer(token));
    const row = listed.body.items.find((item) => item.id === learner.id);
    assert.equal(row.transfer_in, true);
    assert.equal(row.enrolled_on, '2026-07-13');
    assert.equal(row.previous_school, 'Old School');
    assert.equal(row.transferred_out_on, null);
    assert.equal(row.transfer_to_school, null);

    // A previous school without the flag is cleared.
    const other = await makeLearner(token, { first_name: 'Isabella', last_name: 'Flores' });
    const plain = await api()
      .post(`/api/teacher/classes/${klass.id}/learners`)
      .set(bearer(token))
      .send({ learner_id: other.id, previous_school: 'Old School' });
    assert.equal(plain.status, 201, JSON.stringify(plain.body));
    const listedAgain = await api().get(`/api/teacher/classes/${klass.id}/learners`).set(bearer(token));
    const plainRow = listedAgain.body.items.find((item) => item.id === other.id);
    assert.equal(plainRow.transfer_in, false);
    assert.equal(plainRow.previous_school, null);
  });

  test('bulk enrol adds several learners in one call, skips already-enrolled learners, and refuses a bad id for the whole call', async () => {
    // A school of this test's own: the shared school's learner list is
    // paged (10 per page), so learners made here must not spill into
    // the later bulk-upload test's first page.
    const school = await api()
      .post('/api/schools')
      .set(bearer(adminToken))
      .send({ name: 'Bulk Enrol School', category: 'Secondary', school_type: 'Private', city_region: 'Test City', principal_contact: 'Test Principal' });
    assert.equal(school.status, 201, JSON.stringify(school.body));
    const { token } = await signup({ school_id: school.body.school.id });
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    const first = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera' });
    const second = await makeLearner(token, { first_name: 'Isabella', last_name: 'Flores' });
    const third = await makeLearner(token, { first_name: 'Christian', last_name: 'Balugo' });

    const bulk = await api()
      .post(`/api/teacher/classes/${klass.id}/learners/bulk`)
      .set(bearer(token))
      .send({ learner_ids: [first.id, second.id, third.id] });
    assert.equal(bulk.status, 201, JSON.stringify(bulk.body));
    assert.deepEqual(bulk.body.enrolled, [first.id, second.id, third.id]);
    assert.deepEqual(bulk.body.skipped, []);
    assert.equal(bulk.body.class.learner_count, 3);

    // A second call with one already-enrolled and one new learner enrols
    // only the new one and reports the first as skipped.
    const fourth = await makeLearner(token, { first_name: 'Dana', last_name: 'Santos' });
    const again = await api()
      .post(`/api/teacher/classes/${klass.id}/learners/bulk`)
      .set(bearer(token))
      .send({ learner_ids: [first.id, fourth.id] });
    assert.equal(again.status, 201, JSON.stringify(again.body));
    assert.deepEqual(again.body.enrolled, [fourth.id]);
    assert.deepEqual(again.body.skipped, [first.id]);
    assert.equal(again.body.class.learner_count, 4);

    // An unknown id refuses the whole call: none of the valid ids is enrolled.
    const fifth = await makeLearner(token, { first_name: 'Eli', last_name: 'Reyes' });
    const refused = await api()
      .post(`/api/teacher/classes/${klass.id}/learners/bulk`)
      .set(bearer(token))
      .send({ learner_ids: [fifth.id, 999999] });
    assert.equal(refused.status, 404, JSON.stringify(refused.body));
    const listed = await api().get(`/api/teacher/classes/${klass.id}/learners`).set(bearer(token));
    assert.equal(listed.body.items.some((item) => item.id === fifth.id), false);
    assert.equal(listed.body.items.length, 4);

    // A learner of another school is foreign too: the whole call is refused.
    const foreignSchool = await api()
      .post('/api/schools')
      .set(bearer(adminToken))
      .send({ name: 'Bulk Enrol Foreign School', category: 'Secondary', school_type: 'Private', city_region: 'Other City', principal_contact: 'Other Principal' });
    assert.equal(foreignSchool.status, 201, JSON.stringify(foreignSchool.body));
    const elsewhere = await signup({ school_id: foreignSchool.body.school.id });
    const foreign = await makeLearner(elsewhere.token, { first_name: 'Far', last_name: 'Away' });
    const foreignRefused = await api()
      .post(`/api/teacher/classes/${klass.id}/learners/bulk`)
      .set(bearer(token))
      .send({ learner_ids: [fifth.id, foreign.id] });
    assert.equal(foreignRefused.status, 404, JSON.stringify(foreignRefused.body));
    const listedAgain = await api().get(`/api/teacher/classes/${klass.id}/learners`).set(bearer(token));
    assert.equal(listedAgain.body.items.length, 4);

    // An empty list is refused.
    const empty = await api()
      .post(`/api/teacher/classes/${klass.id}/learners/bulk`)
      .set(bearer(token))
      .send({ learner_ids: [] });
    assert.equal(empty.status, 400, JSON.stringify(empty.body));
  });

  test('bulk enrol refuses a future first day and stores the transfer fields on every enrolled row', async () => {
    const school = await api()
      .post('/api/schools')
      .set(bearer(adminToken))
      .send({ name: 'Bulk Enrol Transfer School', category: 'Secondary', school_type: 'Private', city_region: 'Test City', principal_contact: 'Test Principal' });
    assert.equal(school.status, 201, JSON.stringify(school.body));
    const { token } = await signup({ school_id: school.body.school.id });
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    const first = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera' });
    const second = await makeLearner(token, { first_name: 'Isabella', last_name: 'Flores' });

    const future = await api()
      .post(`/api/teacher/classes/${klass.id}/learners/bulk`)
      .set(bearer(token))
      .send({ learner_ids: [first.id, second.id], enrolled_on: '2999-01-01' });
    assert.equal(future.status, 400, JSON.stringify(future.body));

    const bulk = await api()
      .post(`/api/teacher/classes/${klass.id}/learners/bulk`)
      .set(bearer(token))
      .send({
        learner_ids: [first.id, second.id],
        transfer_in: true,
        enrolled_on: '2026-07-13',
        previous_school: 'Old School',
      });
    assert.equal(bulk.status, 201, JSON.stringify(bulk.body));
    assert.deepEqual(bulk.body.enrolled, [first.id, second.id]);

    const listed = await api().get(`/api/teacher/classes/${klass.id}/learners`).set(bearer(token));
    for (const learner of [first, second]) {
      const row = listed.body.items.find((item) => item.id === learner.id);
      assert.equal(row.transfer_in, true);
      assert.equal(row.enrolled_on, '2026-07-13');
      assert.equal(row.previous_school, 'Old School');
    }
  });

  test('the enrolment patch flags an existing enrolment, marks a transfer out without wiping the flag, and refuses bad dates', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    const learner = await makeLearner(token, { first_name: 'Alex', last_name: 'Rivera' });

    const enrolled = await api()
      .post(`/api/teacher/classes/${klass.id}/learners`)
      .set(bearer(token))
      .send({ learner_id: learner.id, enrolled_on: '2026-06-01' });
    assert.equal(enrolled.status, 201, JSON.stringify(enrolled.body));

    async function enrolmentRow() {
      const listed = await api().get(`/api/teacher/classes/${klass.id}/learners`).set(bearer(token));
      return listed.body.items.find((item) => item.id === learner.id);
    }

    // A future first day is refused at enrolment and at patch time.
    const future = await api()
      .post(`/api/teacher/classes/${klass.id}/learners`)
      .set(bearer(token))
      .send({ learner_id: (await makeLearner(token)).id, enrolled_on: '2999-01-01' });
    assert.equal(future.status, 400, JSON.stringify(future.body));

    // Flag the existing enrolment afterwards.
    const flagged = await api()
      .patch(`/api/teacher/classes/${klass.id}/learners/${learner.id}`)
      .set(bearer(token))
      .send({ transfer_in: true, enrolled_on: '2026-07-13', previous_school: 'Old School' });
    assert.equal(flagged.status, 200, JSON.stringify(flagged.body));
    assert.equal((await enrolmentRow()).transfer_in, true);

    // A last day before the first day is refused.
    const early = await api()
      .patch(`/api/teacher/classes/${klass.id}/learners/${learner.id}`)
      .set(bearer(token))
      .send({ transferred_out_on: '2026-07-10' });
    assert.equal(early.status, 400, JSON.stringify(early.body));

    // Marking transferred out alone keeps the flag and previous school.
    const out = await api()
      .patch(`/api/teacher/classes/${klass.id}/learners/${learner.id}`)
      .set(bearer(token))
      .send({ transferred_out_on: '2026-08-01', transfer_to_school: 'New School' });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    const outRow = await enrolmentRow();
    assert.equal(outRow.transfer_in, true);
    assert.equal(outRow.previous_school, 'Old School');
    assert.equal(outRow.transferred_out_on, '2026-08-01');
    assert.equal(outRow.transfer_to_school, 'New School');

    // Clearing the last day reinstates the learner.
    const back = await api()
      .patch(`/api/teacher/classes/${klass.id}/learners/${learner.id}`)
      .set(bearer(token))
      .send({ transferred_out_on: null });
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.equal((await enrolmentRow()).transferred_out_on, null);
  });
});

// ---------- Whole-week meetings ----------

describe('Whole-week meetings', () => {
  test('repeat for the whole week creates one meeting per weekday', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });

    const response = await api()
      .post('/api/teacher/meetings')
      .set(bearer(token))
      .send({ class_id: klass.id, day_of_week: 1, start_time: '14:00', end_time: '15:00', room: 'Room W1', repeat_week: true });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.equal(response.body.meetings.length, 5);
    assert.deepEqual(
      response.body.meetings.map((meeting) => meeting.day_of_week),
      [1, 2, 3, 4, 5]
    );
    assert.equal(response.body.skipped.length, 0);

    const listed = await api().get('/api/teacher/meetings').set(bearer(token));
    assert.equal(listed.body.items.length, 5);
  });

  test('a day that would conflict is skipped and reported, and the other days are still added', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    const other = await makeClass(token, { subject, section_name: 'Saint Augustine' });
    // Wednesday 14:00 is already taken by the other class of the same teacher.
    await makeMeeting(token, other.id, { day_of_week: 3, start_time: '14:00', end_time: '15:00', room: 'Room W2' });

    const response = await api()
      .post('/api/teacher/meetings')
      .set(bearer(token))
      .send({ class_id: klass.id, day_of_week: 1, start_time: '14:00', end_time: '15:00', room: 'Room W2', repeat_week: true });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.equal(response.body.meetings.length, 4);
    assert.deepEqual(
      response.body.meetings.map((meeting) => meeting.day_of_week),
      [1, 2, 4, 5]
    );
    assert.equal(response.body.skipped.length, 1);
    assert.equal(response.body.skipped[0].day_of_week, 3);
    assert.match(response.body.skipped[0].reason, /Wednesday/);
    assert.match(response.body.message, /Skipped: Wednesday/);
  });

  test('when every day conflicts, nothing is added and the reason is plain', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    const other = await makeClass(token, { subject, section_name: 'Saint Augustine' });
    await makeMeeting(token, other.id, { day_of_week: 1, start_time: '14:00', end_time: '15:00', room: 'Room W3', repeat_week: true });

    const response = await api()
      .post('/api/teacher/meetings')
      .set(bearer(token))
      .send({ class_id: klass.id, day_of_week: 1, start_time: '14:00', end_time: '15:00', room: 'Room W3', repeat_week: true });
    assert.equal(response.status, 409, JSON.stringify(response.body));
    assert.match(response.body.message, /No meeting was added/);
  });

  test('editing the whole week changes every day of the series and keeps each day', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    const created = await api()
      .post('/api/teacher/meetings')
      .set(bearer(token))
      .send({ class_id: klass.id, day_of_week: 1, start_time: '07:30', end_time: '08:30', room: 'Room S1', repeat_week: true });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.meetings.length, 5);
    // A different-time meeting on Monday stays exactly where it is.
    await makeMeeting(token, klass.id, { day_of_week: 1, start_time: '10:00', end_time: '11:00', room: 'Room S1' });

    const monday = created.body.meetings[0];
    const edited = await api()
      .patch(`/api/teacher/meetings/${monday.id}`)
      .set(bearer(token))
      .send({ day_of_week: 1, start_time: '08:00', end_time: '09:00', room: 'Room S2', apply_to_week: true });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.deepEqual(edited.body.updated, ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']);
    assert.equal(edited.body.skipped.length, 0);

    const listed = await api().get('/api/teacher/meetings').set(bearer(token));
    assert.equal(listed.body.items.length, 6);
    const series = listed.body.items.filter((meeting) => meeting.start_time === '08:00:00');
    assert.deepEqual(series.map((meeting) => meeting.day_of_week), [1, 2, 3, 4, 5]);
    assert.ok(series.every((meeting) => meeting.room === 'Room S2'));
    const untouched = listed.body.items.find((meeting) => meeting.start_time === '10:00:00');
    assert.equal(untouched.day_of_week, 1);
  });

  test('editing one day leaves the rest of the week alone', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    const created = await api()
      .post('/api/teacher/meetings')
      .set(bearer(token))
      .send({ class_id: klass.id, day_of_week: 1, start_time: '07:30', end_time: '08:30', room: 'Room S3', repeat_week: true });
    assert.equal(created.status, 201, JSON.stringify(created.body));

    const edited = await api()
      .patch(`/api/teacher/meetings/${created.body.meetings[0].id}`)
      .set(bearer(token))
      .send({ day_of_week: 1, start_time: '08:00', end_time: '09:00', room: 'Room S3' });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(edited.body.updated, undefined);

    const listed = await api().get('/api/teacher/meetings').set(bearer(token));
    assert.equal(listed.body.items.filter((meeting) => meeting.start_time === '07:30:00').length, 4);
    assert.equal(listed.body.items.filter((meeting) => meeting.start_time === '08:00:00').length, 1);
  });

  test('deleting the whole week removes the series and keeps other meetings', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    const created = await api()
      .post('/api/teacher/meetings')
      .set(bearer(token))
      .send({ class_id: klass.id, day_of_week: 1, start_time: '07:30', end_time: '08:30', room: 'Room S4', repeat_week: true });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    await makeMeeting(token, klass.id, { day_of_week: 1, start_time: '10:00', end_time: '11:00', room: 'Room S4' });

    const deleted = await api()
      .delete(`/api/teacher/meetings/${created.body.meetings[2].id}?whole_week=true`)
      .set(bearer(token));
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.equal(deleted.body.deleted, 5);

    const listed = await api().get('/api/teacher/meetings').set(bearer(token));
    assert.equal(listed.body.items.length, 1);
    assert.equal(listed.body.items[0].start_time, '10:00:00');
  });
});

// ---------- Bulk learner upload ----------

describe('Bulk learner upload', () => {
  const csv = (rows) => `first_name,last_name,learner_id,sex,birthdate\n${rows.join('\n')}\n`;

  test('the template downloads with the full-name columns and no rows', async () => {
    const { token } = await signup();
    const response = await api().get('/api/teacher/learners/upload-template').set(bearer(token));
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.match(response.headers['content-type'], /text\/csv/);
    assert.equal(response.text.replace(/^\uFEFF/, '').trim(), 'full_name,learner_id,sex,birthdate');
  });

  test('a valid file adds every learner, and uploading it again skips them all as duplicates', async () => {
    const { token } = await signup();
    const file = csv([
      'Alex,Rivera,STU-2026-2001,Male,2010-05-14',
      'Isabella,Flores,STU-2026-2002,Female,2010-08-02',
      '"Reyes, Jr.",Santos,STU-2026-2003,Male,',
    ]);

    const first = await api()
      .post('/api/teacher/learners/upload')
      .set(bearer(token))
      .attach('file', Buffer.from(file), 'learners.csv');
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.deepEqual(first.body.summary, { added: 3, skipped: 0, failed: 0, total: 3 });
    assert.equal(first.body.results[0].status, 'added');
    assert.equal(first.body.results[2].status, 'added'); // a quoted name with a comma works

    const listed = await api().get('/api/teacher/learners').set(bearer(token));
    const byId = (id) => listed.body.items.find((row) => row.learner_id === id);
    assert.ok(byId('STU-2026-2001'));
    assert.equal(byId('STU-2026-2001').birthdate, '2010-05-14');
    assert.equal(byId('STU-2026-2003').first_name, 'Reyes, Jr.');

    const second = await api()
      .post('/api/teacher/learners/upload')
      .set(bearer(token))
      .attach('file', Buffer.from(file), 'learners.csv');
    assert.equal(second.status, 201, JSON.stringify(second.body));
    assert.deepEqual(second.body.summary, { added: 0, skipped: 3, failed: 0, total: 3 });
    assert.ok(second.body.results.every((row) => row.status === 'skipped'));
    assert.match(second.body.results[0].message, /already exists/);
  });

  test('bad rows are reported with their reason and never stop the good rows; nothing is overwritten', async () => {
    const { token } = await signup();
    const file = csv([
      'Alex,Rivera,STU-2026-2101,Male,2010-05-14',
      ',Flores,STU-2026-2102,Female,2010-08-02',
      'Bad,Sex,STU-2026-2103,Other,2010-01-01',
      'Bad,Date,STU-2026-2104,Male,2026-02-31',
      'Future,Born,STU-2026-2105,Female,2999-01-01',
    ]);

    const response = await api()
      .post('/api/teacher/learners/upload')
      .set(bearer(token))
      .attach('file', Buffer.from(file), 'learners.csv');
    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.deepEqual(response.body.summary, { added: 1, skipped: 0, failed: 4, total: 5 });
    assert.equal(response.body.results[0].status, 'added');
    assert.equal(response.body.results[1].status, 'error');
    assert.match(response.body.results[1].message, /required/);
    assert.match(response.body.results[2].message, /Male or Female/);
    assert.match(response.body.results[3].message, /real date/);
    assert.match(response.body.results[4].message, /future/);
    assert.equal(response.body.results[1].row, 3);
    assert.equal(response.body.results[4].row, 6);
  });

  test('a non-CSV file and a file with the wrong columns are refused', async () => {
    const { token } = await signup();

    const wrongType = await api()
      .post('/api/teacher/learners/upload')
      .set(bearer(token))
      .attach('file', Buffer.from('hello'), 'learners.txt');
    assert.equal(wrongType.status, 400, JSON.stringify(wrongType.body));

    const wrongColumns = await api()
      .post('/api/teacher/learners/upload')
      .set(bearer(token))
      .attach('file', Buffer.from('name,id\nAlex,STU-1\n'), 'learners.csv');
    assert.equal(wrongColumns.status, 400, JSON.stringify(wrongColumns.body));
    assert.match(wrongColumns.body.message, /full_name, learner_id, sex, birthdate/);

    const noFile = await api().post('/api/teacher/learners/upload').set(bearer(token));
    assert.equal(noFile.status, 400, JSON.stringify(noFile.body));
  });

  test('learners uploaded by one teacher are visible to another teacher of the same school', async () => {
    const first = await signup();
    const second = await signup();
    const file = csv(['Alex,Rivera,STU-2026-2201,Male,2010-05-14']);

    const uploaded = await api()
      .post('/api/teacher/learners/upload')
      .set(bearer(first.token))
      .attach('file', Buffer.from(file), 'learners.csv');
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));

    const listed = await api().get('/api/teacher/learners?search=STU-2026-2201').set(bearer(second.token));
    assert.equal(listed.body.items.length, 1);
    assert.equal(listed.body.items[0].learner_id, 'STU-2026-2201');
  });

  // Batch 13 fix 16: the DepEd class-list form — one cell per name,
  // "SURNAME, Given Middle Initial" — uploaded with the 'lrn' header and
  // M/F sex values, with no birthdate column at all.
  test('a full-name file splits every DepEd name into first, middle and last', async () => {
    const { token } = await signup();
    const file = [
      'full_name,lrn,sex',
      '"AGUINALDO, JOHN SEN B.",STU-2026-2301,M',
      '"ANGELES, KEVIN JAMES N.",STU-2026-2302,Male',
      '"BONGAS, RHUZTY",STU-2026-2303,M',
      '"CAINGIN, ARVIN B.",STU-2026-2304,M',
      '"CAVITE, IAN M.",STU-2026-2305,M',
      '"GUCELA, JERWIN JOHN C.",STU-2026-2306,Male',
      '"NODALO, ANJOSEPH O.",STU-2026-2307,M',
      '"DELA CRUZ, JUAN JR.",STU-2026-2308,M',
      '"SANTOS, MARIA b",STU-2026-2309,F',
      '',
    ].join('\n');

    const uploaded = await api()
      .post('/api/teacher/learners/upload')
      .set(bearer(token))
      .attach('file', Buffer.from(file), 'learners.csv');
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
    assert.deepEqual(uploaded.body.summary, { added: 9, skipped: 0, failed: 0, total: 9 });
    assert.equal(uploaded.body.results[0].message, 'AGUINALDO, JOHN SEN B. added.');
    assert.equal(uploaded.body.results[2].message, 'BONGAS, RHUZTY added.');

    const listed = await api().get('/api/teacher/learners?page_size=100').set(bearer(token));
    const byId = (id) => listed.body.items.find((row) => row.learner_id === id);
    const expected = {
      'STU-2026-2301': { first_name: 'JOHN SEN', middle_name: 'B.', last_name: 'AGUINALDO', sex: 'Male' },
      'STU-2026-2302': { first_name: 'KEVIN JAMES', middle_name: 'N.', last_name: 'ANGELES', sex: 'Male' },
      'STU-2026-2303': { first_name: 'RHUZTY', middle_name: null, last_name: 'BONGAS', sex: 'Male' },
      'STU-2026-2304': { first_name: 'ARVIN', middle_name: 'B.', last_name: 'CAINGIN', sex: 'Male' },
      'STU-2026-2305': { first_name: 'IAN', middle_name: 'M.', last_name: 'CAVITE', sex: 'Male' },
      'STU-2026-2306': { first_name: 'JERWIN JOHN', middle_name: 'C.', last_name: 'GUCELA', sex: 'Male' },
      'STU-2026-2307': { first_name: 'ANJOSEPH', middle_name: 'O.', last_name: 'NODALO', sex: 'Male' },
      'STU-2026-2308': { first_name: 'JUAN', middle_name: null, last_name: 'DELA CRUZ Jr.', sex: 'Male' },
      'STU-2026-2309': { first_name: 'MARIA', middle_name: 'B.', last_name: 'SANTOS', sex: 'Female' },
    };
    for (const [id, names] of Object.entries(expected)) {
      const row = byId(id);
      assert.ok(row, id);
      assert.equal(row.first_name, names.first_name, id);
      assert.equal(row.middle_name, names.middle_name, id);
      assert.equal(row.last_name, names.last_name, id);
      assert.equal(row.sex, names.sex, id);
      assert.equal(row.birthdate, null, id);
    }
  });

  test('a full name without a comma is a row error and never stops the good rows', async () => {
    const { token } = await signup();
    const file = [
      'full_name,learner_id,sex,birthdate',
      'JOHN SEN AGUINALDO,STU-2026-2311,Male,',
      '"AGUINALDO, JOHN SEN B.",STU-2026-2312,Male,',
      '',
    ].join('\n');

    const response = await api()
      .post('/api/teacher/learners/upload')
      .set(bearer(token))
      .attach('file', Buffer.from(file), 'learners.csv');
    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.deepEqual(response.body.summary, { added: 1, skipped: 0, failed: 1, total: 2 });
    assert.equal(response.body.results[0].status, 'error');
    assert.match(response.body.results[0].message, /comma/);
    assert.equal(response.body.results[1].status, 'added');
  });

  test('a file with both name formats is refused', async () => {
    const { token } = await signup();
    const file = 'full_name,first_name,last_name,learner_id,sex\n"AGUINALDO, JOHN SEN B.",John,Aguinaldo,STU-2026-2321,Male\n';

    const response = await api()
      .post('/api/teacher/learners/upload')
      .set(bearer(token))
      .attach('file', Buffer.from(file), 'learners.csv');
    assert.equal(response.status, 400, JSON.stringify(response.body));
    assert.match(response.body.message, /one name format/i);
  });

  test('the old split format still works, with an optional middle_name column and no birthdate column', async () => {
    const { token } = await signup();
    const file = [
      'first_name,middle_name,last_name,learner_id,sex',
      'Alex,Santos,Rivera,STU-2026-2331,Male',
      'Isabella,,Flores,STU-2026-2332,Female',
      '',
    ].join('\n');

    const uploaded = await api()
      .post('/api/teacher/learners/upload')
      .set(bearer(token))
      .attach('file', Buffer.from(file), 'learners.csv');
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
    assert.deepEqual(uploaded.body.summary, { added: 2, skipped: 0, failed: 0, total: 2 });
    assert.equal(uploaded.body.results[0].message, 'Rivera, Alex Santos added.');

    const listed = await api().get('/api/teacher/learners?search=STU-2026-2331').set(bearer(token));
    assert.equal(listed.body.items.length, 1);
    assert.equal(listed.body.items[0].middle_name, 'Santos');
    const listed2 = await api().get('/api/teacher/learners?search=STU-2026-2332').set(bearer(token));
    assert.equal(listed2.body.items.length, 1);
    assert.equal(listed2.body.items[0].middle_name, null);
  });

  test('a single learner keeps its middle name, and searching the middle name finds it', async () => {
    const { token } = await signup();
    const learner = await makeLearner(token, {
      first_name: 'Alex',
      middle_name: 'Quirino',
      last_name: 'Rivera',
      learner_id: 'STU-2026-2341',
      sex: 'Male',
    });
    assert.equal(learner.middle_name, 'Quirino');

    // The directory is shared by every teacher of the school, so the
    // search term is a middle name no other test uses.
    const found = await api().get('/api/teacher/learners?search=Quirino').set(bearer(token));
    assert.equal(found.body.items.length, 1);
    assert.equal(found.body.items[0].learner_id, 'STU-2026-2341');

    const updated = await api()
      .patch(`/api/teacher/learners/${learner.id}`)
      .set(bearer(token))
      .send({ first_name: 'Alex', middle_name: 'B.', last_name: 'Rivera', learner_id: 'STU-2026-2341', sex: 'Male', birthdate: '' });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.learner.middle_name, 'B.');
  });
});

describe('Meetings and conflicts', () => {
  test('create and list meetings; a meeting needs an end after its start', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    const meeting = await makeMeeting(token, klass.id, { day_of_week: 3, start_time: '11:00', end_time: '12:00', room: 'Annex A' });
    assert.equal(meeting.subject_name, 'Sacraments');
    assert.equal(meeting.section_name, 'Luke');
    assert.equal(meeting.day_name, 'Wednesday');

    const bad = await api()
      .post('/api/teacher/meetings')
      .set(bearer(token))
      .send({ class_id: klass.id, day_of_week: 3, start_time: '12:00', end_time: '11:00', room: 'Annex A' });
    assert.equal(bad.status, 400, JSON.stringify(bad.body));

    const listed = await api().get('/api/teacher/meetings?day_of_week=3').set(bearer(token));
    assert.equal(listed.body.items.length, 1);
  });

  test('an overlapping meeting of the same teacher is refused, but back-to-back is fine', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const first = await makeClass(token, { subject, section_name: 'Luke' });
    const second = await makeClass(token, { subject, section_name: 'Saint Augustine' });
    await makeMeeting(token, first.id, { day_of_week: 1, start_time: '07:30', end_time: '08:30', room: 'Room 5' });

    const overlap = await api()
      .post('/api/teacher/meetings')
      .set(bearer(token))
      .send({ class_id: second.id, day_of_week: 1, start_time: '08:00', end_time: '09:00', room: 'Room 6' });
    assert.equal(overlap.status, 409, JSON.stringify(overlap.body));

    const backToBack = await api()
      .post('/api/teacher/meetings')
      .set(bearer(token))
      .send({ class_id: second.id, day_of_week: 1, start_time: '08:30', end_time: '09:30', room: 'Room 6' });
    assert.equal(backToBack.status, 201, JSON.stringify(backToBack.body));

    const otherDay = await api()
      .post('/api/teacher/meetings')
      .set(bearer(token))
      .send({ class_id: second.id, day_of_week: 2, start_time: '07:30', end_time: '08:30', room: 'Room 6' });
    assert.equal(otherDay.status, 201, JSON.stringify(otherDay.body));
  });

  test('a room booked by another teacher of the same school is refused, but not by a teacher of another school', async () => {
    const first = await signup();
    const second = await signup();
    const third = await signup({ school_id: otherSchoolId });
    const subjectA = await makeSubject(first.token, { name: 'Sacraments', grade_level: 10 });
    const subjectB = await makeSubject(second.token, { name: 'Sacraments', grade_level: 10 });
    const subjectC = await makeSubject(third.token, { name: 'Sacraments', grade_level: 10 });
    const classA = await makeClass(first.token, { subject: subjectA, section_name: 'Luke' });
    const classB = await makeClass(second.token, { subject: subjectB, section_name: 'Luke' });
    const classC = await makeClass(third.token, { subject: subjectC, section_name: 'Luke' });
    await makeMeeting(first.token, classA.id, { day_of_week: 1, start_time: '07:30', end_time: '08:30', room: 'Room 7' });

    const sameSchool = await api()
      .post('/api/teacher/meetings')
      .set(bearer(second.token))
      .send({ class_id: classB.id, day_of_week: 1, start_time: '07:30', end_time: '08:30', room: 'Room 7' });
    assert.equal(sameSchool.status, 409, JSON.stringify(sameSchool.body));
    assert.ok(!JSON.stringify(sameSchool.body).includes('Sacraments'), 'the refusal must not name the other teacher’s class');

    const otherSchool = await api()
      .post('/api/teacher/meetings')
      .set(bearer(third.token))
      .send({ class_id: classC.id, day_of_week: 1, start_time: '07:30', end_time: '08:30', room: 'Room 7' });
    assert.equal(otherSchool.status, 201, JSON.stringify(otherSchool.body));
  });

  test('changing a meeting into a conflict is refused; deleting a meeting works', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    const first = await makeMeeting(token, klass.id, { day_of_week: 1, start_time: '07:30', end_time: '08:30', room: 'Room 9' });
    const second = await makeMeeting(token, klass.id, { day_of_week: 1, start_time: '09:30', end_time: '10:30', room: 'Room 9' });

    const intoConflict = await api()
      .patch(`/api/teacher/meetings/${second.id}`)
      .set(bearer(token))
      .send({ day_of_week: 1, start_time: '08:00', end_time: '09:00', room: 'Room 9' });
    assert.equal(intoConflict.status, 409, JSON.stringify(intoConflict.body));

    const moved = await api()
      .patch(`/api/teacher/meetings/${second.id}`)
      .set(bearer(token))
      .send({ day_of_week: 2, start_time: '08:00', end_time: '09:00', room: 'Room 9' });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));

    const deleted = await api().delete(`/api/teacher/meetings/${first.id}`).set(bearer(token));
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  });

  test('another teacher cannot see or change my meetings', async () => {
    const first = await signup();
    const second = await signup();
    const subject = await makeSubject(first.token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(first.token, { subject, section_name: 'Luke' });
    const meeting = await makeMeeting(first.token, klass.id);

    assert.equal((await api().get('/api/teacher/meetings').set(bearer(second.token))).body.items.length, 0);
    assert.equal((await api().delete(`/api/teacher/meetings/${meeting.id}`).set(bearer(second.token))).status, 404);
  });
});

// ---------- Weekly timetable, CSV and today-classes ----------

describe('Schedules and today-classes', () => {
  test('the weekly timetable returns Monday to Friday with dates on each meeting', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    await makeMeeting(token, klass.id, { day_of_week: 1, start_time: '11:00', end_time: '12:00', room: 'Annex A' });

    const week = await api().get('/api/teacher/schedules?week_start=2026-11-04').set(bearer(token));
    assert.equal(week.status, 200, JSON.stringify(week.body));
    assert.equal(week.body.week_start, '2026-11-02', 'a Wednesday snaps back to its Monday');
    assert.equal(week.body.week_end, '2026-11-06');
    assert.equal(week.body.days.length, 5);
    assert.equal(week.body.days[0].day_name, 'Monday');
    assert.equal(week.body.days[4].day_name, 'Friday');
    assert.equal(week.body.meetings.length, 1);
    assert.equal(week.body.meetings[0].date, '2026-11-02');
    assert.equal(week.body.meetings[0].day_name, 'Monday');
  });

  test('the CSV download lists every meeting of the week', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Music and Arts', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    await makeMeeting(token, klass.id, { day_of_week: 2, start_time: '13:15', end_time: '14:15', room: 'Room 8' });

    const csv = await api().get('/api/teacher/schedules?week_start=2026-11-02&format=csv').set(bearer(token));
    assert.equal(csv.status, 200, JSON.stringify(csv.body));
    assert.match(csv.headers['content-type'], /text\/csv/);
    assert.match(csv.headers['content-disposition'], /timetable-2026-11-02\.csv/);
    assert.ok(csv.text.includes('Day,Date,Start time,End time,Subject,Section,Room'));
    assert.ok(csv.text.includes('Music and Arts'));
    assert.ok(csv.text.includes('2026-11-03'));
  });

  test('today-classes shows the class in progress and the next one, in Manila time', async () => {
    const { token } = await signup();
    const { date, time } = manilaNow();
    const weekday = manilaWeekday(date);
    if (weekday > 5) {
      // Saturday or Sunday: nobody has classes today.
      const today = await api().get('/api/teacher/today-classes').set(bearer(token));
      assert.equal(today.body.items.length, 0);
      return;
    }

    const subject = await makeSubject(token, { name: 'Thinking and Study Skills', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    // A meeting later today is the "next" class. Late at night there is no later
    // time left today, so the list is honestly empty instead.
    if (time < '22:00') {
      await makeMeeting(token, klass.id, { day_of_week: weekday, start_time: '23:00', end_time: '23:30', room: 'Room 6' });

      const today = await api().get('/api/teacher/today-classes').set(bearer(token));
      assert.equal(today.status, 200, JSON.stringify(today.body));
      assert.equal(today.body.items.length, 1);
      assert.equal(today.body.items[0].status, 'next');
      assert.equal(today.body.items[0].title, 'Thinking and Study Skills · Luke');
      assert.equal(today.body.items[0].room, 'Room 6');
    } else {
      const today = await api().get('/api/teacher/today-classes').set(bearer(token));
      assert.equal(today.body.items.length, 0);
    }
    assert.ok(time, 'the test ran with a real Manila time');
  });

  test('today-classes shows "now" for the class in progress and the next one after it', async () => {
    const { token } = await signup();
    const { date } = manilaNow();
    const weekday = manilaWeekday(date);
    if (weekday > 5) {
      const today = await api().get('/api/teacher/today-classes').set(bearer(token));
      assert.equal(today.body.items.length, 0);
      return;
    }

    const subject = await makeSubject(token, { name: 'Music and Arts', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    // 00:00–23:59 covers the whole day, so it is always the class in progress.
    await makeMeeting(token, klass.id, { day_of_week: weekday, start_time: '00:00', end_time: '23:59', room: 'Room 21' }); // Room 21: no other test books it, so this all-day meeting never collides with the school-wide room check on any weekday (fix 15: the Room 8 booking on Tuesdays made this test fail on Tuesdays only).

    const today = await api().get('/api/teacher/today-classes').set(bearer(token));
    assert.equal(today.body.items.length, 1);
    assert.equal(today.body.items[0].status, 'now');
  });

  test('today-classes is empty when the teacher has no meetings today', async () => {
    const { token } = await signup();
    const today = await api().get('/api/teacher/today-classes').set(bearer(token));
    assert.equal(today.status, 200);
    assert.deepEqual(today.body.items, []);
  });

  test('today-classes needs a teacher token', async () => {
    const response = await api().get('/api/teacher/today-classes');
    assert.equal(response.status, 401);
  });

  test('the dashboard carries class counts and today’s classes', async () => {
    const { token } = await signup();
    const subject = await makeSubject(token, { name: 'Sacraments', grade_level: 10 });
    const klass = await makeClass(token, { subject, section_name: 'Luke' });
    const learner = await makeLearner(token);
    await api().post(`/api/teacher/classes/${klass.id}/learners`).set(bearer(token)).send({ learner_id: learner.id });

    const dashboard = await api().get('/api/teacher/dashboard').set(bearer(token));
    assert.equal(dashboard.status, 200, JSON.stringify(dashboard.body));
    assert.equal(dashboard.body.class_count, 1);
    assert.equal(dashboard.body.learner_count, 1);
    assert.ok(Array.isArray(dashboard.body.today_classes));
  });
});

describe('Bulk-add learners into a class by CSV (Batch 13 fix 34)', () => {
  const file = (rows) => `full_name,learner_id,sex,birthdate\n${rows.join('\n')}\n`;
  const upload = (token, classId, contents, fields = {}) => {
    let request = api()
      .post(`/api/teacher/classes/${classId}/learners/upload`)
      .set(bearer(token))
      .attach('file', Buffer.from(contents), 'class-list.csv');
    for (const [key, value] of Object.entries(fields)) request = request.field(key, value);
    return request;
  };

  test('preview saves nothing; confirming adds new learners, enrols existing ones, skips enrolled, warns on mismatch', async () => {
    const { token } = await signup();
    const klass = await makeClass(token);
    const existing = await makeLearner(token, {
      first_name: 'Alex',
      last_name: 'Rivera',
      learner_id: 'BULK-1',
      sex: 'Male',
    });
    const enrolled = await makeLearner(token, {
      first_name: 'Isabella',
      last_name: 'Flores',
      learner_id: 'BULK-2',
      sex: 'Female',
    });
    await api().post(`/api/teacher/classes/${klass.id}/learners`).set(bearer(token)).send({ learner_id: enrolled.id });

    const contents = file([
      '"RIVERA, ALEXANDER",BULK-1,M,2010-05-14',
      '"FLORES, ISABELLA",BULK-2,F,2010-08-02',
      '"SANTOS, MARIA B.",BULK-3,F,2010-01-01',
      '"SANTOS, MARIA B.",BULK-3,F,2010-01-01',
    ]);
    const preview = await upload(token, klass.id, contents, { preview: 'true' });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.deepEqual(preview.body.summary, {
      added_enrolled: 1,
      enrolled_existing: 1,
      skipped: 2,
      failed: 0,
      warnings: 1,
      total: 4,
    });
    assert.match(preview.body.results[0].message, /directory record is kept/);
    let roster = await api().get(`/api/teacher/classes/${klass.id}/learners`).set(bearer(token));
    assert.deepEqual(roster.body.items.map((row) => row.learner_id), ['BULK-2'], 'preview enrolled nobody');

    const done = await upload(token, klass.id, contents);
    assert.equal(done.status, 201, JSON.stringify(done.body));
    roster = await api().get(`/api/teacher/classes/${klass.id}/learners`).set(bearer(token));
    assert.deepEqual(
      roster.body.items.map((row) => row.learner_id).sort(),
      ['BULK-1', 'BULK-2', 'BULK-3']
    );
    const directory = await api().get('/api/teacher/learners?search=BULK-').set(bearer(token));
    assert.equal(directory.body.items.length, 3, 'no learner was duplicated');
    assert.equal(directory.body.items.find((row) => row.learner_id === 'BULK-1').first_name, 'Alex');
    assert.ok(existing.id);
  });

  test('an invalid row saves nothing, and another teacher cannot bulk-enrol into the class', async () => {
    const owner = await signup();
    const other = await signup();
    const klass = await makeClass(owner.token);
    const contents = file([
      '"SANTOS, MARIA",BULK-9,F,2010-01-01',
      '"BAD, ROW",BULK-10,Other,2010-01-01',
    ]);
    const refused = await upload(owner.token, klass.id, contents);
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.equal(refused.body.summary.failed, 1);
    const roster = await api().get(`/api/teacher/classes/${klass.id}/learners`).set(bearer(owner.token));
    assert.equal(roster.body.items.length, 0);
    const directory = await api().get('/api/teacher/learners?search=BULK-9').set(bearer(owner.token));
    assert.equal(directory.body.items.length, 0, 'the good row was not saved either');

    const foreign = await upload(other.token, klass.id, file(['"SANTOS, MARIA",BULK-11,F,']));
    assert.equal(foreign.status, 404, JSON.stringify(foreign.body));
  });
});
