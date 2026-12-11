// Online quizzes (Batch 9): the teacher's quizzes. A quiz belongs to one
// class and one period, carries numbered questions with an answer key,
// and is shared by a link. Publishing writes the learners' scores into a
// next Written Works column in the Grades page (WW5 after WW4).
import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ClassesService } from '../../../core/classes.service';
import { ExamsService } from '../../../core/exams.service';
import { errorMessage, fieldErrors } from '../../../core/helpers';
import { ClassItem, ExamSlot, ExamSlotAvailability, FieldErrors, ManualScoreUploadResult, Quiz, QuizDetail, QuizKind, QuizQuestion, QuizQuestionType, QuizRosterRow } from '../../../core/models';
import { QuizzesService } from '../../../core/quizzes.service';
import { ToastService } from '../../../core/toast.service';
import { ViewingYearService } from '../../../core/viewing-year.service';
import { DropdownComponent, DropdownOption } from '../../../shared/dropdown.component';
import { IconComponent } from '../../../shared/icon.component';
import { ModalComponent } from '../../../shared/modal.component';
import { MathSymbolsComponent } from '../../../shared/math-symbols.component';

type QuestionDraft = {
  question_type: QuizQuestionType;
  question_text: string;
  options: string[];
  correct_index: number;
  points: number;
  // Open-ended drafts (fix 35), kept as plain text the teacher types:
  // accepted answers one per line; enumeration one item per line with
  // variants separated by |; matching as left/right rows.
  accepted_answers_text: string;
  pairs: { left: string; right: string }[];
  items_text: string;
  points_per_item: number;
  scoring_guide: string;
  correct_value: number | null;
  tolerance: number | null;
  unit: string;
};

function emptyDraft(): QuestionDraft {
  return {
    question_type: 'mcq',
    question_text: '',
    options: ['', ''],
    correct_index: 0,
    points: 1,
    accepted_answers_text: '',
    pairs: [
      { left: '', right: '' },
      { left: '', right: '' },
    ],
    items_text: '',
    points_per_item: 1,
    scoring_guide: '',
    correct_value: null,
    tolerance: 0,
    unit: '',
  };
}

function periodLabelForYear(academicYear: string | null | undefined): string {
  const start = Number(String(academicYear || '').slice(0, 4));
  return !Number.isNaN(start) && start < 2026 ? 'Quarter' : 'Term';
}

function periodsForYear(academicYear: string | null | undefined): number[] {
  return periodLabelForYear(academicYear) === 'Quarter' ? [1, 2, 3, 4] : [1, 2, 3];
}

@Component({
  selector: 'app-teacher-quizzes',
  imports: [FormsModule, RouterLink, DropdownComponent, IconComponent, ModalComponent, MathSymbolsComponent],
  templateUrl: './quizzes.component.html',
  styleUrl: './quizzes.component.css',
})
export class TeacherQuizzesComponent {
  private readonly quizzesService = inject(QuizzesService);
  private readonly examsService = inject(ExamsService);
  private readonly classesService = inject(ClassesService);
  private readonly toast = inject(ToastService);
  protected readonly year = inject(ViewingYearService);

  // Inside the merged Quizzes & Exams page the wrapper owns the page
  // head and the tabs, so this component hides its own head there.
  readonly embedded = input(false);
  // Fix 36: the same builder/results page serves quizzes and, in the
  // Online Exam tab, online exams (slot, time limit, window, shuffle,
  // withheld results, focus-mode log in Results).
  readonly kind = input<QuizKind>('quiz');

  protected readonly isExam = computed(() => this.kind() === 'online_exam');
  protected readonly noun = computed(() => (this.isExam() ? 'exam' : 'quiz'));
  protected readonly nounTitle = computed(() => (this.isExam() ? 'Online exam' : 'Quiz'));

  protected readonly loading = signal(true);
  protected readonly loadError = signal('');
  protected readonly quizzes = signal<Quiz[]>([]);
  protected readonly classes = signal<ClassItem[]>([]);

  protected readonly classFilter = signal<number | null>(null);
  protected readonly statusFilter = signal('');

  protected readonly createOpen = signal(false);
  protected readonly savingQuiz = signal(false);
  protected readonly formErrors = signal<FieldErrors>({});
  protected readonly newClassId = signal<number | null>(null);
  protected readonly newQuarter = signal<number | null>(null);
  protected readonly newQuizNumber = signal(1);
  protected readonly newTitle = signal('');
  protected readonly newInstructions = signal('');
  // Online-exam create controls (fix 36).
  protected readonly newSlot = signal<ExamSlot | null>(null);
  protected readonly newSlots = signal<ExamSlotAvailability[]>([]);
  protected readonly slotsLoading = signal(false);
  protected readonly slotsError = signal('');
  protected readonly newTimeLimit = signal<number | null>(null);
  protected readonly newOpensAt = signal('');
  protected readonly newClosesAt = signal('');
  protected readonly newShuffle = signal(true);

  protected readonly detail = signal<QuizDetail | null>(null);
  protected readonly detailLoading = signal(false);
  protected readonly savingDetail = signal(false);
  protected readonly detailErrors = signal<FieldErrors>({});
  protected readonly editTitle = signal('');
  protected readonly editInstructions = signal('');
  protected readonly editDeadline = signal('');
  protected readonly editSlot = signal<ExamSlot | null>(null);
  protected readonly editSlots = signal<ExamSlotAvailability[]>([]);
  protected readonly editTimeLimit = signal<number | null>(null);
  protected readonly editOpensAt = signal('');
  protected readonly editClosesAt = signal('');
  protected readonly editShuffle = signal(true);
  protected readonly rosterSearch = signal('');

  protected readonly editingQuestionId = signal<number | null>(null);
  protected readonly questionForm = signal<QuestionDraft>(emptyDraft());
  // Checking open-ended answers: which attempt is open, and the points
  // + comment typed per answer (key: attemptId:questionId).
  protected readonly reviewAttemptId = signal<number | null>(null);
  protected readonly reviewInputs = signal<Record<string, { points: string; comment: string }>>({});
  protected readonly reviewBusy = signal(false);
  protected readonly questionErrors = signal<FieldErrors>({});
  protected readonly savingQuestion = signal(false);

  protected readonly deleteQuizConfirm = signal(false);
  protected readonly deleteQuestionId = signal<number | null>(null);
  protected readonly resetAttemptId = signal<number | null>(null);
  protected readonly busy = signal(false);
  protected readonly copied = signal(false);
  // Manual scores for learners with no cellphone: one typed score per
  // roster row, or several by CSV with a preview first.
  protected readonly manualInputs = signal<Record<number, string>>({});
  protected readonly manualBusy = signal(false);
  protected manualCsvFile: File | null = null;
  protected readonly manualCsvPreview = signal<ManualScoreUploadResult | null>(null);
  protected readonly manualCsvError = signal('');

  protected readonly classOptions = computed<DropdownOption[]>(() =>
    this.classes().map((klass) => ({
      value: klass.id,
      label: `${klass.subject_name} · ${klass.section_name}`,
      sub: `Grade ${klass.grade_level} · ${klass.academic_year}`,
    }))
  );

  protected readonly periodOptions = computed<DropdownOption[]>(() => {
    const klass = this.classes().find((item) => item.id === this.newClassId());
    const label = periodLabelForYear(klass?.academic_year ?? this.year.selectedYear());
    return periodsForYear(klass?.academic_year ?? this.year.selectedYear()).map((period) => ({
      value: period,
      label: `${label} ${period}`,
    }));
  });

  protected readonly filteredQuizzes = computed(() => {
    const classId = this.classFilter();
    const status = this.statusFilter();
    return this.quizzes().filter(
      (quiz) => (classId === null || quiz.class_id === classId) && (status === '' || quiz.status === status)
    );
  });

  protected readonly detailPeriodLabel = computed(() => {
    const detail = this.detail();
    if (!detail) return 'Term';
    return detail.grading.period_label;
  });

  protected readonly rosterRows = computed(() => {
    const query = this.rosterSearch().trim().toLowerCase();
    const rows = this.detail()?.roster ?? [];
    if (!query) return rows;
    return rows.filter((row) => `${row.first_name} ${row.last_name} ${row.learner_id}`.toLowerCase().includes(query));
  });

  protected readonly questionsLocked = computed(() => (this.detail()?.quiz.attempt_count ?? 0) > 0);

  protected readonly needsCheckingAttempts = computed(
    () => this.detail()?.attempts.filter((attempt) => attempt.checking_status === 'needs_checking') ?? []
  );

  // The checking panel lists every pending attempt, plus a checked one
  // the teacher opened from Results to edit its reviewed scores.
  protected readonly reviewAttempts = computed(() => {
    const attempts = this.detail()?.attempts ?? [];
    const pending = attempts.filter((attempt) => attempt.checking_status === 'needs_checking');
    const openId = this.reviewAttemptId();
    const open = openId === null ? undefined : attempts.find((attempt) => attempt.id === openId);
    return open && !pending.some((attempt) => attempt.id === open.id) ? [...pending, open] : pending;
  });

  protected readonly manualCount = computed(
    () => this.detail()?.attempts.filter((attempt) => attempt.source === 'manual').length ?? 0
  );

  protected readonly quizLink = computed(() => {
    const detail = this.detail();
    return detail ? `${window.location.origin}/${detail.quiz.kind === 'online_exam' ? 'exam' : 'quiz'}/${detail.quiz.code}` : '';
  });

  constructor() {
    effect(() => {
      const selected = this.year.selectedYear();
      if (selected || this.year.loaded()) this.load();
    });
  }

  protected periodLabel(quiz: Quiz): string {
    return periodLabelForYear(quiz.academic_year);
  }

  protected statusLabel(status: Quiz['status']): string {
    return status === 'draft' ? 'Draft' : status === 'published' ? 'Published' : 'Closed';
  }

  protected load(): void {
    const selectedYear = this.year.selectedYear();
    this.loading.set(true);
    this.loadError.set('');
    this.classesService.classes({ academic_year: selectedYear ?? '' }).subscribe({
      next: (response) => this.classes.set(response.items),
      error: (error: unknown) => {
        this.loadError.set(errorMessage(error));
        this.loading.set(false);
      },
    });
    this.quizzesService.list({ academic_year: selectedYear ?? '', kind: this.kind() }).subscribe({
      next: (response) => {
        this.quizzes.set(response.items);
        this.loading.set(false);
      },
      error: (error: unknown) => {
        this.loadError.set(errorMessage(error));
        this.loading.set(false);
      },
    });
  }

  protected openCreate(): void {
    this.formErrors.set({});
    this.newClassId.set(this.classes()[0]?.id ?? null);
    this.newQuarter.set(1);
    this.newQuizNumber.set(this.nextQuizNumber());
    this.newTitle.set('');
    this.newInstructions.set('');
    this.newSlot.set(null);
    this.newTimeLimit.set(null);
    this.newOpensAt.set('');
    this.newClosesAt.set('');
    this.newShuffle.set(true);
    this.createOpen.set(true);
    if (this.isExam()) this.loadSlots();
  }

  // Which Examinations slots are blank for the chosen class and period
  // (a paper exam or another online exam there disables the slot).
  protected loadSlots(): void {
    const classId = this.newClassId();
    const quarter = this.newQuarter();
    if (!classId || !quarter) return;
    this.slotsLoading.set(true);
    this.slotsError.set('');
    this.examsService.slots(classId, quarter).subscribe({
      next: (response) => {
        this.slotsLoading.set(false);
        this.newSlots.set(response.slots);
        const current = this.newSlot();
        if (!response.slots.some((slot) => slot.slot === current && slot.available)) {
          this.newSlot.set(response.slots.find((slot) => slot.available)?.slot ?? null);
        }
      },
      error: (error: unknown) => {
        this.slotsLoading.set(false);
        this.slotsError.set(errorMessage(error));
      },
    });
  }

  protected loadEditSlots(detail: QuizDetail): void {
    if (!this.isExam()) return;
    this.examsService.slots(detail.quiz.class_id, detail.quiz.quarter, undefined, detail.quiz.id).subscribe({
      next: (response) => this.editSlots.set(response.slots),
      error: () => this.editSlots.set([]),
    });
  }


  protected nextQuizNumber(): number {
    const classId = this.newClassId();
    const quarter = this.newQuarter();
    const used = this.quizzes()
      .filter((quiz) => quiz.class_id === classId && quiz.quarter === quarter)
      .map((quiz) => quiz.quiz_number);
    let number = 1;
    while (used.includes(number) && number < 20) number += 1;
    return number;
  }

  protected onCreateClassChange(): void {
    this.newQuarter.set(1);
    this.newQuizNumber.set(this.nextQuizNumber());
    if (this.isExam()) this.loadSlots();
  }

  protected onNewClassChange(value: string | number): void {
    this.newClassId.set(value === '' ? null : Number(value));
    this.onCreateClassChange();
  }

  protected onNewQuarterChange(value: string | number): void {
    this.newQuarter.set(value === '' ? null : Number(value));
    this.newQuizNumber.set(this.nextQuizNumber());
    if (this.isExam()) this.loadSlots();
  }

  protected onNewSlotChange(value: string | number): void {
    this.newSlot.set(value === '' ? null : (String(value) as ExamSlot));
  }

  protected onEditSlotChange(value: string | number): void {
    this.editSlot.set(value === '' ? null : (String(value) as ExamSlot));
  }

  protected setCorrect(index: number): void {
    const form = this.questionForm();
    this.questionForm.set({ ...form, correct_index: Number(index) });
  }

  protected onClassFilterChange(value: string | number): void {
    this.classFilter.set(value === '' ? null : Number(value));
  }

  protected setPoints(value: string | number): void {
    const form = this.questionForm();
    this.questionForm.set({ ...form, points: Number(value) });
  }

  protected setQuizNumber(value: string | number): void {
    this.newQuizNumber.set(Number(value));
  }

  protected createQuiz(): void {
    const classId = this.newClassId();
    const quarter = this.newQuarter();
    if (!classId || !quarter) {
      this.formErrors.set({ class_id: 'Choose a class.' });
      return;
    }
    if (this.isExam() && !this.newSlot()) {
      this.formErrors.set({ slot: 'Choose a blank slot for this exam.' });
      return;
    }
    this.savingQuiz.set(true);
    this.quizzesService
      .create({
        class_id: classId,
        quarter,
        quiz_number: this.newQuizNumber(),
        title: this.newTitle().trim(),
        instructions: this.newInstructions().trim(),
        ...(this.isExam()
          ? {
              kind: 'online_exam' as const,
              slot: this.newSlot() ?? undefined,
              time_limit_minutes: this.newTimeLimit(),
              opens_at: this.newOpensAt() ? new Date(this.newOpensAt()).toISOString() : null,
              closes_at: this.newClosesAt() ? new Date(this.newClosesAt()).toISOString() : null,
              shuffle: this.newShuffle(),
            }
          : {}),
      })
      .subscribe({
        next: (response) => {
          this.savingQuiz.set(false);
          this.createOpen.set(false);
          this.toast.success(`${this.isExam() ? 'Online exam' : `Quiz ${response.quiz.quiz_number}`} created. Add its questions, then publish it.`);
          this.load();
          this.openDetail(response.quiz.id);
        },
        error: (error: unknown) => {
          this.savingQuiz.set(false);
          this.formErrors.set(fieldErrors(error));
          this.toast.error(errorMessage(error));
        },
      });
  }

  protected openDetail(id: number): void {
    this.detailLoading.set(true);
    this.quizzesService.detail(id).subscribe({
      next: (detail) => {
        this.detail.set(detail);
        this.editTitle.set(detail.quiz.title);
        this.editInstructions.set(detail.quiz.instructions);
        this.editDeadline.set(toLocalInput(detail.quiz.deadline));
        this.editSlot.set(detail.quiz.slot);
        this.editTimeLimit.set(detail.quiz.time_limit_minutes ?? null);
        this.editOpensAt.set(toLocalInput(detail.quiz.opens_at));
        this.editClosesAt.set(toLocalInput(detail.quiz.closes_at));
        this.editShuffle.set(detail.quiz.shuffle);
        this.loadEditSlots(detail);
        this.editingQuestionId.set(null);
        this.reviewAttemptId.set(null);
        this.resetQuestionForm();
        this.detailLoading.set(false);
      },
      error: (error: unknown) => {
        this.detailLoading.set(false);
        this.toast.error(errorMessage(error));
      },
    });
  }

  protected backToList(): void {
    this.detail.set(null);
    this.load();
  }

  protected saveDetails(): void {
    const detail = this.detail();
    if (!detail) return;
    const deadlineInput = this.editDeadline().trim();
    const body: Parameters<QuizzesService['update']>[1] = {
      title: this.editTitle().trim(),
      instructions: this.editInstructions().trim(),
    };
    if (this.isExam()) {
      if (this.editSlot() && this.editSlot() !== detail.quiz.slot) body.slot = this.editSlot() ?? undefined;
      body.time_limit_minutes = this.editTimeLimit();
      body.opens_at = this.editOpensAt() ? new Date(this.editOpensAt()).toISOString() : null;
      body.closes_at = this.editClosesAt() ? new Date(this.editClosesAt()).toISOString() : null;
      body.shuffle = this.editShuffle();
    } else {
      if (deadlineInput) body.deadline = new Date(deadlineInput).toISOString();
      else if (detail.quiz.deadline) body.clear_deadline = true;
    }
    this.savingDetail.set(true);
    this.quizzesService.update(detail.quiz.id, body).subscribe({
      next: (response) => {
        this.savingDetail.set(false);
        this.detail.update((current) => (current ? { ...current, quiz: response.quiz } : current));
        this.toast.success(`${this.nounTitle()} details saved.`);
        this.load();
      },
      error: (error: unknown) => {
        this.savingDetail.set(false);
        this.detailErrors.set(fieldErrors(error));
        this.toast.error(errorMessage(error));
      },
    });
  }

  protected publish(): void {
    const detail = this.detail();
    if (!detail) return;
    this.busy.set(true);
    this.quizzesService.publish(detail.quiz.id).subscribe({
      next: (response) => {
        this.busy.set(false);
        this.toast.success(response.message);
        this.openDetail(detail.quiz.id);
        this.load();
      },
      error: (error: unknown) => {
        this.busy.set(false);
        this.toast.error(errorMessage(error));
      },
    });
  }

  protected closeQuiz(): void {
    const detail = this.detail();
    if (!detail) return;
    this.busy.set(true);
    this.quizzesService.close(detail.quiz.id).subscribe({
      next: (response) => {
        this.busy.set(false);
        this.toast.success(response.message);
        this.openDetail(detail.quiz.id);
        this.load();
      },
      error: (error: unknown) => {
        this.busy.set(false);
        this.toast.error(errorMessage(error));
      },
    });
  }

  // Withheld results (fix 36): learners see only "submitted" until the
  // teacher releases; a needs-checking attempt stays hidden either way.
  protected toggleResultsReleased(): void {
    const detail = this.detail();
    if (!detail) return;
    const next = !detail.quiz.results_released;
    this.busy.set(true);
    this.quizzesService.update(detail.quiz.id, { results_released: next }).subscribe({
      next: (response) => {
        this.busy.set(false);
        this.detail.update((current) => (current ? { ...current, quiz: response.quiz } : current));
        this.toast.success(next ? 'Results released. Learners can now see their score.' : 'Results withheld again.');
      },
      error: (error: unknown) => {
        this.busy.set(false);
        this.toast.error(errorMessage(error));
      },
    });
  }

  protected attemptStatusLabel(status: string | undefined): string {
    return status === 'in_progress'
      ? 'In progress'
      : status === 'quit'
        ? 'Quit'
        : status === 'expired'
          ? 'Time expired'
          : 'Submitted';
  }

  protected confirmDeleteQuiz(): void {
    const detail = this.detail();
    if (!detail) return;
    this.busy.set(true);
    this.quizzesService.remove(detail.quiz.id).subscribe({
      next: (response) => {
        this.busy.set(false);
        this.deleteQuizConfirm.set(false);
        this.toast.success(response.message);
        this.backToList();
      },
      error: (error: unknown) => {
        this.busy.set(false);
        this.toast.error(errorMessage(error));
      },
    });
  }

  protected async copyLink(): Promise<void> {
    const link = this.quizLink();
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      this.copied.set(true);
      setTimeout(() => this.copied.set(false), 2500);
      this.toast.success(`${this.nounTitle()} link copied. Send it to your learners.`);
    } catch {
      this.toast.error('Copy the link from the box below.');
    }
  }

  // ---------- Questions ----------

  protected resetQuestionForm(): void {
    this.questionErrors.set({});
    this.questionForm.set(emptyDraft());
  }

  protected questionTypeLabel(type: QuizQuestionType): string {
    return {
      mcq: 'Multiple choice',
      true_false: 'True / False',
      identification: 'Identification',
      matching: 'Matching type',
      enumeration: 'Enumeration',
      essay: 'Essay / problem solving',
      numeric: 'Numeric (math answer)',
    }[type];
  }

  protected appendQuestionSymbol(symbol: string): void {
    const form = this.questionForm();
    this.questionForm.set({ ...form, question_text: form.question_text + symbol });
  }

  protected startEditQuestion(question: QuizQuestion): void {
    this.editingQuestionId.set(question.id);
    this.questionErrors.set({});
    const config = question.config ?? {};
    this.questionForm.set({
      ...emptyDraft(),
      question_type: question.question_type,
      question_text: question.question_text,
      options: question.question_type === 'mcq' ? [...question.options] : ['', ''],
      correct_index: question.correct_index ?? 0,
      points: question.points,
      accepted_answers_text: (config.accepted_answers ?? []).join('\n'),
      pairs:
        config.pairs && config.pairs.length > 0
          ? config.pairs.map((pair) => ({ left: pair.left, right: pair.right }))
          : emptyDraft().pairs,
      items_text: (config.items ?? []).map((item) => item.accepted_answers.join(' | ')).join('\n'),
      points_per_item: config.points_per_item ?? 1,
      scoring_guide: config.scoring_guide ?? '',
      correct_value: config.correct_value !== undefined ? Number(config.correct_value) : null,
      tolerance: config.tolerance !== undefined ? Number(config.tolerance) : 0,
      unit: config.unit ?? '',
    });
  }

  protected cancelEditQuestion(): void {
    this.editingQuestionId.set(null);
    this.resetQuestionForm();
  }

  protected setQuestionType(type: QuizQuestionType): void {
    const form = this.questionForm();
    this.questionForm.set({
      ...form,
      question_type: type,
      correct_index: 0,
      options: type === 'mcq' && form.options.length < 2 ? ['', ''] : form.options,
      points: type === 'essay' && form.points < 5 ? 10 : form.points,
    });
  }

  protected addPair(): void {
    const form = this.questionForm();
    if (form.pairs.length < 15) this.questionForm.set({ ...form, pairs: [...form.pairs, { left: '', right: '' }] });
  }

  protected removePair(index: number): void {
    const form = this.questionForm();
    if (form.pairs.length <= 2) return;
    this.questionForm.set({ ...form, pairs: form.pairs.filter((_, i) => i !== index) });
  }

  protected updatePair(index: number, side: 'left' | 'right', value: string): void {
    const form = this.questionForm();
    const pairs = form.pairs.map((pair) => ({ ...pair }));
    pairs[index][side] = value;
    this.questionForm.set({ ...form, pairs });
  }

  protected setPointsPerItem(value: string | number): void {
    this.questionForm.set({ ...this.questionForm(), points_per_item: Number(value) || 1 });
  }

  protected addChoice(): void {
    const form = this.questionForm();
    if (form.options.length < 5) this.questionForm.set({ ...form, options: [...form.options, ''] });
  }

  protected removeChoice(index: number): void {
    const form = this.questionForm();
    if (form.options.length <= 2) return;
    const options = form.options.filter((_, i) => i !== index);
    this.questionForm.set({ ...form, options, correct_index: Math.min(form.correct_index, options.length - 1) });
  }

  protected updateChoice(index: number, value: string): void {
    const form = this.questionForm();
    const options = [...form.options];
    options[index] = value;
    this.questionForm.set({ ...form, options });
  }

  protected saveQuestion(): void {
    const detail = this.detail();
    if (!detail) return;
    const form = this.questionForm();
    const lines = (text: string): string[] =>
      text.split('\n').map((line) => line.trim()).filter(Boolean);
    const body: Parameters<QuizzesService['addQuestion']>[1] = {
      question_type: form.question_type,
      question_text: form.question_text.trim(),
    };
    if (form.question_type === 'mcq') {
      body.options = form.options.map((option) => option.trim());
      body.correct_index = form.correct_index;
      body.points = form.points;
    } else if (form.question_type === 'true_false') {
      body.correct_index = form.correct_index;
      body.points = form.points;
    } else if (form.question_type === 'identification') {
      body.points = form.points;
      body.config = { accepted_answers: lines(form.accepted_answers_text) };
    } else if (form.question_type === 'matching') {
      body.config = {
        points_per_item: form.points_per_item,
        pairs: form.pairs.map((pair) => ({ left: pair.left.trim(), right: pair.right.trim() })),
      };
    } else if (form.question_type === 'enumeration') {
      body.config = {
        points_per_item: form.points_per_item,
        items: lines(form.items_text).map((line) => ({
          accepted_answers: line.split('|').map((answer) => answer.trim()).filter(Boolean),
        })),
      };
    } else if (form.question_type === 'essay') {
      body.points = form.points;
      body.config = { scoring_guide: form.scoring_guide.trim() };
    } else if (form.question_type === 'numeric') {
      if (form.correct_value === null || !Number.isFinite(form.correct_value)) {
        this.toast.error('Enter the correct value for the numeric question first.');
        return;
      }
      body.points = form.points;
      body.config = {
        correct_value: form.correct_value,
        tolerance: form.tolerance ?? 0,
        unit: form.unit.trim(),
      };
    }
    this.savingQuestion.set(true);
    const editingId = this.editingQuestionId();
    const request =
      editingId === null
        ? this.quizzesService.addQuestion(detail.quiz.id, body)
        : this.quizzesService.updateQuestion(detail.quiz.id, editingId, body);
    request.subscribe({
      next: () => {
        this.savingQuestion.set(false);
        this.editingQuestionId.set(null);
        this.reviewAttemptId.set(null);
        this.resetQuestionForm();
        this.toast.success(editingId === null ? 'Question added.' : 'Question updated.');
        this.openDetail(detail.quiz.id);
        this.load();
      },
      error: (error: unknown) => {
        this.savingQuestion.set(false);
        this.questionErrors.set(fieldErrors(error));
        this.toast.error(errorMessage(error));
      },
    });
  }

  // ---------- Checking open-ended answers ----------

  protected reviewKey(attemptId: number, questionId: number): string {
    return `${attemptId}:${questionId}`;
  }

  protected openReview(attemptId: number): void {
    const detail = this.detail();
    if (!detail) return;
    const attempt = detail.attempts.find((entry) => entry.id === attemptId);
    if (!attempt) return;
    const inputs: Record<string, { points: string; comment: string }> = { ...this.reviewInputs() };
    for (const answer of attempt.answers) {
      if (answer.question_type !== 'essay' && answer.question_type !== 'identification') continue;
      inputs[this.reviewKey(attemptId, answer.question_id)] = {
        points: answer.needs_review ? '' : String(answer.points_earned),
        comment: answer.teacher_comment ?? '',
      };
    }
    this.reviewInputs.set(inputs);
    this.reviewAttemptId.set(this.reviewAttemptId() === attemptId ? null : attemptId);
  }

  protected setReviewInput(attemptId: number, questionId: number, field: 'points' | 'comment', value: string): void {
    const key = this.reviewKey(attemptId, questionId);
    const current = this.reviewInputs()[key] ?? { points: '', comment: '' };
    this.reviewInputs.set({ ...this.reviewInputs(), [key]: { ...current, [field]: String(value ?? '') } });
  }

  protected reviewInput(attemptId: number, questionId: number): { points: string; comment: string } {
    return this.reviewInputs()[this.reviewKey(attemptId, questionId)] ?? { points: '', comment: '' };
  }

  protected saveReview(attemptId: number): void {
    const detail = this.detail();
    const attempt = detail?.attempts.find((entry) => entry.id === attemptId);
    if (!detail || !attempt) return;
    const reviews: { question_id: number; points_earned: number; comment: string | null }[] = [];
    for (const answer of attempt.answers) {
      if (answer.question_type !== 'essay' && answer.question_type !== 'identification') continue;
      const input = this.reviewInput(attemptId, answer.question_id);
      if (input.points.trim() === '' || !Number.isFinite(Number(input.points))) {
        this.toast.error(`Enter the points for question ${answer.position} first.`);
        return;
      }
      reviews.push({
        question_id: answer.question_id,
        points_earned: Number(input.points),
        comment: input.comment.trim() || null,
      });
    }
    this.reviewBusy.set(true);
    this.quizzesService.reviewAttempt(detail.quiz.id, attemptId, reviews).subscribe({
      next: (response) => {
        this.reviewBusy.set(false);
        this.toast.success(response.message);
        this.openDetail(detail.quiz.id);
        this.load();
      },
      error: (error: unknown) => {
        this.reviewBusy.set(false);
        this.toast.error(errorMessage(error));
      },
    });
  }

  protected confirmDeleteQuestion(): void {
    const detail = this.detail();
    const questionId = this.deleteQuestionId();
    if (!detail || questionId === null) return;
    this.busy.set(true);
    this.quizzesService.deleteQuestion(detail.quiz.id, questionId).subscribe({
      next: (response) => {
        this.busy.set(false);
        this.deleteQuestionId.set(null);
        this.toast.success(response.message);
        this.openDetail(detail.quiz.id);
        this.load();
      },
      error: (error: unknown) => {
        this.busy.set(false);
        this.toast.error(errorMessage(error));
      },
    });
  }

  protected confirmResetAttempt(): void {
    const detail = this.detail();
    const attemptId = this.resetAttemptId();
    if (!detail || attemptId === null) return;
    this.busy.set(true);
    this.quizzesService.resetAttempt(detail.quiz.id, attemptId).subscribe({
      next: (response) => {
        this.busy.set(false);
        this.resetAttemptId.set(null);
        this.toast.success(response.message);
        this.openDetail(detail.quiz.id);
        this.load();
      },
      error: (error: unknown) => {
        this.busy.set(false);
        this.toast.error(errorMessage(error));
      },
    });
  }

  protected questionStat(questionId: number): { attempts: number; correct: number } | undefined {
    return this.detail()?.question_stats.find((stat) => stat.question_id === questionId);
  }

  protected deadlineLabel(deadline: string | null): string {
    if (!deadline) return 'No deadline';
    return new Date(deadline).toLocaleString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  protected manualInput(row: QuizRosterRow): string {
    const value = this.manualInputs()[row.id];
    return value !== undefined ? String(value) : row.attempt?.source === 'manual' && row.attempt.score !== null ? String(row.attempt.score) : '';
  }

  protected setManualInput(row: QuizRosterRow, value: string): void {
    this.manualInputs.set({ ...this.manualInputs(), [row.id]: String(value ?? '') });
  }

  protected saveManualScore(row: QuizRosterRow): void {
    const detail = this.detail();
    const score = Number(this.manualInput(row));
    if (!detail || this.manualInput(row).trim() === '' || !Number.isFinite(score)) {
      this.toast.error('Enter the score first.');
      return;
    }
    this.manualBusy.set(true);
    this.quizzesService.saveManualScore(detail.quiz.id, row.id, score).subscribe({
      next: (response) => {
        this.manualBusy.set(false);
        this.toast.success(response.message);
        this.openDetail(detail.quiz.id);
        this.load();
      },
      error: (error: unknown) => {
        this.manualBusy.set(false);
        this.toast.error(errorMessage(error));
      },
    });
  }

  protected removeManualScore(row: QuizRosterRow): void {
    const detail = this.detail();
    if (!detail) return;
    this.manualBusy.set(true);
    this.quizzesService.deleteManualScore(detail.quiz.id, row.id).subscribe({
      next: (response) => {
        this.manualBusy.set(false);
        this.toast.success(response.message);
        this.openDetail(detail.quiz.id);
        this.load();
      },
      error: (error: unknown) => {
        this.manualBusy.set(false);
        this.toast.error(errorMessage(error));
      },
    });
  }

  protected onManualCsvSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.manualCsvFile = input.files?.[0] ?? null;
    this.manualCsvPreview.set(null);
    this.manualCsvError.set('');
  }

  protected downloadManualTemplate(): void {
    const detail = this.detail();
    if (detail) this.quizzesService.downloadManualScoreTemplate(detail.quiz.id, detail.quiz.kind);
  }

  protected previewManualCsv(): void {
    const detail = this.detail();
    if (!detail || !this.manualCsvFile) return;
    this.manualBusy.set(true);
    this.quizzesService.uploadManualScores(detail.quiz.id, this.manualCsvFile, true).subscribe({
      next: (result) => {
        this.manualBusy.set(false);
        this.manualCsvPreview.set(result);
      },
      error: (error: unknown) => {
        this.manualBusy.set(false);
        this.manualCsvError.set(errorMessage(error));
      },
    });
  }

  protected confirmManualCsv(): void {
    const detail = this.detail();
    const preview = this.manualCsvPreview();
    if (!detail || !this.manualCsvFile || !preview || preview.summary.failed > 0) return;
    this.manualBusy.set(true);
    this.quizzesService.uploadManualScores(detail.quiz.id, this.manualCsvFile, false).subscribe({
      next: (result) => {
        this.manualBusy.set(false);
        this.manualCsvPreview.set(null);
        this.manualCsvFile = null;
        this.toast.success(`${result.summary.saved} manual score${result.summary.saved === 1 ? '' : 's'} saved.`);
        this.openDetail(detail.quiz.id);
        this.load();
      },
      error: (error: unknown) => {
        this.manualBusy.set(false);
        this.manualCsvError.set(errorMessage(error));
        const body = (error as { error?: ManualScoreUploadResult })?.error;
        if (body?.results) this.manualCsvPreview.set(body);
      },
    });
  }

  protected downloadResults(): void {
    const detail = this.detail();
    if (!detail) return;
    const safe = (value: string): string => value.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase();
    this.quizzesService.downloadResults(
      detail.quiz.id,
      `${detail.quiz.kind === 'online_exam' ? 'online-exam' : 'quiz'}-${detail.quiz.quiz_number}-${safe(detail.quiz.subject_name)}-${safe(detail.quiz.section_name)}.csv`
    );
  }
}

function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
