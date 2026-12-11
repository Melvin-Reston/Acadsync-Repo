// Input rules for every request. Each schema trims text and reports a clear message per field.
const { z } = require('zod');
const { passwordProblem } = require('../utils/passwords');
const { isSeniorHigh } = require('../utils/strands');

// A senior high strand: empty or missing means no strand. Grades 11 and 12
// must have one; Grades 7 to 10 must not. The code is checked against the
// school's offered strands in the controller — a school can offer its own
// strands beyond the DepEd seven, so the schema only checks the shape.
const strand = z.preprocess(
  (value) => (value === '' || value === null ? undefined : value),
  z.string().trim().regex(/^[A-Z0-9_]{1,20}$/, 'Choose a strand.').optional(),
);

// ---------- Small reusable pieces ----------
const text = (label, max = 120) =>
  z
    .string({ error: `${label} is required.` })
    .trim()
    .min(1, `${label} is required.`)
    .max(max, `${label} must be ${max} characters or fewer.`);

const optionalText = (label, max = 200) =>
  z.string().trim().max(max, `${label} must be ${max} characters or fewer.`).optional().default('');

const email = z
  .string({ error: 'Email is required.' })
  .trim()
  .toLowerCase()
  .min(1, 'Email is required.')
  .max(254, 'Email is too long.')
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Enter a valid email address.');

// Philippine mobile number: 09XXXXXXXXX, 9XXXXXXXXX or +639XXXXXXXXX
const mobile = z
  .string({ error: 'Mobile number is required.' })
  .trim()
  .transform((value) => value.replace(/[\s-]/g, ''))
  .pipe(z.string().regex(/^(\+63|0)?9\d{9}$/, 'Enter a valid mobile number, for example 09171234567.'));

const username = z
  .string({ error: 'Username is required.' })
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9._-]{3,30}$/, 'Use 3 to 30 letters, numbers, dots, dashes or underscores.');

const password = z.string({ error: 'Password is required.' }).superRefine((value, ctx) => {
  const problem = passwordProblem(value);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
});

const id = z.coerce.number({ error: 'Invalid id.' }).int('Invalid id.').positive('Invalid id.');

const page = z.coerce.number().int().min(1).optional().default(1);
const pageSize = z.coerce.number().int().min(1).max(100).optional().default(10);
const search = z.string().trim().max(100).optional().default('');
const optionalId = z.preprocess((value) => (value === '' ? undefined : value), id.optional());
// True for a real calendar date written as YYYY-MM-DD (so 2026-02-31 is refused).
function isRealDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
const optionalDate = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().refine(isRealDate, 'Use a real date in the format YYYY-MM-DD.').optional()
);

// A required real calendar date, YYYY-MM-DD.
const dateString = z
  .string({ error: 'Date is required.' })
  .refine(isRealDate, 'Use a real date in the format YYYY-MM-DD.');

// ---------- Auth ----------
const loginSchema = z.object({
  email,
  password: z.string({ error: 'Password is required.' }).min(1, 'Password is required.').max(200),
});

const forgotPasswordSchema = z.object({ email });

const resetPasswordSchema = z.object({
  token: z.string({ error: 'Reset link is not valid.' }).min(20, 'Reset link is not valid.').max(200),
  new_password: password,
});

const changePasswordSchema = z.object({
  current_password: z.string({ error: 'Current password is required.' }).min(1, 'Current password is required.'),
  new_password: password,
});

const profileSchema = z.object({ full_name: text('Full name', 100), email });

// ---------- Admin account (managed by the Super User) ----------
const adminAccountSchema = z.object({
  full_name: text('Full name', 100),
  email,
  is_active: z.boolean({ error: 'Choose enabled or disabled.' }),
});

// ---------- Teachers ----------
const teacherCreateSchema = z.object({
  first_name: text('First name', 60),
  last_name: text('Last name', 60),
  email,
  mobile,
  username,
  school_id: id,
  present_address: optionalText('Present address'),
  temporary_password: password,
  // Optional: start a subscription for the new teacher straight away.
  plan_id: optionalId,
  with_trial: z.boolean().optional().default(true),
});

const teacherUpdateSchema = z.object({
  first_name: text('First name', 60),
  last_name: text('Last name', 60),
  email,
  mobile,
  username,
  school_id: id,
  present_address: optionalText('Present address'),
});

const restrictSchema = z.object({ reason: text('Reason', 300).min(5, 'Give a short reason (at least 5 characters).') });

const teacherListSchema = z.object({
  search,
  school_id: optionalId,
  status: z.enum(['', 'active', 'restricted']).optional().default(''),
  page,
  page_size: pageSize,
});

const teacherLoginSchema = z.object({
  login: z.string({ error: 'Username or email is required.' }).trim().toLowerCase().min(1, 'Username or email is required.').max(254),
  password: z.string({ error: 'Password is required.' }).min(1, 'Password is required.').max(200),
  // "Remember this device": a 30-day session instead of the usual 8 hours.
  remember_me: z.boolean().optional().default(false),
});

// ---------- Schools ----------
const schoolSchema = z.object({
  name: text('School name', 150),
  category: z.enum(['Primary', 'Secondary'], { error: 'Choose Primary or Secondary.' }),
  school_type: z.enum(['Public', 'Private'], { error: 'Choose Public or Private.' }),
  city_region: text('City or region', 100),
  principal_contact: optionalText('Principal / contact', 150),
});

const schoolListSchema = z.object({
  search,
  category: z.enum(['', 'Primary', 'Secondary']).optional().default(''),
  school_type: z.enum(['', 'Public', 'Private']).optional().default(''),
  page,
  page_size: pageSize,
});

const schoolMergeSchema = z
  .object({ keep_id: id, remove_id: id })
  .refine((value) => value.keep_id !== value.remove_id, { path: ['remove_id'], message: 'Choose two different schools.' });

// ---------- Activity log ----------
const activityListSchema = z.object({
  search,
  action: z.string().trim().max(60).optional().default(''),
  admin_id: optionalId,
  from: optionalDate,
  to: optionalDate,
  page,
  page_size: pageSize,
});

// ---------- Settings ----------
const academicYearSchema = z.object({
  academic_year: z
    .string({ error: 'Academic year is required.' })
    .trim()
    .regex(/^\d{4}-\d{4}$/, 'Use the format 2026-2027.')
    .refine((value) => Number(value.slice(5)) === Number(value.slice(0, 4)) + 1, 'The second year must be the year after the first.'),
});

const idParamSchema = z.object({ id });

// ---------- Part 2: small reusable pieces ----------
// Money in pesos, sent as 100, "100" or "100.50". Kept as text ("100.50") so no cents are lost.
const money = (label) =>
  z
    .union([z.string(), z.number()], { error: `${label} is required.` })
    .transform((value) => String(value).trim())
    .pipe(z.string().regex(/^\d{1,8}(\.\d{1,2})?$/, `${label} must be an amount like 100 or 100.50.`))
    .transform((value) => Number(value).toFixed(2));

const wholeNumber = (label, min, max) =>
  z.coerce
    .number({ error: `${label} must be a number.` })
    .int(`${label} must be a whole number.`)
    .min(min, `${label} must be ${min} or more.`)
    .max(max, `${label} must be ${max} or less.`);

// Checkboxes arrive as true/false from JSON and as "true"/"false" from an upload form.
const flag = z.preprocess((value) => (value === 'true' ? true : value === 'false' ? false : value), z.boolean().optional().default(false));

const requiredDate = (label) =>
  z.string({ error: `${label} is required.` }).refine(isRealDate, `${label} must be a real date like 2026-11-30.`);

// ---------- Plans & Packages ----------
const planSchema = z
  .object({
    name: text('Plan name', 60),
    price: money('Price'),
    billing_cycle: z.enum(['monthly', 'yearly', 'one_time'], { error: 'Choose a billing cycle.' }),
    duration_months: wholeNumber('Duration', 1, 120).optional().default(1),
    trial_days: wholeNumber('Trial days', 0, 365).optional().default(0),
    features: z.array(text('Feature', 80)).max(20, 'Use 20 features or fewer.').optional().default([]),
    is_popular: z.boolean().optional().default(false),
    sort_order: wholeNumber('Sort order', 0, 9999).optional().default(0),
  })
  .transform((plan) => ({
    ...plan,
    // A monthly plan always lasts 1 month and a yearly plan 12. Only a one-time plan sets its own length.
    duration_months: plan.billing_cycle === 'monthly' ? 1 : plan.billing_cycle === 'yearly' ? 12 : plan.duration_months,
    // A free plan has nothing to try before paying.
    trial_days: Number(plan.price) === 0 ? 0 : plan.trial_days,
  }));

// ---------- Subscriptions ----------
const subscriptionListSchema = z.object({
  search,
  plan_id: optionalId,
  teacher_id: optionalId,
  status: z.enum(['', 'trial', 'active', 'past_due', 'expired', 'cancelled', 'current']).optional().default(''),
  page,
  page_size: pageSize,
});

const subscriptionCreateSchema = z.object({
  teacher_id: id,
  plan_id: id,
  with_trial: z.boolean().optional().default(true),
});

const subscriptionExtendSchema = z.object({ months: wholeNumber('Months', 1, 24) });
const subscriptionCancelSchema = z.object({ reason: optionalText('Reason', 300) });
const subscriptionChangePlanSchema = z.object({ plan_id: id, with_trial: z.boolean().optional().default(false) });

// ---------- Invoices & payments ----------
const invoiceListSchema = z.object({
  search,
  status: z.enum(['', 'unpaid', 'overdue', 'paid', 'void']).optional().default(''),
  teacher_id: optionalId,
  subscription_id: optionalId,
  from: optionalDate,
  to: optionalDate,
  page,
  page_size: pageSize,
});

const invoiceVoidSchema = z.object({ reason: text('Reason', 300).min(5, 'Give a short reason (at least 5 characters).') });

const paymentListSchema = z.object({
  search,
  status: z.enum(['', 'pending', 'confirmed', 'rejected']).optional().default(''),
  source: z.enum(['', 'teacher', 'admin']).optional().default(''),
  from: optionalDate,
  to: optionalDate,
  page,
  page_size: pageSize,
});

// Used when the admin records a payment by hand and when a teacher sends a QR payment.
const paymentSubmitSchema = z.object({
  reference_number: text('Reference number', 60),
  paid_on: optionalDate,
  note: optionalText('Note', 300),
});

const paymentRejectSchema = z.object({ reason: text('Reason', 300).min(5, 'Give a short reason (at least 5 characters).') });

// ---------- Reports ----------
const reportSchema = z
  .object({
    from: optionalDate,
    to: optionalDate,
    format: z.enum(['', 'json', 'csv']).optional().default(''),
  })
  .refine((value) => !value.from || !value.to || value.from <= value.to, { path: ['to'], message: 'The end date must be on or after the start date.' });

// ---------- Announcements ----------
const announcementSchema = z
  .object({
    title: text('Title', 120),
    body: text('Message', 2000),
    audience: z.enum(['all', 'free', 'pro'], { error: 'Choose who sees this.' }),
    starts_on: z.preprocess((value) => (value === '' || value === null ? undefined : value), requiredDate('Start date').optional()),
    ends_on: requiredDate('End date'),
  })
  .refine((value) => !value.starts_on || value.starts_on <= value.ends_on, { path: ['ends_on'], message: 'The end date must be on or after the start date.' });

const announcementListSchema = z.object({
  search,
  status: z.enum(['', 'live', 'scheduled', 'ended']).optional().default(''),
  audience: z.enum(['', 'all', 'free', 'pro']).optional().default(''),
  page,
  page_size: pageSize,
});

// ---------- Teacher Batch 1: public sign-up and the teacher's own profile ----------
// The username is not sent by the browser: the API derives it from the email address.
const teacherRegisterSchema = z.object({
  first_name: text('First name', 60),
  last_name: text('Last name', 60),
  email,
  mobile,
  present_address: optionalText('Present address'),
  school_id: id,
  password,
  terms_accepted: z.boolean({ error: 'Please accept the Terms of Service and Data Privacy Notice.' }).refine((value) => value === true, {
    message: 'Please accept the Terms of Service and Data Privacy Notice.',
  }),
});

// Only these fields may be changed by the teacher. The teaching assignment is read-only here;
// it is changed on its own form (teacherAdviserSchema), and the API refuses it here.
// The school details (region, division, DepEd school ID, school head name)
// are the teacher's own entries for the DepEd print forms; they print blank
// until the teacher fills them in.
const teacherProfileSchema = z.object({
  // A profile update is partial: only the fields sent change. The profile
  // page sends the whole form; an API caller may send just the school
  // details. Absent fields stay as they are.
  first_name: text('First name', 60).optional(),
  last_name: text('Last name', 60).optional(),
  email: email.optional(),
  mobile: mobile.optional(),
  present_address: optionalText('Present address'),
  region: optionalText('Region', 60),
  division: optionalText('Division', 60),
  deped_school_id: optionalText('School ID', 20),
  school_head_name: optionalText('School head', 100),
  // The school calendar for SF2 (Batch 8 fix 10): the first and last day
  // of classes. An empty value clears the date back to unset; the
  // last-day-must-follow-first-day check happens in the controller, which
  // can see the date already stored when only one side is sent.
  classes_start_date: optionalDate,
  classes_end_date: optionalDate,
});

// One holiday on the teacher's school calendar: a real date and a name
// (for example "Independence Day"). One row per date per teacher.
const holidaySchema = z.object({
  date: dateString,
  name: text('Holiday name', 100),
});

const teacherAdviserSchema = z
  .object({
    is_adviser: z.boolean({ error: 'Choose whether you are an adviser.' }),
    advisory_grade: z.preprocess(
      (value) => (value === '' || value === null ? undefined : value),
      wholeNumber('Advisory grade', 7, 12).optional()
    ),
    advisory_section: z.preprocess(
      (value) => (value === '' || value === null ? undefined : value),
      text('Advisory section', 60).optional()
    ),
  })
  .refine((value) => !value.is_adviser || (value.advisory_grade && value.advisory_section), {
    path: ['advisory_section'],
    message: 'Choose an advisory grade and type the advisory section.',
  })
  .transform((value) => ({
    is_adviser: value.is_adviser,
    advisory_grade: value.is_adviser ? value.advisory_grade : null,
    advisory_section: value.is_adviser ? value.advisory_section : null,
  }));

// Choosing a plan for the signed-in teacher.
const teacherSubscriptionSchema = z.object({ plan_id: id });

// ---------- Payment QR code settings ----------
const paymentSettingsSchema = z.object({
  label: optionalText('Label', 40),
  account_name: optionalText('Account name', 120),
  instructions: optionalText('Instructions', 1000),
  remove_qr: flag,
  qr2_label: optionalText('Second QR label', 40),
  qr2_account_name: optionalText('Second QR account name', 120),
  qr2_instructions: optionalText('Second QR instructions', 1000),
  remove_qr2: flag,
});

// ---------- Teacher Batch 2: classes, learners, meetings, schedules ----------
// A time of day written as HH:MM (24-hour clock).
const timeOfDay = (label) =>
  z.string({ error: `${label} is required.` }).regex(/^([01]\d|2[0-3]):[0-5]\d$/, `${label} must be a time like 07:30.`);

const academicYear = z
  .string({ error: 'Academic year is required.' })
  .trim()
  .regex(/^\d{4}-\d{4}$/, 'Use the format 2026-2027.')
  .refine((value) => Number(value.slice(5)) === Number(value.slice(0, 4)) + 1, 'The second year must be the year after the first.');

// The year a teacher is viewing (Batch 8 fix 13): an optional query or body
// value in the same format. Empty means the current year, set by the admin;
// a bad value is refused instead of silently showing the current year.
const optionalAcademicYear = z.preprocess(
  (value) => (value === '' ? undefined : value),
  academicYear.optional()
);

// The teacher's own subject library. A subject is tied to one grade level.
// The group decides the default weights under DO 015: core 20/50/30,
// MAPEH and EPP/TLE 20/60/20. Under DO 8 the group does not change the weights.
// The group is optional: when it is left out, the server guesses it from the
// name (Music and Arts is MAPEH), and the teacher can correct it afterwards.
const subjectSchema = z.object({
  name: text('Subject name', 60),
  grade_level: wholeNumber('Grade level', 7, 12),
  group: z.enum(['core', 'mapeh', 'epp_tle'], { error: 'Choose Core, MAPEH or EPP/TLE.' }).optional(),
});

const classListSchema = z.object({
  search,
  grade: z.preprocess((value) => (value === '' ? undefined : value), wholeNumber('Grade level', 7, 12).optional()),
  academic_year: z.string().trim().max(9).optional().default(''),
  subject_id: optionalId,
  page,
  page_size: pageSize,
});

// Either an existing subject or a new one created on the spot. The grade level
// always comes from the subject, so a class can never disagree with its subject.
// A Grade 11 or 12 class must carry a senior high strand; a Grade 7 to 10
// class must not.
const classCreateSchema = z
  .object({
    subject_id: optionalId,
    new_subject_name: z.preprocess((value) => (value === '' ? undefined : value), text('Subject name', 60).optional()),
    grade_level: wholeNumber('Grade level', 7, 12),
    section_name: text('Section name', 40),
    room: optionalText('Room', 30),
    academic_year: academicYear,
    strand,
  })
  .refine((value) => Boolean(value.subject_id) !== Boolean(value.new_subject_name), {
    path: ['subject_id'],
    message: 'Choose a subject, or type a new subject name.',
  })
  .refine((value) => !isSeniorHigh(value.grade_level) || Boolean(value.strand), {
    path: ['strand'],
    message: 'Choose a strand for a Grade 11 or 12 class.',
  })
  .refine((value) => isSeniorHigh(value.grade_level) || !value.strand, {
    path: ['strand'],
    message: 'A strand is only for Grades 11 and 12.',
  });

const classUpdateSchema = z.object({
  subject_id: id,
  section_name: text('Section name', 40),
  room: optionalText('Room', 30),
  academic_year: academicYear,
  // Optional here because the strand is settled in the controller: a
  // Grade 11 or 12 class keeps its strand when the edit sends none, and
  // a class moved to Grades 7 to 10 drops it.
  strand,
});

// A strand a school offers, typed in by a teacher: only the label is
// sent, the code is worked out from it on the server.
const strandSchema = z.object({
  label: text('Strand name', 40),
});

// A learner belongs to the school, not the teacher who added them.
// learner_id is the school's learner number (for example STU-2026-1048),
// unique per school. The birthdate is optional and can never be in the future.
const birthdate = z.preprocess(
  (value) => (value === '' || value === null ? undefined : value),
  z
    .string()
    .refine(isRealDate, 'Use a real date in the format YYYY-MM-DD.')
    .refine((value) => value <= new Date().toISOString().slice(0, 10), 'The birthdate cannot be in the future.')
    .optional()
);

const learnerSchema = z.object({
  first_name: text('First name', 60),
  middle_name: z.preprocess(
    (value) => (value === '' || value === null ? undefined : value),
    z.string().trim().max(60, 'Middle name must be 60 characters or fewer.').optional()
  ),
  last_name: text('Last name', 60),
  learner_id: text('Learner ID', 30),
  sex: z.enum(['Male', 'Female'], { error: 'Choose Male or Female.' }),
  birthdate,
});

const learnerListSchema = z.object({
  search,
  page,
  page_size: pageSize,
});

// Enrolling a learner in a class. A transferee-in is flagged here:
// transfer_in with the first day in the class and, when known, the
// previous school. A previous school without the flag is cleared by
// the handler, so the flag is the single source of truth.
const enrolDate = z.preprocess(
  (value) => (value === '' || value === null ? undefined : value),
  z.string().refine(isRealDate, 'Use a real date in the format YYYY-MM-DD.').optional()
);
const enrolSchool = z.preprocess(
  (value) => (value === '' || value === null ? undefined : value),
  z.string().trim().max(120, 'School name must be 120 characters or fewer.').optional()
);

const enrolSchema = z.object({
  learner_id: id,
  transfer_in: z.boolean().optional().default(false),
  enrolled_on: enrolDate,
  previous_school: enrolSchool,
});

// Enrolling several learners in a class at once (Batch 13 fix 18): the
// same transfer fields as enrolSchema, applied to every learner.
const bulkEnrolSchema = z.object({
  learner_ids: z.array(id).min(1, 'Choose at least one learner.').max(500),
  transfer_in: z.boolean().optional().default(false),
  enrolled_on: enrolDate,
  previous_school: enrolSchool,
});

// Changing an enrolment after the fact: flag a learner enrolled through
// the old flow, correct the first day, or mark them transferred out.
// Absent means no change; explicit null clears a date or a school name,
// and clearing transferred_out_on reinstates the learner.
const enrolmentPatchSchema = z
  .object({
    transfer_in: z.boolean().optional(),
    enrolled_on: z.preprocess(
      (value) => (value === '' ? null : value),
      z.string().refine(isRealDate, 'Use a real date in the format YYYY-MM-DD.').nullable().optional()
    ),
    previous_school: z.preprocess(
      (value) => (value === '' ? null : value),
      z.string().trim().max(120, 'School name must be 120 characters or fewer.').nullable().optional()
    ),
    transferred_out_on: z.preprocess(
      (value) => (value === '' ? null : value),
      z.string().refine(isRealDate, 'Use a real date in the format YYYY-MM-DD.').nullable().optional()
    ),
    transfer_to_school: z.preprocess(
      (value) => (value === '' ? null : value),
      z.string().trim().max(120, 'School name must be 120 characters or fewer.').nullable().optional()
    ),
  })
  .refine(
    (value) =>
      ['transfer_in', 'enrolled_on', 'previous_school', 'transferred_out_on', 'transfer_to_school'].some(
        (key) => key in value
      ),
    { message: 'Change at least one field.' }
  );

const classLearnerParamsSchema = z.object({ id, learnerId: id });

// One meeting of a class, repeated every week. day_of_week 1 is Monday, 5 is Friday.
// repeat_week creates the same meeting on every weekday instead of just one.
const meetingSchema = z
  .object({
    class_id: id,
    day_of_week: wholeNumber('Day of week', 1, 5),
    start_time: timeOfDay('Start time'),
    end_time: timeOfDay('End time'),
    room: optionalText('Room', 30),
    repeat_week: z.boolean().optional().default(false),
  })
  .refine((value) => value.end_time > value.start_time, { path: ['end_time'], message: 'The end time must be after the start time.' });

const meetingUpdateSchema = z
  .object({
    day_of_week: wholeNumber('Day of week', 1, 5),
    start_time: timeOfDay('Start time'),
    end_time: timeOfDay('End time'),
    room: optionalText('Room', 30),
    // Whole-week edit: the same time and room are applied to every day
    // of the week on which this class already meets at the meeting's
    // current time and room. Each day keeps its own day of the week.
    apply_to_week: z.boolean().optional().default(false),
  })
  .refine((value) => value.end_time > value.start_time, { path: ['end_time'], message: 'The end time must be after the start time.' });

const meetingListSchema = z.object({
  class_id: optionalId,
  day_of_week: z.preprocess((value) => (value === '' ? undefined : value), wholeNumber('Day of week', 1, 5).optional()),
  page,
  page_size: pageSize,
});

// A week is Monday to Friday. week_start is any date in that week; it is snapped
// back to the Monday. format=csv downloads the week's timetable.
const scheduleQuerySchema = z.object({
  week_start: optionalDate,
  academic_year: optionalAcademicYear,
  format: z.enum(['', 'json', 'csv']).optional().default(''),
});

// ---------- Teacher Batch 3: attendance ----------
// One row of the roll: a learner, a status, and how they were marked. time_in is
// the time the mark was tapped (HH:MM, Manila time); the server stamps it when
// none is sent, and keeps the old one when the status did not change.
const attendanceStatus = z.enum(['present', 'late', 'absent', 'excused'], {
  error: 'Choose Present, Late, Absent or Excused.',
});

const attendanceMarkSchema = z.object({
  learner_id: id,
  status: attendanceStatus,
  method: z.enum(['manual', 'qr']).optional().default('manual'),
  time_in: timeOfDay('Time in').optional(),
});

const attendanceQuerySchema = z.object({
  class_id: id,
  date: optionalDate,
  format: z.enum(['', 'json', 'csv']).optional().default(''),
});

// School Form 2 (Batch 8): one month, YYYY-MM, of the academic year.
const sf2QuerySchema = z.object({
  class_id: id,
  month: z.string({ error: 'Choose a month.' }).regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month.'),
});

const attendanceSaveSchema = z.object({
  class_id: id,
  date: dateString,
  marks: z.array(attendanceMarkSchema).max(500, 'Too many learners in one roll.'),
});

// Attendance import (Batch 8 fix 15): the template is one month of school
// days; an upload may span several months.
const attendanceTemplateQuerySchema = z.object({
  class_id: id,
  month: z.string({ error: 'Choose a month.' }).regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month.'),
});

const attendanceImportRecordSchema = z.object({
  learner_id: id,
  date: dateString,
  status: z.enum(['present', 'late', 'absent', 'excused']),
});

const attendanceImportSchema = z.object({
  class_id: id,
  records: z
    .array(attendanceImportRecordSchema)
    .min(1, 'Add at least one mark.')
    .max(5000, 'Too many marks in one upload.'),
});

const attendanceLookupSchema = z.object({
  class_id: id,
  date: optionalDate,
  code: text('Student ID', 60),
});

const attendanceCheckInSchema = z.object({
  class_id: id,
  date: dateString,
  learner_id: id,
});

// ---------- Teacher Batch 4: grades and consolidation ----------
const quarterParam = z.preprocess(
  (value) => (value === '' ? undefined : value),
  wholeNumber('Quarter', 1, 4).optional()
);

const gradeSheetQuerySchema = z.object({
  quarter: quarterParam,
  format: z.enum(['', 'json', 'csv']).optional().default(''),
});

const gradeColumnParamsSchema = z.object({ id, columnId: id });

const gradeScoreSchema = z.object({
  column_id: id,
  learner_id: id,
  score: z
    .union([z.number(), z.null()], { error: 'Score must be a number.' })
    .refine((value) => value === null || Number.isFinite(value), 'Score must be a number.'),
});

const gradeSaveScoresSchema = z.object({
  quarter: wholeNumber('Quarter', 1, 4),
  scores: z.array(gradeScoreSchema).max(2000, 'Too many scores in one save.'),
});

const gradeAddColumnSchema = z.object({
  quarter: wholeNumber('Quarter', 1, 4),
  component: z.enum(['WW', 'PT', 'EX'], { error: 'Choose WW, PT or EX.' }),
});

const gradeUpdateColumnSchema = z.object({
  highest_possible: z.coerce
    .number({ error: 'Highest possible score must be a number.' })
    .gt(0, 'Highest possible score must be more than 0.')
    .max(1000, 'Highest possible score is too large.'),
});

// The Examinations sub-weights for one period, saved together: each EX
// column's share of the component (ST1 30, ST2 30, Term Exam 40), adding
// up to 100. They are saved as a set, so the total is checked here.
const gradeSubWeightsSchema = z
  .object({
    quarter: wholeNumber('Quarter', 1, 4),
    sub_weights: z
      .array(
        z.object({
          column_id: id,
          sub_weight: wholeNumber('Sub-weight', 0, 100),
        })
      )
      .min(1, 'Give the sub-weight for each Examinations column.')
      .max(20, 'Too many columns.'),
  })
  .refine(
    (value) => new Set(value.sub_weights.map((entry) => entry.column_id)).size === value.sub_weights.length,
    { path: ['sub_weights'], message: 'List each column once.' }
  )
  .refine((value) => value.sub_weights.reduce((sum, entry) => sum + entry.sub_weight, 0) === 100, {
    path: ['sub_weights'],
    message: 'The Examinations sub-weights must add up to 100.',
  });

// The three weights must add up to 100. floor_grade is the optional
// teacher-set lowest grade for the class (0–100); when it is not sent,
// the saved floor is kept.
const gradeWeightsSchema = z
  .object({
    ww_weight: wholeNumber('WW weight', 0, 100),
    pt_weight: wholeNumber('PT weight', 0, 100),
    ex_weight: wholeNumber('EX weight', 0, 100),
    floor_grade: wholeNumber('Lowest grade', 0, 100).optional(),
  })
  .refine((value) => value.ww_weight + value.pt_weight + value.ex_weight === 100, {
    path: ['ww_weight'],
    message: 'The three weights must add up to 100.',
  });

// The grading system for one academic year. do8_2015 is DO 8, s. 2015
// (4 quarters); do015_adjusted is DO 015 for SY 2026-2027 (3 terms, the
// adjusted table); do015_zero_based is DO 015 from SY 2027-2028 (3 terms,
// no transmutation).
const gradingProfileSchema = z.object({
  academic_year: z
    .string({ error: 'Academic year is required.' })
    .trim()
    .regex(/^\d{4}-\d{4}$/, 'Use the format 2026-2027.')
    .refine((value) => Number(value.slice(5)) === Number(value.slice(0, 4)) + 1, 'The second year must be the year after the first.'),
  profile: z.enum(['do8_2015', 'do015_adjusted', 'do015_zero_based'], { error: 'Choose a grading system.' }),
});

const gradeSubmitSchema = z.object({
  quarter: wholeNumber('Quarter', 1, 4),
  confirm_blanks: z.boolean().optional().default(false),
});

// One credited term grade for a transferee-in (Batch 13 fix 17): the
// term grade as given by the previous school, 0–100, never floored.
// The handler checks the learner is flagged as transferred in.
const creditedGradeSchema = z.object({
  learner_id: id,
  quarter: wholeNumber('Period', 1, 4),
  grade: z
    .number({ error: 'Grade must be a number.' })
    .finite('Grade must be a number.')
    .min(0, 'Grade must be 0 or more.')
    .max(100, 'Grade must be 100 or less.'),
});

const creditedGradeParamsSchema = z.object({ id, learnerId: id, quarter: wholeNumber('Period', 1, 4) });

const consolidationQuerySchema = z.object({
  quarter: quarterParam,
  academic_year: optionalAcademicYear,
  format: z.enum(['', 'json', 'csv']).optional().default(''),
  // The quarter view, or the final grades across the year's periods.
  scope: z.enum(['', 'quarter', 'final']).optional().default(''),
});

const remindSchema = z.object({
  class_id: id,
  quarter: wholeNumber('Quarter', 1, 4),
});

// A manual subject in Consolidation (Batch 8 fix 10): the adviser creates
// the subject when its teacher has no AcadSync account. The teacher's name
// is plain display text — no account is created for them. Grades arrive
// later as JSON parsed from the adviser's CSV upload, never as a file.
const manualSubjectCreateSchema = z.object({
  subject_name: text('Subject name', 120),
  teacher_name: text('Subject teacher name', 120),
  // The year the manual subject belongs to. Empty means the current year.
  academic_year: optionalAcademicYear,
});

const manualSubjectUpdateSchema = z
  .object({
    subject_name: text('Subject name', 120).optional(),
    teacher_name: text('Subject teacher name', 120).optional(),
  })
  .refine((value) => value.subject_name !== undefined || value.teacher_name !== undefined, {
    message: 'Change the subject name or the subject teacher name.',
  });

// One filed grade per learner per period, as parsed from the CSV: the
// learner is matched by Learner ID, the grade is the term grade as given
// (0–100, no floor). A blank cell in the CSV is simply absent here —
// it is not filed, never 0. The handler re-validates every row against
// the section roster before anything is written.
const manualGradesSchema = z.object({
  grades: z
    .array(
      z.object({
        learner_id: text('Learner ID', 50),
        quarter: wholeNumber('Period', 1, 4),
        grade: z
          .number({ error: 'Grade must be a number.' })
          .finite('Grade must be a number.')
          .min(0, 'Grade must be 0 or more.')
          .max(100, 'Grade must be 100 or less.'),
      })
    )
    .max(1000, 'Upload at most 1000 grades at a time.'),
});

// The teacher's comment on a report card: one learner, one period. A blank
// comment clears the saved one, so the comment itself is optional text.
const reportCardCommentSchema = z.object({
  learner_id: text('Learner', 50),
  period: wholeNumber('Period', 1, 4),
  comment: z.string({ error: 'Comment is required.' }).trim().max(1000, 'A comment must be 1000 characters or fewer.'),
  // The year the comment belongs to. Empty means the current year, so a
  // comment typed while viewing a past year stays on that year's card.
  academic_year: optionalAcademicYear,
});

// The year a teacher is viewing, as a query value (dashboard, report card,
// manual-subject list). Empty means the current year.
const viewingYearQuerySchema = z.object({
  academic_year: optionalAcademicYear,
});

// ---------- Online quizzes (Batch 9) ----------
// The blank Examinations slot an exam fills (fix 34 paper, fix 36
// online): Summative Test 1 / 2 or Term Exam under DO 015, the single
// Quarterly Assessment under DO 8. Which slots a class offers depends
// on its grading profile; the controllers check that.
const examSlot = z.enum(['summative_1', 'summative_2', 'term_exam', 'quarterly_assessment'], {
  error: 'Choose which slot this exam fills: Summative Test 1, Summative Test 2, or Term Exam.',
});

const dateTimeOrNull = z
  .union([
    z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'Enter a valid date and time.'),
    z.null(),
  ])
  .optional();

const quizListQuerySchema = z.object({
  kind: z.enum(['', 'quiz', 'online_exam']).optional().default(''),
  class_id: optionalId,
  quarter: z.preprocess(
    (value) => (value === '' ? undefined : value),
    wholeNumber('Period', 1, 4).optional()
  ),
  status: z.enum(['', 'draft', 'published', 'closed']).optional().default(''),
  academic_year: optionalAcademicYear,
});

// One create for both kinds (fix 36): a quiz (the default, exactly as
// before) or an online exam, which must name the blank Examinations
// slot it fills and may carry a time limit, an open/close window, and
// shuffling (on unless the teacher turns it off).
const quizCreateSchema = z
  .object({
    class_id: id,
    quarter: wholeNumber('Period', 1, 4),
    quiz_number: wholeNumber('Quiz number', 1, 20),
    title: text('Quiz title', 120),
    instructions: z.string().trim().max(2000, 'Instructions must be 2000 characters or fewer.').optional().default(''),
    kind: z.enum(['quiz', 'online_exam']).optional().default('quiz'),
    slot: examSlot.optional(),
    time_limit_minutes: z.union([wholeNumber('Time limit', 1, 600), z.null()]).optional(),
    opens_at: dateTimeOrNull,
    closes_at: dateTimeOrNull,
    shuffle: z.boolean().optional(),
  })
  .refine((value) => value.kind !== 'online_exam' || value.slot !== undefined, {
    path: ['slot'],
    message: 'Choose which slot this exam fills: Summative Test 1, Summative Test 2, or Term Exam.',
  })
  .refine(
    (value) =>
      !value.opens_at || !value.closes_at || Date.parse(value.opens_at) < Date.parse(value.closes_at),
    { path: ['closes_at'], message: 'The closing time must be after the opening time.' }
  );

const quizUpdateSchema = z
  .object({
    title: text('Quiz title', 120).optional(),
    instructions: z.string().trim().max(2000, 'Instructions must be 2000 characters or fewer.').optional(),
    deadline: z
      .preprocess(
        (value) => (value === '' || value === null ? undefined : value),
        z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'Enter a valid date and time.').optional()
      )
      .optional(),
    clear_deadline: z.boolean().optional().default(false),
    // Online-exam controls (fix 36). The slot, time limit, window and
    // shuffling lock once an attempt exists (the controller refuses);
    // releasing results is always allowed.
    slot: examSlot.optional(),
    time_limit_minutes: z.union([wholeNumber('Time limit', 1, 600), z.null()]).optional(),
    opens_at: dateTimeOrNull,
    closes_at: dateTimeOrNull,
    shuffle: z.boolean().optional(),
    results_released: z.boolean().optional(),
  })
  .refine(
    (value) =>
      value.title !== undefined ||
      value.instructions !== undefined ||
      value.deadline !== undefined ||
      value.clear_deadline ||
      value.slot !== undefined ||
      value.time_limit_minutes !== undefined ||
      value.opens_at !== undefined ||
      value.closes_at !== undefined ||
      value.shuffle !== undefined ||
      value.results_released !== undefined,
    { message: 'Change something first.' }
  )
  .refine(
    (value) =>
      !value.opens_at || !value.closes_at || Date.parse(value.opens_at) < Date.parse(value.closes_at),
    { path: ['closes_at'], message: 'The closing time must be after the opening time.' }
  );

// True/False carries exactly the two options True and False; a multiple
// choice question carries 2 to 5 options, so a 2-option question is still
// possible without calling it True/False. The open-ended types (fix 35)
// carry their setup in config instead: accepted answers for
// identification, left/right pairs for matching, one accepted-answer
// list per item for enumeration, and a teacher-only scoring guide for
// an essay. The controller assigns matching ids and computes the
// stored points for matching/enumeration from the per-item points.
const acceptedAnswers = z
  .array(z.string().trim().min(1, 'Every accepted answer needs text.').max(300, 'An accepted answer must be 300 characters or fewer.'))
  .min(1, 'Give at least one accepted answer.')
  .max(10, 'At most 10 accepted answers.');

const quizQuestionConfigSchema = z
  .object({
    accepted_answers: acceptedAnswers.optional(),
    pairs: z
      .array(
        z.object({
          left: z.string().trim().min(1, 'Every Column A item needs text.').max(300),
          right: z.string().trim().min(1, 'Every Column B item needs text.').max(300),
        })
      )
      .min(2, 'Matching needs at least 2 pairs.')
      .max(15, 'Matching can have at most 15 pairs.')
      .optional(),
    items: z
      .array(z.object({ accepted_answers: acceptedAnswers }))
      .min(1, 'Enumeration needs at least 1 item.')
      .max(15, 'Enumeration can have at most 15 items.')
      .optional(),
    points_per_item: wholeNumber('Points per item', 1, 10).optional(),
    scoring_guide: z.string().trim().max(2000, 'The scoring guide must be 2000 characters or fewer.').optional(),
    // Numeric (math answer): the correct value, how far off an answer
    // may be and still count (0 = exact), and an optional unit.
    correct_value: z.number({ error: 'Enter the correct value.' }).finite().optional(),
    tolerance: z.number({ error: 'Enter the allowed tolerance.' }).min(0, 'Tolerance cannot be below 0.').max(1000000).optional(),
    unit: z.string().trim().max(20, 'A unit must be 20 characters or fewer.').optional(),
  })
  .optional();

const quizQuestionSchema = z
  .object({
    question_type: z.enum(['mcq', 'true_false', 'identification', 'matching', 'enumeration', 'essay', 'numeric'], {
      error: 'Choose a question type.',
    }),
    question_text: text('Question', 1000),
    options: z.array(z.string().trim().min(1, 'Every choice needs text.').max(300, 'A choice must be 300 characters or fewer.')).optional(),
    correct_index: wholeNumber('Correct answer', 0, 4).optional(),
    points: wholeNumber('Points', 1, 100).optional(),
    config: quizQuestionConfigSchema,
  })
  .refine(
    (value) =>
      value.question_type === 'true_false'
        ? true // True/False always carries True and False; any choices sent with it are ignored.
        : value.question_type !== 'mcq' ||
          (value.options !== undefined && value.options.length >= 2 && value.options.length <= 5),
    { path: ['options'], message: 'Give 2 to 5 choices.' }
  )
  .refine(
    (value) =>
      (value.question_type !== 'mcq' && value.question_type !== 'true_false') ||
      (value.correct_index !== undefined &&
        value.correct_index < (value.question_type === 'true_false' ? 2 : (value.options?.length ?? 0))),
    {
      path: ['correct_index'],
      message: 'The correct answer must be one of the choices.',
    }
  )
  .refine(
    (value) =>
      value.question_type === 'matching' || value.question_type === 'enumeration'
        ? value.config?.points_per_item !== undefined
        : value.points !== undefined && (value.question_type === 'essay' || value.points <= 10 || value.question_type === 'identification'),
    { path: ['points'], message: 'Give the points for this question.' }
  )
  .refine((value) => value.question_type !== 'identification' || (value.config?.accepted_answers?.length ?? 0) >= 1, {
    path: ['config'],
    message: 'Give at least one accepted answer.',
  })
  .refine((value) => value.question_type !== 'matching' || (value.config?.pairs?.length ?? 0) >= 2, {
    path: ['config'],
    message: 'Matching needs at least 2 pairs.',
  })
  .refine((value) => value.question_type !== 'enumeration' || (value.config?.items?.length ?? 0) >= 1, {
    path: ['config'],
    message: 'Enumeration needs at least 1 item.',
  })
  .refine(
    (value) =>
      value.question_type !== 'numeric' ||
      (value.config?.correct_value !== undefined && value.config?.tolerance !== undefined),
    { path: ['config'], message: 'Give the correct value and the allowed tolerance (0 for exact).' }
  );

// The teacher checking an essay or a flagged identification (fix 35):
// points per answer, 0 up to the question's points (the controller
// checks the top end), with an optional comment.
const quizReviewSchema = z.object({
  reviews: z
    .array(
      z.object({
        question_id: id,
        points_earned: z
          .number({ error: 'Enter the points.' })
          .min(0, 'Points cannot be below 0.')
          .max(500, 'Points are too large.'),
        comment: z.string().trim().max(1000, 'A comment must be 1000 characters or fewer.').nullable().optional(),
      })
    )
    .min(1, 'Check at least one answer.')
    .max(100, 'Too many answers.'),
});

const quizQuestionParamsSchema = z.object({ id, questionId: id });
const quizAttemptParamsSchema = z.object({ id, attemptId: id });
const quizManualScoreParamsSchema = z.object({ id, learnerId: id });
const quizManualScoreSchema = z.object({
  score: z.coerce
    .number({ error: 'Enter the score.' })
    .min(0, 'The score cannot be below 0.')
    .max(10000, 'The score is too large.'),
});

const quizDetailQuerySchema = z.object({
  format: z.enum(['', 'json', 'csv']).optional().default(''),
});

const quizCodeParamSchema = z.object({
  code: z
    .string({ error: 'Quiz link is required.' })
    .trim()
    .min(1, 'Quiz link is required.')
    .max(60, 'Quiz link is too long.'),
});

const quizLookupQuerySchema = z.object({
  learner_id: text('Learner ID', 60),
});

const quizAnswersSchema = z
    .array(
      z.object({
        question_id: id,
        // Plain z.number, not wholeNumber: wholeNumber coerces, and
        // Number(null) is 0, so an unanswered question would silently
        // become choice 0 and could earn points.
        selected_index: z
          .union(
            [
              z
                .number({ error: 'Answer must be a choice number.' })
                .int('Answer must be a whole number.')
                .min(0, 'Answer must be 0 or more.')
                .max(4, 'Answer must be 4 or less.'),
              z.null(),
            ],
            { error: 'Answer must be a choice number.' }
          )
          .optional(),
        // Typed answer for identification / essay; blank or missing
        // earns nothing and needs no checking.
        answer_text: z.string().max(10000, 'That answer is too long.').nullable().optional(),
        // Matching picks ({ leftId: rightId }) or enumeration items
        // (["...", "..."]); the controller validates every id/value
        // against the stored question.
        answer_json: z
          .union([z.record(z.string(), z.string()), z.array(z.string().max(300)).max(30), z.null()])
          .optional(),
      })
    )
  .max(100, 'Too many answers.');

const quizSubmitSchema = z.object({
  learner_id: text('Learner ID', 60),
  answers: quizAnswersSchema,
  // Quitting an online exam (fix 36) ends the attempt and grades the
  // answers so far, marked as quit in the teacher's results.
  quit: z.boolean().optional().default(false),
});

// Starting an online exam (fix 36): the server records the start time
// and the deadline, and hands back the learner's shuffled questions.
const quizStartSchema = z.object({
  learner_id: text('Learner ID', 60),
});

// Auto-saved draft answers while an online exam is in progress, so a
// crash or a lost connection does not erase the learner's work.
const quizDraftSchema = z.object({
  learner_id: text('Learner ID', 60),
  answers: quizAnswersSchema,
});

// Exam focus mode (fix 36), warn and log only: the learner's page
// reports leaving (tab/app switch, window blur, leaving full screen);
// the server stamps the time and the teacher sees the log.
const quizViolationSchema = z.object({
  learner_id: text('Learner ID', 60),
  kind: z.enum(['visibility', 'blur', 'fullscreen']),
});

// ---------- Paper exam checker (Batch 10) ----------
// Choices per question: every question has its own 2 to 5 choices,
// so the answer key is one entry per question carrying its choice
// count, its correct position, and whether it uses True/False labels.
// A True/False question always has exactly 2 choices.
const examListQuerySchema = z.object({
  class_id: optionalId,
  quarter: z.preprocess(
    (value) => (value === '' ? undefined : value),
    wholeNumber('Period', 1, 4).optional()
  ),
  academic_year: optionalAcademicYear,
});

const examSlotsQuerySchema = z.object({
  class_id: id,
  quarter: wholeNumber('Period', 1, 4),
  // The exam being edited: its own slot counts as available to itself.
  exclude_exam_id: optionalId,
  // The online exam being edited, the same way (fix 36).
  exclude_online_exam_id: optionalId,
});

// The manual (open-ended) portion of a paper exam (fix 35): parts the
// teacher checks by hand, e.g. Identification 10 + Essay 10.
const examManualPartsSchema = z
  .array(
    z.object({
      label: text('Manual part name', 60),
      max_points: z
        .number({ error: 'Enter the points for the manual part.' })
        .positive('Manual part points must be more than 0.')
        .max(100, 'A manual part can be at most 100 points.'),
    })
  )
  .max(6, 'At most 6 manual parts.');

const examManualScoresSchema = z.object({
  manual_scores: z
    .array(
      z.union([
        z.number({ error: 'Enter the score.' }).min(0, 'A score cannot be below 0.').max(100, 'That score is too large.'),
        z.null(),
      ])
    )
    .max(6, 'Too many manual scores.'),
});

const examCreateSchema = z.object({
  class_id: id,
  quarter: wholeNumber('Period', 1, 4),
  slot: examSlot,
  exam_number: wholeNumber('Exam number', 1, 20),
  title: text('Exam title', 120),
  instructions: z.string().trim().max(2000, 'Instructions must be 2000 characters or fewer.').optional().default(''),
  question_count: wholeNumber('Number of questions', 5, 50),
  points_each: wholeNumber('Points per question', 1, 10),
  manual_parts: examManualPartsSchema.optional().default([]),
});

const examUpdateSchema = z
  .object({
    title: text('Exam title', 120).optional(),
    instructions: z.string().trim().max(2000, 'Instructions must be 2000 characters or fewer.').optional(),
    // The setup (questions, points) can change only before any sheet
    // has been saved; the controller refuses it after that, so a saved
    // score is never reinterpreted under different rules.
    question_count: wholeNumber('Number of questions', 5, 50).optional(),
    points_each: wholeNumber('Points per question', 1, 10).optional(),
    // The slot can change only before any sheet is saved; the
    // controller refuses it after that, like the setup above.
    slot: examSlot.optional(),
    // Manual parts can change only before any sheet is saved, like the
    // setup above; the controller refuses it after that.
    manual_parts: examManualPartsSchema.optional(),
  })
  .refine(
    (value) =>
      value.title !== undefined ||
      value.instructions !== undefined ||
      value.question_count !== undefined ||
      value.points_each !== undefined ||
      value.slot !== undefined ||
      value.manual_parts !== undefined,
    {
      message: 'Change something first.',
    }
  );

// One entry per question, in question order: how many choices it has,
// which choice is correct (null while the teacher has not entered it
// yet), and whether it is a True/False question. The controller
// requires exactly question_count entries; a key with unanswered
// questions saves as entered, and sheets can only be saved once every
// question has its answer.
const examQuestionSchema = z
  .object({
    choices: wholeNumber('Choices', 2, 5),
    // Plain z.number, not wholeNumber: wholeNumber coerces, and
    // Number(null) is 0, so a question with no answer yet would
    // silently become answer 0 and the key would look complete.
    correct: z.union(
      [
        z
          .number({ error: 'Correct answer must be a choice number.' })
          .int('Correct answer must be a whole number.')
          .min(0, 'Correct answer must be 0 or more.')
          .max(4, 'Correct answer must be 4 or less.'),
        z.null(),
      ],
      { error: 'Correct answer must be a choice number or blank.' }
    ),
    kind: z.enum(['mcq', 'true_false']),
  })
  .refine((value) => value.kind === 'mcq' || value.choices === 2, {
    path: ['kind'],
    message: 'True/False questions have exactly 2 choices.',
  })
  .refine((value) => value.correct === null || value.correct < value.choices, {
    path: ['correct'],
    message: 'The correct answer is past the number of choices for this question.',
  });

const examKeySchema = z.object({
  questions: z.array(examQuestionSchema).max(50, 'The answer key has too many entries.'),
});

const examScanSchema = z.object({
  learner_id: id,
  // One entry per question, in question order. selected is null for a
  // blank answer. uncertain/multiple are the checker's flags, kept so
  // the teacher can see later which answers needed a second look.
  answers: z
    .array(
      z.object({
        // Plain z.number, not wholeNumber, for the same reason as the
        // key: a blank answer sent as null must stay blank, not
        // become choice 0.
        selected: z.union(
          [
            z
              .number({ error: 'Answer must be a choice number.' })
              .int('Answer must be a whole number.')
              .min(0, 'Answer must be 0 or more.')
              .max(4, 'Answer must be 4 or less.'),
            z.null(),
          ],
          { error: 'Answer must be a choice number or blank.' }
        ),
        uncertain: z.boolean().optional().default(false),
        multiple: z.boolean().optional().default(false),
      })
    )
    .min(5, 'Give an answer for every question.')
    .max(50, 'Too many answers.'),
  source: z.enum(['photo', 'manual']).optional().default('photo'),
  // Manual-part scores entered in the same review flow (fix 35), one
  // per part, null while not yet entered. Omitted keeps any scores
  // already saved for this learner.
  manual_scores: examManualScoresSchema.shape.manual_scores.optional(),
});

const examScanParamsSchema = z.object({ id, scanId: id });
const examDetailQuerySchema = z.object({
  format: z.enum(['', 'json', 'csv']).optional().default(''),
});

// ---------- Lesson plans (Batch 11) ----------
// One column per section of the ILAW template. The create form fills
// every section with '' when it is left out; an update leaves a section
// alone when it is not sent, so the two schemas are built from the same
// field list with and without defaults.
const lessonContentFields = (withDefaults) => {
  const limits = {
    references: 2000,
    competency: 8000,
    objective_knowledge: 2000,
    objective_skill: 2000,
    objective_attitude: 2000,
    objective_values: 2000,
    learner_context: 4000,
    pre_lesson: 8000,
    flow: 12000,
    individual_activity: 8000,
    individual_answers: 6000,
    group_activity: 8000,
    group_answers: 6000,
    inclusion_strategy: 4000,
    practical_applications: 4000,
    generalizations: 4000,
    abstraction: 8000,
    learning_resources: 2000,
    integration: 2000,
    formative_assessment: 8000,
    formative_answer_key: 6000,
    extended_learning: 6000,
    extended_answer_key: 6000,
    reflections: 6000,
  };
  return Object.fromEntries(
    Object.entries(limits).map(([field, max]) => {
      const schema = z
        .string()
        .trim()
        .max(max, `${field} must be ${max} characters or fewer.`)
        .optional();
      return [field, withDefaults ? schema.default('') : schema];
    })
  );
};

const lessonPlanListQuerySchema = z.object({
  class_id: optionalId,
  quarter: z.preprocess(
    (value) => (value === '' ? undefined : value),
    wholeNumber('Period', 1, 4).optional()
  ),
  status: z.enum(['', 'draft', 'ready', 'taught']).optional().default(''),
  academic_year: optionalAcademicYear,
  search,
});

const lessonPlanCreateSchema = z.object({
  class_id: id,
  quarter: wholeNumber('Period', 1, 4),
  week_number: wholeNumber('Week number', 1, 52),
  session_date: dateString,
  lesson_title: text('Lesson title', 200),
  ai_use: z.enum(['none', 'used'], { error: 'Choose whether AI was used.' }).optional().default('none'),
  ai_declaration: z.string().trim().max(1000, 'The AI declaration must be 1000 characters or fewer.').optional().default(''),
  checked_by_name: z.string().trim().max(120, 'Checked-by name must be 120 characters or fewer.').optional(),
  status: z.enum(['draft', 'ready', 'taught'], { error: 'Choose Draft, Ready or Taught.' }).optional().default('draft'),
  ...lessonContentFields(true),
});

const lessonPlanUpdateSchema = z
  .object({
    class_id: id.optional(),
    quarter: wholeNumber('Period', 1, 4).optional(),
    week_number: wholeNumber('Week number', 1, 52).optional(),
    session_date: z.string().refine(isRealDate, 'Use a real date in the format YYYY-MM-DD.').optional(),
    lesson_title: text('Lesson title', 200).optional(),
    ai_use: z.enum(['none', 'used'], { error: 'Choose whether AI was used.' }).optional(),
    ai_declaration: z.string().trim().max(1000, 'The AI declaration must be 1000 characters or fewer.').optional(),
    checked_by_name: z.string().trim().max(120, 'Checked-by name must be 120 characters or fewer.').optional(),
    status: z.enum(['draft', 'ready', 'taught'], { error: 'Choose Draft, Ready or Taught.' }).optional(),
    ...lessonContentFields(false),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'Change something first.' });

const lessonPlanDuplicateSchema = z.object({
  week_number: wholeNumber('Week number', 1, 52),
  session_date: dateString,
});

const reportCardQuerySchema = viewingYearQuerySchema;

module.exports = {
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  changePasswordSchema,
  profileSchema,
  adminAccountSchema,
  teacherCreateSchema,
  teacherUpdateSchema,
  restrictSchema,
  teacherListSchema,
  teacherLoginSchema,
  schoolSchema,
  schoolListSchema,
  schoolMergeSchema,
  activityListSchema,
  academicYearSchema,
  idParamSchema,
  planSchema,
  subscriptionListSchema,
  subscriptionCreateSchema,
  subscriptionExtendSchema,
  subscriptionCancelSchema,
  subscriptionChangePlanSchema,
  invoiceListSchema,
  invoiceVoidSchema,
  paymentListSchema,
  paymentSubmitSchema,
  paymentRejectSchema,
  reportSchema,
  announcementSchema,
  announcementListSchema,
  paymentSettingsSchema,
  teacherRegisterSchema,
  teacherProfileSchema,
  teacherAdviserSchema,
  holidaySchema,
  teacherSubscriptionSchema,
  subjectSchema,
  classListSchema,
  classCreateSchema,
  classUpdateSchema,
  strandSchema,
  learnerSchema,
  learnerListSchema,
  enrolSchema,
  bulkEnrolSchema,
  enrolmentPatchSchema,
  classLearnerParamsSchema,
  meetingSchema,
  meetingUpdateSchema,
  meetingListSchema,
  scheduleQuerySchema,
  attendanceQuerySchema,
  attendanceSaveSchema,
  sf2QuerySchema,
  attendanceLookupSchema,
  attendanceCheckInSchema,
  attendanceTemplateQuerySchema,
  attendanceImportSchema,
  gradeSheetQuerySchema,
  gradeSaveScoresSchema,
  gradeAddColumnSchema,
  gradeColumnParamsSchema,
  gradeUpdateColumnSchema,
  gradeSubWeightsSchema,
  gradeWeightsSchema,
  gradingProfileSchema,
  gradeSubmitSchema,
  creditedGradeSchema,
  creditedGradeParamsSchema,
  consolidationQuerySchema,
  remindSchema,
  manualSubjectCreateSchema,
  manualSubjectUpdateSchema,
  manualGradesSchema,
  reportCardCommentSchema,
  viewingYearQuerySchema,
  reportCardQuerySchema,
  quizListQuerySchema,
  quizDetailQuerySchema,
  quizQuestionParamsSchema,
  quizAttemptParamsSchema,
  quizManualScoreParamsSchema,
  quizManualScoreSchema,
  quizCreateSchema,
  quizUpdateSchema,
  quizQuestionSchema,
  quizReviewSchema,
  quizCodeParamSchema,
  quizLookupQuerySchema,
  quizSubmitSchema,
  quizStartSchema,
  quizDraftSchema,
  quizViolationSchema,
  examListQuerySchema,
  examSlotsQuerySchema,
  examCreateSchema,
  examUpdateSchema,
  examKeySchema,
  examScanSchema,
  examManualScoresSchema,
  examScanParamsSchema,
  examDetailQuerySchema,
  lessonPlanListQuerySchema,
  lessonPlanCreateSchema,
  lessonPlanUpdateSchema,
  lessonPlanDuplicateSchema,
};
