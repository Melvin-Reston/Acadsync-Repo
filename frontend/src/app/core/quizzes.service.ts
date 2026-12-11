// Online quizzes (Batch 9): the teacher's quizzes and questions, and the
// public link a learner opens. The public calls carry no teacher token:
// they live under /api/quiz/, not /api/teacher/.
import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';
import {
  ExamSlot,
  ExamStartResult,
  PublicQuiz,
  ManualScoreUploadResult,
  Quiz,
  QuizDetail,
  QuizLookup,
  QuizQuestion,
  QuizQuestionForm,
  QuizSubmitResult,
} from './models';
import { downloadBlob, toParams } from './helpers';

export interface QuizAnswer {
  question_id: number;
  selected_index?: number | null;
  answer_text?: string | null;
  answer_json?: Record<string, string> | string[] | null;
}

@Injectable({ providedIn: 'root' })
export class QuizzesService {
  private readonly http = inject(HttpClient);
  private readonly api = `${environment.apiUrl}/teacher`;
  private readonly pub = `${environment.apiUrl}/quiz`;
  private readonly pubExam = `${environment.apiUrl}/exam`;

  list(filters: {
    class_id?: number | null;
    quarter?: number | null;
    status?: string;
    academic_year?: string;
    kind?: string;
  }): Observable<{ items: Quiz[] }> {
    return this.http.get<{ items: Quiz[] }>(`${this.api}/quizzes`, { params: toParams(filters) });
  }

  create(body: {
    class_id: number;
    quarter: number;
    quiz_number: number;
    title: string;
    instructions: string;
    kind?: 'quiz' | 'online_exam';
    slot?: ExamSlot;
    time_limit_minutes?: number | null;
    opens_at?: string | null;
    closes_at?: string | null;
    shuffle?: boolean;
  }): Observable<{ quiz: Quiz }> {
    return this.http.post<{ quiz: Quiz }>(`${this.api}/quizzes`, body);
  }

  detail(id: number): Observable<QuizDetail> {
    return this.http.get<QuizDetail>(`${this.api}/quizzes/${id}`);
  }

  update(
    id: number,
    body: {
      title?: string;
      instructions?: string;
      deadline?: string | null;
      clear_deadline?: boolean;
      slot?: ExamSlot;
      time_limit_minutes?: number | null;
      opens_at?: string | null;
      closes_at?: string | null;
      shuffle?: boolean;
      results_released?: boolean;
    }
  ): Observable<{ quiz: Quiz }> {
    return this.http.patch<{ quiz: Quiz }>(`${this.api}/quizzes/${id}`, body);
  }

  publish(id: number): Observable<{ quiz: Quiz; message: string }> {
    return this.http.post<{ quiz: Quiz; message: string }>(`${this.api}/quizzes/${id}/publish`, {});
  }

  close(id: number): Observable<{ quiz: Quiz; message: string }> {
    return this.http.post<{ quiz: Quiz; message: string }>(`${this.api}/quizzes/${id}/close`, {});
  }

  remove(id: number): Observable<{ message: string }> {
    return this.http.delete<{ message: string }>(`${this.api}/quizzes/${id}`);
  }

  addQuestion(id: number, body: QuizQuestionForm): Observable<{ question: QuizQuestion }> {
    return this.http.post<{ question: QuizQuestion }>(`${this.api}/quizzes/${id}/questions`, body);
  }

  updateQuestion(id: number, questionId: number, body: QuizQuestionForm): Observable<{ question: QuizQuestion }> {
    return this.http.patch<{ question: QuizQuestion }>(`${this.api}/quizzes/${id}/questions/${questionId}`, body);
  }

  deleteQuestion(id: number, questionId: number): Observable<{ message: string }> {
    return this.http.delete<{ message: string }>(`${this.api}/quizzes/${id}/questions/${questionId}`);
  }

  // Checking open-ended answers (fix 35).
  reviewAttempt(
    id: number,
    attemptId: number,
    reviews: { question_id: number; points_earned: number; comment?: string | null }[]
  ): Observable<{ checking_status: string; score: number | null; message: string }> {
    return this.http.put<{ checking_status: string; score: number | null; message: string }>(
      `${this.api}/quizzes/${id}/attempts/${attemptId}/review`,
      { reviews }
    );
  }

  resetAttempt(id: number, attemptId: number): Observable<{ message: string }> {
    return this.http.post<{ message: string }>(`${this.api}/quizzes/${id}/attempts/${attemptId}/reset`, {});
  }

  // Manual score for a learner with no cellphone: typed, corrected, or
  // removed; or several at once by CSV with a preview first.
  saveManualScore(id: number, learnerId: number, score: number): Observable<{ message: string }> {
    return this.http.put<{ message: string }>(`${this.api}/quizzes/${id}/manual-scores/${learnerId}`, { score });
  }

  deleteManualScore(id: number, learnerId: number): Observable<{ message: string }> {
    return this.http.delete<{ message: string }>(`${this.api}/quizzes/${id}/manual-scores/${learnerId}`);
  }

  downloadManualScoreTemplate(id: number, kind: 'quiz' | 'online_exam' = 'quiz'): void {
    this.http
      .get(`${this.api}/quizzes/${id}/manual-scores/template`, { responseType: 'blob' })
      .subscribe({
        next: (blob) =>
          downloadBlob(blob, kind === 'online_exam' ? 'online-exam-manual-scores-template.csv' : 'quiz-manual-scores-template.csv'),
      });
  }

  uploadManualScores(id: number, file: File, preview: boolean): Observable<ManualScoreUploadResult> {
    const body = new FormData();
    body.append('file', file);
    if (preview) body.append('preview', 'true');
    return this.http.post<ManualScoreUploadResult>(`${this.api}/quizzes/${id}/manual-scores/upload`, body);
  }

  downloadResults(id: number, filename: string): void {
    this.http.get(`${this.api}/quizzes/${id}`, { params: { format: 'csv' }, responseType: 'blob' }).subscribe({
      next: (blob) => downloadBlob(blob, filename),
    });
  }

  // ---------- The learner's side (no sign-in) ----------

  publicQuiz(code: string, kind: 'quiz' | 'online_exam' = 'quiz'): Observable<PublicQuiz> {
    return this.http.get<PublicQuiz>(`${kind === 'online_exam' ? this.pubExam : this.pub}/${code}`);
  }

  lookup(code: string, learnerId: string, kind: 'quiz' | 'online_exam' = 'quiz'): Observable<QuizLookup> {
    return this.http.get<QuizLookup>(`${kind === 'online_exam' ? this.pubExam : this.pub}/${code}/lookup`, {
      params: { learner_id: learnerId },
    });
  }

  submit(
    code: string,
    learnerId: string,
    answers: QuizAnswer[],
    kind: 'quiz' | 'online_exam' = 'quiz',
    quit = false
  ): Observable<QuizSubmitResult> {
    return this.http.post<QuizSubmitResult>(`${kind === 'online_exam' ? this.pubExam : this.pub}/${code}/submit`, {
      learner_id: learnerId,
      answers,
      quit,
    });
  }

  // Online exam (fix 36): start/resume, draft auto-save, focus log.
  startExam(code: string, learnerId: string): Observable<ExamStartResult> {
    return this.http.post<ExamStartResult>(`${this.pubExam}/${code}/start`, { learner_id: learnerId });
  }

  saveDraft(
    code: string,
    learnerId: string,
    answers: QuizAnswer[]
  ): Observable<{ finalized: boolean; deadline_at: string | null; server_now: string; status?: string }> {
    return this.http.post<{ finalized: boolean; deadline_at: string | null; server_now: string; status?: string }>(
      `${this.pubExam}/${code}/draft`,
      { learner_id: learnerId, answers }
    );
  }

  recordViolation(
    code: string,
    learnerId: string,
    kind: 'visibility' | 'blur' | 'fullscreen'
  ): Observable<{ leave_count: number; deduped: boolean; message: string }> {
    return this.http.post<{ leave_count: number; deduped: boolean; message: string }>(
      `${this.pubExam}/${code}/violation`,
      { learner_id: learnerId, kind }
    );
  }
}
