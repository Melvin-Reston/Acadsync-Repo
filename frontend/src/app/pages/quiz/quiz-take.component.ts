// The page a learner opens from a quiz link (Batch 9) or an online
// exam link (fix 36). No sign-in: the learner enters their Learner ID,
// confirms their name, answers, and submits. The answer key never
// reaches this page — checking happens on the server — and the result
// shows the score only, never which answers were right, so the key
// cannot be passed around while it is open.
//
// Exam mode adds: questions only after the server-timed start (with
// the learner's shuffled order), a countdown that auto-submits at
// zero, draft auto-save so a crash loses nothing, results withheld
// until the teacher releases them, and focus mode — full screen where
// the browser allows, leaving the page warned on screen and recorded
// for the teacher. Warn and log only: it never auto-submits or
// deducts, and it cannot lock the learner's device.
import { Component, OnDestroy, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { errorMessage } from '../../core/helpers';
import { LogoService } from '../../core/logo.service';
import { PublicQuiz, QuizKind, QuizLookup, QuizQuestion, QuizSubmitResult } from '../../core/models';
import { QuizAnswer, QuizzesService } from '../../core/quizzes.service';
import { DropdownComponent, DropdownOption } from '../../shared/dropdown.component';
import { MathSymbolsComponent } from '../../shared/math-symbols.component';

type Step = 'loading' | 'identify' | 'confirm' | 'questions' | 'result' | 'blocked';

@Component({
  selector: 'app-quiz-take',
  imports: [FormsModule, DropdownComponent, MathSymbolsComponent],
  templateUrl: './quiz-take.component.html',
  styleUrl: './quiz-take.component.css',
})
export class QuizTakeComponent implements OnDestroy {
  private readonly route = inject(ActivatedRoute);
  private readonly quizzesService = inject(QuizzesService);
  protected readonly logo = inject(LogoService);

  protected readonly kind = signal<QuizKind>('quiz');
  protected readonly isExam = computed(() => this.kind() === 'online_exam');
  protected readonly noun = computed(() => (this.isExam() ? 'exam' : 'quiz'));
  protected readonly step = signal<Step>('loading');
  // The questions on screen: from the public read for a quiz, from the
  // start call (shuffled for this learner) for an online exam.
  protected readonly questions = signal<QuizQuestion[]>([]);
  protected readonly deadlineAt = signal<string | null>(null);
  protected readonly remainingMs = signal<number | null>(null);
  protected readonly leaveCount = signal(0);
  protected readonly focusWarning = signal('');
  protected readonly draftNote = signal('');
  private serverOffsetMs = 0;
  private countdownTimer: ReturnType<typeof setInterval> | null = null;
  private draftTimer: ReturnType<typeof setTimeout> | null = null;
  private lastLeaveAt = 0;
  private wasFullscreen = false;
  private autoSubmitted = false;
  private readonly onVisibility = (): void => {
    if (document.visibilityState === 'hidden') this.recordLeave('visibility');
  };
  private readonly onBlur = (): void => this.recordLeave('blur');
  private readonly onFullscreenChange = (): void => {
    const fullscreen = Boolean(document.fullscreenElement);
    if (this.wasFullscreen && !fullscreen) this.recordLeave('fullscreen');
    this.wasFullscreen = fullscreen;
  };
  private readonly blockClipboard = (event: Event): void => event.preventDefault();
  protected readonly loadError = signal('');
  protected readonly quiz = signal<PublicQuiz | null>(null);
  protected readonly code = signal('');

  protected readonly learnerIdInput = signal('');
  protected readonly lookupError = signal('');
  protected readonly lookupBusy = signal(false);
  protected readonly lookup = signal<QuizLookup | null>(null);

  protected readonly answers = signal<Record<number, number | null>>({});
  // Open-ended answers (fix 35): typed text, matching picks, and one
  // field per enumeration item.
  protected readonly textAnswers = signal<Record<number, string>>({});
  protected readonly matchingAnswers = signal<Record<number, Record<string, string>>>({});
  protected readonly enumAnswers = signal<Record<number, string[]>>({});
  protected readonly submitError = signal('');
  protected readonly submitting = signal(false);
  protected readonly result = signal<QuizSubmitResult | null>(null);

  protected readonly answeredCount = computed(() =>
    this.questions().filter((question) => this.isAnswered(question)).length
  );

  protected readonly remainingLabel = computed(() => {
    const remaining = this.remainingMs();
    if (remaining === null) return '';
    const totalSeconds = Math.max(0, Math.ceil(remaining / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
  });

  protected isAnswered(question: QuizQuestion): boolean {
    switch (question.question_type) {
      case 'mcq':
      case 'true_false':
        return (this.answers()[question.id] ?? null) !== null;
      case 'matching': {
        const picks = this.matchingAnswers()[question.id] ?? {};
        return (question.left_items ?? []).every((item) => Boolean(picks[item.id]));
      }
      case 'enumeration':
        return (this.enumAnswers()[question.id] ?? []).some((item) => item.trim() !== '');
      default:
        return (this.textAnswers()[question.id] ?? '').trim() !== '';
    }
  }

  protected questionTypeLabel(question: QuizQuestion): string {
    return {
      mcq: 'Multiple choice',
      true_false: 'True / False',
      identification: 'Identification',
      matching: 'Matching type',
      enumeration: 'Enumeration',
      essay: 'Essay / problem solving',
      numeric: 'Numeric (math answer)',
    }[question.question_type];
  }

  protected matchingOptions(question: QuizQuestion): DropdownOption[] {
    return [
      { value: '', label: '— Choose the match —' },
      ...(question.right_items ?? []).map((item) => ({ value: item.id, label: item.text })),
    ];
  }

  protected matchingPick(questionId: number, leftId: string): string {
    return this.matchingAnswers()[questionId]?.[leftId] ?? '';
  }

  protected setMatchingPick(questionId: number, leftId: string, value: string | number): void {
    const current = { ...(this.matchingAnswers()[questionId] ?? {}) };
    if (value === '') delete current[leftId];
    else current[leftId] = String(value);
    this.matchingAnswers.update((all) => ({ ...all, [questionId]: current }));
    this.scheduleDraftSave();
  }

  protected setTextAnswer(questionId: number, value: string): void {
    this.textAnswers.update((all) => ({ ...all, [questionId]: String(value ?? '') }));
    this.scheduleDraftSave();
  }

  protected appendTextSymbol(questionId: number, symbol: string): void {
    this.setTextAnswer(questionId, (this.textAnswers()[questionId] ?? '') + symbol);
  }

  protected enumItem(questionId: number, index: number): string {
    return this.enumAnswers()[questionId]?.[index] ?? '';
  }

  protected setEnumItem(questionId: number, index: number, value: string): void {
    const items = [...(this.enumAnswers()[questionId] ?? [])];
    items[index] = String(value ?? '');
    this.enumAnswers.update((all) => ({ ...all, [questionId]: items }));
    this.scheduleDraftSave();
  }

  protected enumIndexes(question: QuizQuestion): number[] {
    return Array.from({ length: question.item_count ?? 0 }, (_, index) => index);
  }
  protected readonly totalQuestions = computed(() => this.questions().length);
  protected readonly blockedReason = computed(() => {
    const data = this.quiz();
    if (!data) return '';
    const noun = this.noun();
    if (data.quiz.status === 'draft') return `This ${noun} is not open yet. Ask your teacher for the link when it is published.`;
    if (data.quiz.opens_at && new Date(data.quiz.opens_at) > new Date()) {
      return `This ${noun} opens at ${this.deadlineLabel(data.quiz.opens_at)}. Come back then.`;
    }
    if (data.quiz.closes_at && new Date(data.quiz.closes_at) <= new Date()) return `The ${noun} window has closed.`;
    if (data.quiz.deadline && new Date(data.quiz.deadline) <= new Date()) return 'The deadline for this quiz has passed.';
    return `This ${noun} is closed. Ask your teacher if it will open again.`;
  });

  constructor() {
    this.logo.load();
    const code = this.route.snapshot.paramMap.get('code') ?? '';
    this.code.set(code);
    this.kind.set(this.route.snapshot.data['kind'] === 'online_exam' ? 'online_exam' : 'quiz');
    this.quizzesService.publicQuiz(code, this.kind()).subscribe({
      next: (data) => {
        this.quiz.set(data);
        this.kind.set(data.quiz.kind);
        this.questions.set(data.questions);
        this.noteServerTime(data.quiz.server_now);
        this.step.set(data.quiz.open ? 'identify' : 'blocked');
      },
      error: (error: unknown) => {
        this.loadError.set(errorMessage(error));
        this.step.set('blocked');
      },
    });
  }

  protected findLearner(): void {
    const learnerId = this.learnerIdInput().trim();
    if (!learnerId) {
      this.lookupError.set('Enter your Learner ID.');
      return;
    }
    this.lookupBusy.set(true);
    this.lookupError.set('');
    this.quizzesService.lookup(this.code(), learnerId, this.kind()).subscribe({
      next: (data) => {
        this.lookupBusy.set(false);
        this.lookup.set(data);
        if (data.already_submitted && data.attempt) {
          const noun = this.noun();
          this.result.set({
            score: data.attempt.score,
            score_withheld: data.attempt.score_withheld,
            checking_status: data.attempt.checking_status,
            total_points: data.attempt.total_points,
            correct_count: 0,
            total_questions: 0,
            status: data.attempt.status,
            submitted_at: data.attempt.submitted_at ?? '',
            learner_name: `${data.learner.first_name} ${data.learner.last_name}`,
            message: data.attempt.score_withheld
              ? `You already submitted this ${noun}. Your teacher will release the results.`
              : data.attempt.checking_status === 'needs_checking'
                ? `You already submitted this ${noun}. Your teacher still has to check part of it, so your final score is not ready yet.`
                : `You already submitted this ${noun} and scored ${data.attempt.score} out of ${data.attempt.total_points}.`,
          });
          this.step.set('result');
          return;
        }
        if (!data.open) {
          this.step.set('blocked');
          return;
        }
        this.step.set('confirm');
      },
      error: (error: unknown) => {
        this.lookupBusy.set(false);
        this.lookupError.set(errorMessage(error));
      },
    });
  }

  protected startQuiz(): void {
    const data = this.quiz();
    const lookup = this.lookup();
    if (!data || !lookup) return;
    if (this.isExam()) {
      this.startExam(lookup.learner.learner_id);
      return;
    }
    const initial: Record<number, number | null> = {};
    for (const question of this.questions()) initial[question.id] = null;
    this.answers.set(initial);
    this.textAnswers.set({});
    this.matchingAnswers.set({});
    this.enumAnswers.set({});
    this.step.set('questions');
  }

  // Exam start is a tap, so full screen can be requested here where
  // the browser allows it (desktop/Android); where it does not
  // (iPhone Safari) the exam simply fills the screen. The server
  // stamps the start and deadline and returns this learner's shuffled
  // questions plus any auto-saved draft on a resume.
  private startExam(learnerId: string): void {
    this.lookupBusy.set(true);
    this.lookupError.set('');
    const element = document.documentElement as HTMLElement & {
      requestFullscreen?: () => Promise<void>;
    };
    element.requestFullscreen?.().catch(() => undefined);
    this.quizzesService.startExam(this.code(), learnerId).subscribe({
      next: (started) => {
        this.lookupBusy.set(false);
        this.questions.set(started.questions);
        this.deadlineAt.set(started.deadline_at);
        this.leaveCount.set(started.leave_count);
        this.noteServerTime(started.server_now);
        this.applyDraft(started.draft_answers);
        this.step.set('questions');
        this.beginFocusMode();
        this.beginCountdown();
      },
      error: (error: unknown) => {
        this.lookupBusy.set(false);
        this.lookupError.set(errorMessage(error));
        this.step.set('confirm');
      },
    });
  }

  private applyDraft(draft: QuizAnswer[]): void {
    const choices: Record<number, number | null> = {};
    const texts: Record<number, string> = {};
    const matching: Record<number, Record<string, string>> = {};
    const enumeration: Record<number, string[]> = {};
    for (const question of this.questions()) choices[question.id] = null;
    for (const answer of draft) {
      if (answer.selected_index !== undefined) choices[answer.question_id] = answer.selected_index;
      if (answer.answer_text) texts[answer.question_id] = answer.answer_text;
      if (Array.isArray(answer.answer_json)) enumeration[answer.question_id] = answer.answer_json;
      else if (answer.answer_json) matching[answer.question_id] = answer.answer_json;
    }
    this.answers.set(choices);
    this.textAnswers.set(texts);
    this.matchingAnswers.set(matching);
    this.enumAnswers.set(enumeration);
  }

  private noteServerTime(serverNow: string | undefined): void {
    if (serverNow) this.serverOffsetMs = new Date(serverNow).getTime() - Date.now();
  }

  private serverNow(): number {
    return Date.now() + this.serverOffsetMs;
  }

  private beginCountdown(): void {
    this.stopCountdown();
    const tick = (): void => {
      const deadline = this.deadlineAt();
      if (!deadline) {
        this.remainingMs.set(null);
        return;
      }
      const remaining = new Date(deadline).getTime() - this.serverNow();
      this.remainingMs.set(remaining);
      if (remaining <= 0 && !this.autoSubmitted && this.step() === 'questions') {
        this.autoSubmitted = true;
        this.submit();
      }
    };
    tick();
    this.countdownTimer = setInterval(tick, 500);
  }

  private stopCountdown(): void {
    if (this.countdownTimer) clearInterval(this.countdownTimer);
    this.countdownTimer = null;
  }

  // Focus mode (warn and log only): leaving is warned on screen and
  // recorded for the teacher; nothing auto-submits or deducts. Copy,
  // paste and the context menu are off on the exam page only.
  private beginFocusMode(): void {
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('blur', this.onBlur);
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
    document.addEventListener('copy', this.blockClipboard);
    document.addEventListener('paste', this.blockClipboard);
    document.addEventListener('contextmenu', this.blockClipboard);
  }

  private endFocusMode(): void {
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('blur', this.onBlur);
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    document.removeEventListener('copy', this.blockClipboard);
    document.removeEventListener('paste', this.blockClipboard);
    document.removeEventListener('contextmenu', this.blockClipboard);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
  }

  private recordLeave(kind: 'visibility' | 'blur' | 'fullscreen'): void {
    if (!this.isExam() || this.step() !== 'questions' || this.submitting()) return;
    const now = Date.now();
    if (now - this.lastLeaveAt < 2000) return; // one leave, several events
    this.lastLeaveAt = now;
    const lookup = this.lookup();
    if (!lookup) return;
    this.quizzesService.recordViolation(this.code(), lookup.learner.learner_id, kind).subscribe({
      next: (response) => {
        this.leaveCount.set(response.leave_count);
        this.focusWarning.set(response.message);
      },
      error: () => undefined,
    });
  }

  private scheduleDraftSave(): void {
    if (!this.isExam() || this.step() !== 'questions') return;
    if (this.draftTimer) clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(() => this.saveDraft(), 2000);
  }

  private saveDraft(): void {
    const lookup = this.lookup();
    if (!lookup || this.step() !== 'questions' || this.submitting()) return;
    this.quizzesService.saveDraft(this.code(), lookup.learner.learner_id, this.collectAnswers()).subscribe({
      next: (response) => {
        this.noteServerTime(response.server_now);
        if (response.finalized) {
          this.finishLocally('Time is up. Your answers were submitted. Your teacher will release the results.');
        } else {
          this.draftNote.set('Answers saved.');
        }
      },
      error: () => this.draftNote.set('Could not save just now — keep this page open.'),
    });
  }

  private finishLocally(message: string): void {
    this.stopCountdown();
    this.endFocusMode();
    const data = this.quiz();
    this.result.set({
      score: null,
      score_withheld: true,
      checking_status: 'checked',
      total_points: data?.quiz.total_points ?? 0,
      correct_count: 0,
      total_questions: 0,
      status: 'expired',
      submitted_at: new Date().toISOString(),
      learner_name: '',
      message,
    });
    this.step.set('result');
  }

  ngOnDestroy(): void {
    this.stopCountdown();
    if (this.draftTimer) clearTimeout(this.draftTimer);
    this.endFocusMode();
  }

  protected notMe(): void {
    this.lookup.set(null);
    this.learnerIdInput.set('');
    this.step.set('identify');
  }

  protected choose(questionId: number, index: number): void {
    this.answers.update((current) => ({ ...current, [questionId]: index }));
    this.scheduleDraftSave();
  }

  protected collectAnswers(): QuizAnswer[] {
    return this.questions().map((question: QuizQuestion) => {
      switch (question.question_type) {
        case 'matching':
          return { question_id: question.id, answer_json: this.matchingAnswers()[question.id] ?? {} };
        case 'enumeration':
          return { question_id: question.id, answer_json: this.enumAnswers()[question.id] ?? [] };
        case 'identification':
        case 'essay':
        case 'numeric':
          return { question_id: question.id, answer_text: this.textAnswers()[question.id] ?? '' };
        default:
          return { question_id: question.id, selected_index: this.answers()[question.id] ?? null };
      }
    });
  }

  protected quitExam(): void {
    if (!window.confirm('Quit the exam? Your answers so far will be submitted and you cannot come back.')) return;
    this.submit(true);
  }

  protected submit(quit = false): void {
    const data = this.quiz();
    const lookup = this.lookup();
    if (!data || !lookup || this.submitting()) return;
    this.submitting.set(true);
    this.submitError.set('');
    this.quizzesService
      .submit(this.code(), lookup.learner.learner_id, this.collectAnswers(), this.kind(), quit)
      .subscribe({
        next: (result: QuizSubmitResult) => {
          this.submitting.set(false);
          this.stopCountdown();
          this.endFocusMode();
          this.result.set(result);
          this.step.set('result');
        },
        error: (error: unknown) => {
          this.submitting.set(false);
          this.submitError.set(errorMessage(error));
        },
      });
  }

  protected deadlineLabel(deadline: string | null): string {
    if (!deadline) return '';
    return new Date(deadline).toLocaleString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
}
