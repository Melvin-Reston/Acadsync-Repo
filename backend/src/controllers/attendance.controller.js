// Attendance: the daily roll sheet for the teacher's own classes and the QR
// check-in. Every query is scoped to the signed-in teacher (req.teacher.id);
// an id from the request can never reach another teacher's rows.
//
// A QR code holds the learner's school learner ID, for example
// "acadsync:STU-2026-1048". The code itself is not a secret — the learner ID
// is already shown on the roster — it only says who the learner is. A scan
// never marks attendance by itself: the lookup shows the learner's card first
// and the teacher confirms, and the check-in only ever marks the selected
// class and date.
const db = require('../db');
const { badRequest, notFound } = require('../utils/httpError');
const { sendCsv } = require('../utils/csv');
const { manilaParts, formatTime, findClass, findLearner, teacherSchoolId } = require('./classes.controller');

const STATUSES = ['present', 'late', 'absent', 'excused'];
const STATUS_LABEL = { present: 'Present', late: 'Late', absent: 'Absent', excused: 'Excused' };

// The learner ID inside a scanned code. Accepts the full QR payload
// ("acadsync:STU-2026-1048") and a bare learner ID ("STU-2026-1048").
function learnerIdFromCode(code) {
  const trimmed = String(code || '').trim();
  const prefix = 'acadsync:';
  return trimmed.toLowerCase().startsWith(prefix) ? trimmed.slice(prefix.length).trim() : trimmed;
}

// A date must be a real day and never in the future (in the school's timezone).
function assertNotFuture(date) {
  if (date > manilaParts().date) {
    throw badRequest('You cannot take attendance for a future date.', {
      errors: { date: 'Choose today or an earlier date.' },
    });
  }
}

// The saved mark for one learner on one date, or null when they are unmarked.
async function findMark(client, classId, learnerId, date) {
  const result = await client.query(
    `SELECT id, status, time_in::text AS time_in, method, created_at, updated_at
       FROM attendance WHERE class_id = $1 AND learner_id = $2 AND date = $3`,
    [classId, learnerId, date]
  );
  return result.rows[0] || null;
}

// ---------- The roll ----------

// GET /api/teacher/attendance?class_id=&date=  (the roll for one class and date;
// add format=csv to download the day sheet instead). Learners are arranged
// Male first, then Female, alphabetical inside each group — the arrangement
// every learner list in the app follows (Batch 13 fix 31).
async function getRoll(req, res) {
  const { class_id, date, format } = req.valid.query;
  const day = date || manilaParts().date;
  assertNotFuture(day);
  const klass = await findClass(class_id, req.teacher.id);

  // The first day in the class only limits the roll for a transferee-in:
  // enrolled_on for everyone else is the day the learner was added in
  // AcadSync, not the day they joined the class, so using it as a start
  // would hide the whole roster on any date before that day and block
  // the teacher's own earlier records. The last day still limits
  // everyone: a learner who transferred out is gone after that day.
  const learners = await db.query(
    `SELECT l.id, l.first_name, l.middle_name, l.last_name, l.learner_id, l.sex,
            a.status, a.time_in::text AS time_in, a.method,
            a.updated_at AS marked_at
       FROM class_learners cl
       JOIN learners l ON l.id = cl.learner_id
       LEFT JOIN attendance a
         ON a.class_id = cl.class_id AND a.learner_id = cl.learner_id AND a.date = $2
      WHERE cl.class_id = $1
        AND (NOT COALESCE(cl.transfer_in, false) OR COALESCE(cl.enrolled_on, cl.enrolled_at::date) <= $2)
        AND (cl.transferred_out_on IS NULL OR cl.transferred_out_on >= $2)
      ORDER BY CASE WHEN l.sex = 'Male' THEN 0 ELSE 1 END, l.last_name, l.first_name, l.middle_name, l.id`,
    [class_id, day]
  );

  const rows = learners.rows.map((row) => ({
    id: row.id,
    first_name: row.first_name,
    middle_name: row.middle_name,
    last_name: row.last_name,
    learner_id: row.learner_id,
    sex: row.sex,
    mark: row.status
      ? { status: row.status, time_in: row.time_in ? row.time_in.slice(0, 5) : null, method: row.method }
      : null,
  }));

  if (format === 'csv') {
    sendCsv(
      res,
      `attendance-${klass.subject_name.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}-${klass.section_name.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}-${day}.csv`,
      [
        { header: 'Learner ID', value: (row) => row.learner_id },
        { header: 'Last name', value: (row) => row.last_name },
        { header: 'First name', value: (row) => row.first_name },
        { header: 'Sex', value: (row) => row.sex },
        { header: 'Status', value: (row) => (row.mark ? STATUS_LABEL[row.mark.status] : 'Not marked') },
        { header: 'Time in', value: (row) => (row.mark && row.mark.time_in ? formatTime(row.mark.time_in) : '') },
        { header: 'Method', value: (row) => (row.mark ? (row.mark.method === 'qr' ? 'QR' : 'Manual') : '') },
      ],
      rows
    );
    return;
  }

  const marked = rows.filter((row) => row.mark).length;
  const savedAt = await db.query(
    'SELECT MAX(updated_at) AS saved_at FROM attendance WHERE class_id = $1 AND date = $2',
    [class_id, day]
  );
  res.json({
    class: klass,
    date: day,
    saved: marked > 0,
    saved_at: savedAt.rows[0].saved_at,
    learners: rows,
  });
}

// ---------- School Form 2 (Batch 8) ----------

const SF2_WEEKDAYS = ['', 'M', 'T', 'W', 'TH', 'F', '']; // index by getUTCDay(): 1 Mon .. 5 Fri
const SF2_MONTHS = [
  'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
  'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER',
];

// ---------- The school calendar, shared by SF2 and the attendance import ----------

// The teacher's first/last day of classes and the holidays they entered.
// A date is a school day when it is a Monday–Friday inside the first/last
// day of its own school year (June–April) and not a holiday. The stored
// first/last day belong to the current school year, so they only narrow a
// month of that same year: a past year's month must not be emptied by this
// year's opening date (fix 13). A holiday is a date, so it narrows any year.
function schoolYearOf(dateText) {
  const [y, m] = dateText.split('-').map(Number);
  return m >= 6 ? y : y - 1;
}

async function loadSchoolCalendar(client, teacherId) {
  const teacher = await client.query(
    `SELECT classes_start_date::text AS classes_start_date, classes_end_date::text AS classes_end_date
       FROM teachers WHERE id = $1`,
    [teacherId]
  );
  const holidays = await client.query(
    'SELECT date::text AS date, name FROM teacher_holidays WHERE teacher_id = $1 ORDER BY date',
    [teacherId]
  );
  const row = teacher.rows[0] || {};
  return {
    classes_start_date: row.classes_start_date || null,
    classes_end_date: row.classes_end_date || null,
    holidays: new Map(holidays.rows.map((holiday) => [holiday.date, holiday.name])),
  };
}

function isSchoolDay(dateText, calendar) {
  const date = new Date(`${dateText}T00:00:00Z`);
  const weekday = date.getUTCDay();
  if (weekday < 1 || weekday > 5) return false;
  if (
    calendar.classes_start_date &&
    schoolYearOf(calendar.classes_start_date) === schoolYearOf(dateText) &&
    dateText < calendar.classes_start_date
  ) {
    return false;
  }
  if (
    calendar.classes_end_date &&
    schoolYearOf(calendar.classes_end_date) === schoolYearOf(dateText) &&
    dateText > calendar.classes_end_date
  ) {
    return false;
  }
  if (calendar.holidays.has(dateText)) return false;
  return true;
}

function schoolDaysOfMonth(month, calendar) {
  const [year, monthNumber] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const days = [];
  for (let day = 1; day <= daysInMonth; day += 1) {
    const dateText = `${month}-${String(day).padStart(2, '0')}`;
    if (isSchoolDay(dateText, calendar)) days.push(dateText);
  }
  return days;
}

// GET /api/teacher/attendance/sf2?class_id=&month=YYYY-MM
// The month's daily attendance for one class, in School Form 2 shape: one
// column per school day (a Monday–Friday day inside the teacher's first
// and last day of classes that is not a holiday they entered), X = Absent,
// L = Late, E = Excused, blank = Present. Marks come only from the saved
// daily roll — never invented. A TOTAL row's day cell is null (blank) for
// a day after today, and the footer summary counts only school days up to
// today: totals are never computed for dates that have not happened yet.
// "Today" is the current date in the school timezone (APP_TIMEZONE,
// Asia/Manila by default), worked out here on the server. A day after today
// has no value and counts in neither total. A day today or earlier with no
// saved row for the learner marks X and counts absent — that covers days
// when no roll was saved at all and learners missing from a saved roll. A
// saved row marks as saved: Present and Late count as present (Late keeps
// its L letter), Absent marks X, Excused stays separate and counts in
// neither total. Learners are Male first, then Female, each group
// alphabetical by last name, numbered continuously. The footer summary
// follows the form's own formulas; figures the system cannot know
// (enrolment as of the 1st Friday, late enrolment, dropped out,
// transferred) are left to handwriting and are not invented here.
async function getSf2(req, res) {
  const { class_id, month } = req.valid.query;
  const klass = await findClass(class_id, req.teacher.id);
  const [year, monthNumber] = month.split('-').map(Number);

  // The school details the teacher entered for the DepEd forms, plus the
  // school calendar (first/last day of classes) from the dashboard.
  const teacher = await db.query(
    `SELECT t.first_name, t.last_name, t.region, t.division, t.deped_school_id,
            t.school_head_name, s.name AS school_name,
            t.classes_start_date::text AS classes_start_date,
            t.classes_end_date::text AS classes_end_date
       FROM teachers t JOIN schools s ON s.id = t.school_id WHERE t.id = $1`,
    [req.teacher.id]
  );
  const calendar = teacher.rows[0] || {};
  const holidays = await db.query(
    'SELECT date::text AS date, name FROM teacher_holidays WHERE teacher_id = $1 ORDER BY date',
    [req.teacher.id]
  );
  const holidayByDate = new Map(holidays.rows.map((row) => [row.date, row.name]));

  // Monday–Friday days of the month only (UTC dates, so no timezone shifts).
  // A weekday is a school day only when classes have opened, have not
  // ended, and the day is not a holiday the teacher entered. Days that are
  // not school days get no column, no mark, and count in nothing — the
  // same treatment weekends already get. When the calendar dates are
  // unset, every weekday counts, exactly as before.
  const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const weekdays = [];
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = new Date(Date.UTC(year, monthNumber - 1, day));
    const weekday = date.getUTCDay();
    if (weekday >= 1 && weekday <= 5) {
      weekdays.push({
        date: `${month}-${String(day).padStart(2, '0')}`,
        day,
        weekday: SF2_WEEKDAYS[weekday],
      });
    }
  }
  const schoolCalendar = {
    classes_start_date: calendar.classes_start_date,
    classes_end_date: calendar.classes_end_date,
    holidays: holidayByDate,
  };
  const days = weekdays.filter((day) => isSchoolDay(day.date, schoolCalendar));
  // Weekdays that are not school days, for the preview note: the reason a
  // day is out, and the holiday name when one was entered.
  const nonSchoolDays = weekdays
    .filter((day) => !isSchoolDay(day.date, schoolCalendar))
    .map((day) => ({
      date: day.date,
      day: day.day,
      weekday: day.weekday,
      reason: holidayByDate.has(day.date)
        ? 'holiday'
        : day.date < (calendar.classes_start_date || '')
          ? 'before_first_day'
          : 'after_last_day',
      name: holidayByDate.get(day.date) || null,
    }));

  // Male first, then Female, each group alphabetical by last name — the
  // DepEd form's order, with one continuous numbering across both groups.
  // Only enrolments whose window overlaps this month appear: a
  // transferee-in is not on the form before their first day, and one
  // who leaves is still on it for the month they left. The window is
  // the first day (enrolled_on, falling back to the enrolment row's
  // date) for a transferee-in only — for everyone else enrolled_on is
  // the day they were added in AcadSync, not the day they joined the
  // class, so it must not keep them off earlier months — through the
  // last day (transferred_out_on, when marked).
  const monthStart = `${month}-01`;
  const monthEnd = `${month}-${String(daysInMonth).padStart(2, '0')}`;
  const learners = await db.query(
    `SELECT l.id, l.first_name, l.middle_name, l.last_name, l.learner_id, l.sex,
            cl.transfer_in, cl.enrolled_on::text AS enrolled_on,
            cl.enrolled_at::date AS enrolled_at_date,
            cl.transferred_out_on::text AS transferred_out_on,
            cl.previous_school, cl.transfer_to_school
       FROM class_learners cl JOIN learners l ON l.id = cl.learner_id
      WHERE cl.class_id = $1
        AND (NOT COALESCE(cl.transfer_in, false) OR COALESCE(cl.enrolled_on, cl.enrolled_at::date) <= $2)
        AND (cl.transferred_out_on IS NULL OR cl.transferred_out_on >= $3)
      ORDER BY CASE WHEN l.sex = 'Male' THEN 0 ELSE 1 END, l.last_name, l.first_name, l.middle_name, l.id`,
    [class_id, monthEnd, monthStart]
  );

  const nextMonth = monthNumber === 12
    ? `${year + 1}-01-01`
    : `${year}-${String(monthNumber + 1).padStart(2, '0')}-01`;
  const marks = await db.query(
    `SELECT learner_id, date::text AS date, status FROM attendance
      WHERE class_id = $1 AND date >= $2 AND date < $3`,
    [class_id, `${month}-01`, nextMonth]
  );
  const byLearner = new Map();
  const schoolDays = new Set(days.map((day) => day.date));
  for (const row of marks.rows) {
    // A roll saved on a day that is not a school day — a weekend, before
    // classes open, after they end, or a holiday — stays out of the
    // marks and the totals entirely.
    if (!schoolDays.has(row.date)) continue;
    if (!byLearner.has(row.learner_id)) byLearner.set(row.learner_id, {});
    byLearner.get(row.learner_id)[row.date] = row.status;
  }

  // Marks come only from the saved daily roll. Days after today (in the
  // school's timezone) stay out of the marks entirely: no value, and they
  // count in neither total. Days outside the learner's enrolment window
  // — before a transferee-in's first day in this class, or after their
  // last day — are treated the same way: no value, neither total, and
  // they break a run of consecutive absences. For everyone else there
  // is no first-day limit, for the same reason as the roll above. A day
  // today or earlier, inside the window, with no saved row for the
  // learner marks X — no roll saved, or the learner missing from a
  // saved roll, both mean absent on the form.
  const today = manilaParts().date;
  const enrolmentStart = (learner) => {
    if (!learner.transfer_in) return null;
    if (learner.enrolled_on) return learner.enrolled_on;
    const at = learner.enrolled_at_date;
    return at instanceof Date ? at.toISOString().slice(0, 10) : String(at).slice(0, 10);
  };
  const rows = learners.rows.map((learner) => {
    const saved = byLearner.get(learner.id) || {};
    const marks = {};
    let present = 0;
    let absent = 0;
    const startOn = enrolmentStart(learner);
    const endOn = learner.transferred_out_on || null;
    // The REMARKS cell: the school name when the learner transferred in
    // during this month, else the school transferred to when they left
    // during this month, else nothing — the form's own instruction.
    const remark = learner.transfer_in && learner.enrolled_on && learner.enrolled_on >= monthStart && learner.enrolled_on <= monthEnd
      ? learner.previous_school || null
      : endOn && endOn >= monthStart && endOn <= monthEnd
        ? learner.transfer_to_school || null
        : null;
    for (const day of days) {
      if (day.date > today) continue;
      if (startOn && day.date < startOn) continue;
      if (endOn && day.date > endOn) continue;
      const status = saved[day.date];
      if (status === 'present' || status === 'late') {
        marks[day.date] = status;
        present += 1;
      } else if (status === 'excused') {
        marks[day.date] = 'excused';
      } else {
        marks[day.date] = 'absent';
        absent += 1;
      }
    }
    return {
      id: learner.id,
      first_name: learner.first_name,
      middle_name: learner.middle_name,
      last_name: learner.last_name,
      learner_id: learner.learner_id,
      sex: learner.sex,
      transfer_in: learner.transfer_in,
      enrolled_on: learner.enrolled_on,
      transferred_out_on: learner.transferred_out_on,
      previous_school: learner.previous_school,
      transfer_to_school: learner.transfer_to_school,
      remark,
      marks,
      totals: { present, absent },
    };
  });

  // A TOTAL row for a list of learners: a day cell counts the learners
  // with a saved Present or Late mark that day; an unmarked past day is X
  // and counts nobody. A day after today is not computed at all: its cell
  // is null so the form shows it blank, never 0. The month totals sum
  // only the computed days. The Combined TOTAL Per Day row covers all
  // learners; each gender row covers only its own group.
  const totalsFor = (list) => {
    const presentByDay = {};
    for (const day of days) {
      presentByDay[day.date] = day.date > today
        ? null
        : list.filter((row) => row.marks[day.date] === 'present' || row.marks[day.date] === 'late').length;
    }
    return {
      present_by_day: presentByDay,
      totals: {
        present: Object.values(presentByDay).reduce((sum, count) => sum + (count ?? 0), 0),
        absent: list.reduce((sum, row) => sum + row.totals.absent, 0),
      },
    };
  };
  const males = rows.filter((row) => row.sex === 'Male');
  const females = rows.filter((row) => row.sex === 'Female');
  // A gender with no learners has no total row: null, never an empty one.
  const totalsByGender = {
    male: males.length === 0 ? null : totalsFor(males),
    female: females.length === 0 ? null : totalsFor(females),
  };
  const combined = totalsFor(rows);

  // The footer summary table, per the form's Guidelines formulas.
  // Average Daily Attendance = total present-days / number of school days
  // so far in the month: days after today are never counted, so a
  // mid-month form is not dragged down by dates that have not happened.
  // Percentage of Attendance = Average Daily Attendance / Registered
  // Learners x 100. Both to one decimal. A learner counts toward the
  // 5-consecutive-days figure once when 5 or more school-day columns in
  // a row are X in a row (weekends are not columns, so Friday-to-Monday
  // runs are consecutive). A null percentage means there is nothing to
  // divide by, and the form leaves it blank.
  const elapsedDays = days.filter((day) => day.date <= today);
  const round1 = (value) => Math.round(value * 10) / 10;
  const summarize = (list) => {
    const registered = list.length;
    const totalPresent = list.reduce((sum, row) => sum + row.totals.present, 0);
    const average = elapsedDays.length === 0 ? 0 : totalPresent / elapsedDays.length;
    let absentFiveDays = 0;
    for (const row of list) {
      let run = 0;
      let hit = false;
      for (const day of elapsedDays) {
        if (row.marks[day.date] === 'absent') {
          run += 1;
          if (run >= 5) hit = true;
        } else {
          run = 0;
        }
      }
      if (hit) absentFiveDays += 1;
    }
    // Transferred counts are known from the enrolment windows: a
    // transferee-in counts in the month of their first day, a
    // transferred-out learner in the month of their last day. The
    // other footer rows the system cannot know (1st-Friday enrolment,
    // late enrolment, dropped out, percentage of enrolment) stay blank
    // for handwriting in the frontend, as before.
    const inMonth = (date) => date !== null && date !== undefined && date >= monthStart && date <= monthEnd;
    return {
      registered,
      average_daily_attendance: round1(average),
      percentage_of_attendance: registered === 0 ? null : round1((average / registered) * 100),
      absent_five_days: absentFiveDays,
      transferred_in: list.filter((row) => row.transfer_in && inMonth(row.enrolled_on)).length,
      transferred_out: list.filter((row) => inMonth(row.transferred_out_on)).length,
    };
  };
  const summary = {
    days_of_classes: elapsedDays.length,
    male: summarize(males),
    female: summarize(females),
    total: summarize(rows),
  };

  const school = teacher.rows[0] || {};
  res.json({
    class: klass,
    month,
    month_label: SF2_MONTHS[monthNumber - 1],
    school_year: String(klass.academic_year || '').replace('-', ' - '),
    adviser_name: school.first_name ? `${school.first_name} ${school.last_name}` : null,
    school: {
      name: school.school_name || null,
      region: school.region || null,
      division: school.division || null,
      deped_school_id: school.deped_school_id || null,
      school_head_name: school.school_head_name || null,
    },
    days,
    non_school_days: nonSchoolDays,
    learners: rows,
    combined,
    totals_by_gender: totalsByGender,
    summary,
  });
}

// POST /api/teacher/attendance  { class_id, date, marks: [{ learner_id, status, method?, time_in? }] }
// Saves the whole roll for one class and date in one transaction. Re-saving an
// existing date replaces it. A learner's time-in is kept when their status did
// not change (re-saving must not move the time they arrived); a new present or
// late mark is stamped with the time it was tapped, or with the current Manila
// time when none was sent. Absent and excused never have a time-in.
async function saveRoll(req, res) {
  const { class_id, date, marks } = req.valid.body;
  assertNotFuture(date);
  const klass = await findClass(class_id, req.teacher.id);

  // Every learner in the roll must be enrolled in this class.
  const enrolled = await db.query('SELECT learner_id FROM class_learners WHERE class_id = $1', [class_id]);
  const enrolledIds = new Set(enrolled.rows.map((row) => row.learner_id));
  for (const mark of marks) {
    if (!enrolledIds.has(mark.learner_id)) {
      throw badRequest('One of the learners is not enrolled in this class.', {
        errors: { marks: 'Every learner in the roll must be enrolled in this class.' },
      });
    }
  }
  // The same learner twice in one roll is a mistake, not two marks.
  if (new Set(marks.map((mark) => mark.learner_id)).size !== marks.length) {
    throw badRequest('A learner appears twice in the roll.', { errors: { marks: 'List each learner once.' } });
  }

  const now = manilaParts().time;
  await db.withTransaction(async (client) => {
    const existing = await client.query(
      'SELECT learner_id, status, time_in::text AS time_in, method FROM attendance WHERE class_id = $1 AND date = $2',
      [class_id, date]
    );
    const byLearner = new Map(existing.rows.map((row) => [row.learner_id, row]));

    await client.query('DELETE FROM attendance WHERE class_id = $1 AND date = $2', [class_id, date]);
    for (const mark of marks) {
      const previous = byLearner.get(mark.learner_id);
      let timeIn = null;
      if (mark.status === 'present' || mark.status === 'late') {
        // Same status as before: keep the time they arrived.
        // New or changed status: the time it was tapped, or now.
        timeIn = previous && previous.status === mark.status && previous.time_in
          ? previous.time_in.slice(0, 5)
          : mark.time_in || now;
      }
      await client.query(
        `INSERT INTO attendance (teacher_id, class_id, learner_id, date, status, time_in, method)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [req.teacher.id, class_id, mark.learner_id, date, mark.status, timeIn, mark.method || 'manual']
      );
    }
  });

  res.json({ message: 'Attendance saved.', class_id, date, saved: marks.length });
}

// ---------- QR check-in ----------

// GET /api/teacher/attendance/lookup?class_id=&date=&code=
// Resolves a scanned code (or a typed student ID) to the learner, for the
// detail card the teacher confirms before anything is marked. This only reads.
async function lookupLearner(req, res) {
  const { class_id, date, code } = req.valid.query;
  const day = date || manilaParts().date;
  assertNotFuture(day);
  const klass = await findClass(class_id, req.teacher.id);

  const learnerId = learnerIdFromCode(code);
  // Learners belong to the school: any teacher of the school can look the
  // learner up, and a learner of another school is never found here.
  const schoolId = await teacherSchoolId(req.teacher.id);
  const found = await db.query(
    'SELECT id, first_name, middle_name, last_name, learner_id, sex FROM learners WHERE school_id = $1 AND learner_id = $2',
    [schoolId, learnerId]
  );
  if (found.rowCount === 0) throw notFound(`No learner with the ID ${learnerId}.`);

  const learner = found.rows[0];
  const enrolled = await db.query(
    'SELECT 1 FROM class_learners WHERE class_id = $1 AND learner_id = $2',
    [class_id, learner.id]
  );
  if (enrolled.rowCount === 0) {
    throw notFound(`${learner.first_name} ${learner.last_name} is not enrolled in ${klass.subject_name} · ${klass.section_name}.`);
  }

  const mark = await findMark(db, class_id, learner.id, day);
  res.json({
    learner,
    class: { id: klass.id, subject_name: klass.subject_name, grade_level: klass.grade_level, section_name: klass.section_name },
    date: day,
    mark: mark
      ? { status: mark.status, time_in: mark.time_in ? mark.time_in.slice(0, 5) : null, method: mark.method }
      : null,
  });
}

// POST /api/teacher/attendance/check-in  { class_id, date, learner_id }
// Confirms a QR check-in: marks the learner Present via QR and stamps the
// time-in. A learner already checked in by QR today keeps their first time-in.
async function checkIn(req, res) {
  const { class_id, date, learner_id } = req.valid.body;
  assertNotFuture(date);
  const klass = await findClass(class_id, req.teacher.id);
  const learner = await findLearner(learner_id, req.teacher.id);

  const enrolled = await db.query(
    `SELECT transfer_in, COALESCE(enrolled_on, enrolled_at::date)::text AS start_on,
            transferred_out_on::text AS end_on
       FROM class_learners WHERE class_id = $1 AND learner_id = $2`,
    [class_id, learner.id]
  );
  if (enrolled.rowCount === 0) {
    throw notFound(`${learner.first_name} ${learner.last_name} is not enrolled in ${klass.subject_name} · ${klass.section_name}.`);
  }
  const window = enrolled.rows[0];
  // The first day limits a QR check-in only for a transferee-in; for
  // everyone else enrolled_on is the day they were added in AcadSync.
  if ((window.transfer_in && date < window.start_on) || (window.end_on && date > window.end_on)) {
    throw notFound(`${learner.first_name} ${learner.last_name} is not enrolled in ${klass.subject_name} · ${klass.section_name} on that date.`);
  }

  const now = manilaParts().time;
  const saved = await db.withTransaction(async (client) => {
    const existing = await findMark(client, class_id, learner.id, date);
    if (existing && existing.status === 'present' && existing.method === 'qr') {
      return { mark: existing, already: true };
    }
    const inserted = await client.query(
      `INSERT INTO attendance (teacher_id, class_id, learner_id, date, status, time_in, method)
       VALUES ($1, $2, $3, $4, 'present', $5, 'qr')
       ON CONFLICT (class_id, learner_id, date)
       DO UPDATE SET status = 'present', time_in = $5, method = 'qr', updated_at = NOW()
       RETURNING status, time_in::text AS time_in, method`,
      [req.teacher.id, class_id, learner.id, date, now]
    );
    return { mark: inserted.rows[0], already: false };
  });

  res.json({
    message: saved.already
      ? `${learner.first_name} ${learner.last_name} is already checked in.`
      : `${learner.first_name} ${learner.last_name} checked in.`,
    learner,
    already_checked_in: saved.already,
    mark: {
      status: saved.mark.status,
      time_in: saved.mark.time_in ? saved.mark.time_in.slice(0, 5) : null,
      method: saved.mark.method,
    },
  });
}

// ---------- Attendance upload (Batch 8 fix 15) ----------

// GET /api/teacher/attendance/import-template?class_id=&month=YYYY-MM
// A blank grid for one month: the enrolled learners, one column per school
// day of that month (the same days SF2 shows), empty cells to fill with
// P, L, A or E. The month only shapes the template; an upload may carry
// date columns from several months at once.
async function downloadImportTemplate(req, res) {
  const { class_id, month } = req.valid.query;
  const klass = await findClass(class_id, req.teacher.id);
  const learners = await db.query(
    `SELECT l.id, l.first_name, l.middle_name, l.last_name, l.learner_id
       FROM class_learners cl JOIN learners l ON l.id = cl.learner_id
      WHERE cl.class_id = $1
      ORDER BY CASE WHEN l.sex = 'Male' THEN 0 ELSE 1 END, l.last_name, l.first_name, l.middle_name, l.id`,
    [class_id]
  );
  const calendar = await loadSchoolCalendar(db, req.teacher.id);
  const days = schoolDaysOfMonth(month, calendar);
  const columns = [
    { header: 'Learner ID', value: (row) => row.learner_id },
    { header: 'Student Name', value: (row) => `${row.last_name}, ${row.first_name}${row.middle_name ? ` ${row.middle_name}` : ''}` },
    ...days.map((date) => ({ header: date, value: () => '' })),
  ];
  sendCsv(
    res,
    `attendance-template-${klass.subject_name.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}-${klass.section_name.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}-${month}.csv`,
    columns,
    learners.rows
  );
}

// POST /api/teacher/attendance/import  { class_id, records: [{ learner_id, date, status }] }
// Fills in attendance from an earlier record book (a teacher who joined
// AcadSync months after classes started). Marks are stored exactly like a
// saved roll — method 'manual', no time-in, since a paper record has none —
// so SF2, the Report Card and the roll read them the same way. Nothing
// already saved is overwritten: a date that already has a mark is skipped
// and reported, so an upload can never clobber rolls tapped in AcadSync.
// Marks on a day that is not a school day (weekend, holiday, outside the
// first/last day of classes) and dates after today are skipped the same
// way. Every skip is listed in the response with its reason; the valid
// marks still import. An identical upload arriving while another is still
// running reports its marks as already saved instead of failing with a
// conflict. A mark before the first day is skipped only for a
// transferee-in: for everyone else the first day in AcadSync is the day
// the learner was added, and the whole point of this upload is records
// from before that day.
async function importAttendance(req, res) {
  const { class_id, records } = req.valid.body;
  await findClass(class_id, req.teacher.id);

  const enrolled = await db.query(
    `SELECT learner_id, transfer_in,
            COALESCE(enrolled_on, enrolled_at::date)::text AS start_on,
            transferred_out_on::text AS end_on
       FROM class_learners WHERE class_id = $1`,
    [class_id]
  );
  const windows = new Map(enrolled.rows.map((row) => [row.learner_id, row]));
  const enrolledIds = new Set(enrolled.rows.map((row) => row.learner_id));
  const today = manilaParts().date;
  const calendar = await loadSchoolCalendar(db, req.teacher.id);

  const dates = [...new Set(records.map((record) => record.date))];
  const existing = await db.query(
    'SELECT learner_id, date::text AS date FROM attendance WHERE class_id = $1 AND date = ANY($2::date[])',
    [class_id, dates]
  );
  const existingKeys = new Set(existing.rows.map((row) => `${row.learner_id}|${row.date}`));

  const skipped = [];
  const seen = new Set();
  const toInsert = [];
  for (const record of records) {
    const key = `${record.learner_id}|${record.date}`;
    if (!enrolledIds.has(record.learner_id)) {
      skipped.push({ ...record, reason: 'not_enrolled' });
      continue;
    }
    const window = windows.get(record.learner_id);
    if ((window.transfer_in && record.date < window.start_on) || (window.end_on && record.date > window.end_on)) {
      skipped.push({ ...record, reason: 'outside_enrolment' });
      continue;
    }
    if (seen.has(key)) {
      skipped.push({ ...record, reason: 'duplicate_in_file' });
      continue;
    }
    seen.add(key);
    if (record.date > today) {
      skipped.push({ ...record, reason: 'future_date' });
      continue;
    }
    if (!isSchoolDay(record.date, calendar)) {
      skipped.push({ ...record, reason: 'not_a_school_day' });
      continue;
    }
    if (existingKeys.has(key)) {
      skipped.push({ ...record, reason: 'already_saved' });
      continue;
    }
    toInsert.push(record);
  }

  // The insert is the last line of defence against a second, identical
  // upload arriving while the first is still running (a double submit,
  // two tabs, or a retry on a slow connection): the pre-check above can
  // only see rows that are already committed, so the second request can
  // pass it and then hit the UNIQUE (class_id, learner_id, date) on the
  // same mark. ON CONFLICT DO NOTHING turns that into the same
  // already_saved skip the re-upload path reports, instead of failing
  // the whole upload with a 409 — and the saved mark is never overwritten.
  let imported = 0;
  await db.withTransaction(async (client) => {
    for (const record of toInsert) {
      const inserted = await client.query(
        `INSERT INTO attendance (teacher_id, class_id, learner_id, date, status, time_in, method)
         VALUES ($1, $2, $3, $4, $5, NULL, 'manual')
         ON CONFLICT (class_id, learner_id, date) DO NOTHING`,
        [req.teacher.id, class_id, record.learner_id, record.date, record.status]
      );
      if (inserted.rowCount > 0) {
        imported += 1;
      } else {
        skipped.push({ ...record, reason: 'already_saved' });
      }
    }
  });

  res.json({
    message: `${imported} mark${imported === 1 ? '' : 's'} uploaded.${skipped.length ? ` ${skipped.length} skipped.` : ''}`,
    class_id,
    imported,
    skipped,
  });
}

module.exports = {
  learnerIdFromCode,
  getRoll,
  getSf2,
  saveRoll,
  lookupLearner,
  checkIn,
  downloadImportTemplate,
  importAttendance,
};
