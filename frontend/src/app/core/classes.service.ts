// The teacher's own classes, subjects, learners and meetings (Batch 2).
// Everything here is scoped to the signed-in teacher on the server.
import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';
import {
  BulkEnrolResult,
  BulkUploadResult,
  ClassDetail,
  ClassItem,
  ClassLearner,
  Learner,
  Meeting,
  ScheduleResponse,
  Subject,
} from './models';
import { downloadBlob, toParams } from './helpers';

export interface SubjectForm {
  name: string;
  grade_level: number;
  // core 20/50/30, MAPEH and EPP/TLE 20/60/20 under DO 015.
  group?: 'core' | 'mapeh' | 'epp_tle';
}

export interface ClassForm {
  subject_id: number | null;
  new_subject_name: string;
  grade_level: number;
  // Senior high strand for Grades 11 and 12; null for Grades 7 to 10.
  strand: string | null;
  section_name: string;
  room: string;
  academic_year: string;
}

// One strand the teacher's school offers, for Grade 11 and 12 classes.
export interface OfferedStrand {
  id: number;
  code: string;
  label: string;
  class_count: number;
}

export interface LearnerForm {
  first_name: string;
  middle_name: string; // '' when none
  last_name: string;
  learner_id: string;
  sex: 'Male' | 'Female';
  birthdate: string; // "2010-05-14" or '' when not given
}

export interface MeetingForm {
  class_id: number;
  day_of_week: number;
  start_time: string;
  end_time: string;
  room: string;
  // When true, the same meeting is added Monday to Friday; a day that
  // would conflict is skipped and reported instead of blocking the rest.
  repeat_week?: boolean;
  // On an edit only: apply the new time and room to the whole week-long
  // series (every day this class already meets at the old time and room).
  apply_to_week?: boolean;
}

export interface MeetingCreateResult {
  meeting?: Meeting; // single-day add
  meetings?: Meeting[]; // whole-week add: the days that were created
  updated?: string[]; // whole-week edit: the day names that were changed
  skipped?: { day_of_week?: number; day_name: string; reason: string }[];
  message?: string;
}

@Injectable({ providedIn: 'root' })
export class ClassesService {
  private readonly http = inject(HttpClient);
  private readonly api = `${environment.apiUrl}/teacher`;

  // ---------- Subjects ----------

  subjects(): Observable<{ items: Subject[] }> {
    return this.http.get<{ items: Subject[] }>(`${this.api}/subjects`);
  }

  createSubject(form: SubjectForm): Observable<{ subject: Subject }> {
    return this.http.post<{ subject: Subject }>(`${this.api}/subjects`, form);
  }

  updateSubject(id: number, form: SubjectForm): Observable<{ subject: Subject }> {
    return this.http.patch<{ subject: Subject }>(`${this.api}/subjects/${id}`, form);
  }

  deleteSubject(id: number): Observable<{ deleted: boolean }> {
    return this.http.delete<{ deleted: boolean }>(`${this.api}/subjects/${id}`);
  }

  // ---------- Classes ----------

  classes(filters: {
    search?: string;
    grade?: number | null;
    academic_year?: string;
    page_size?: number;
  }): Observable<{ items: ClassItem[] }> {
    return this.http.get<{ items: ClassItem[] }>(`${this.api}/classes`, {
      params: toParams(filters),
    });
  }

  classDetail(id: number): Observable<{ class: ClassDetail }> {
    return this.http.get<{ class: ClassDetail }>(`${this.api}/classes/${id}`);
  }

  createClass(form: ClassForm): Observable<{ class: ClassItem }> {
    const body: Record<string, unknown> = {
      grade_level: form.grade_level,
      strand: form.strand ?? null,
      section_name: form.section_name,
      room: form.room,
      academic_year: form.academic_year,
    };
    if (form.subject_id) {
      body['subject_id'] = form.subject_id;
    } else {
      body['new_subject_name'] = form.new_subject_name;
    }
    return this.http.post<{ class: ClassItem }>(`${this.api}/classes`, body);
  }

  updateClass(id: number, form: ClassForm): Observable<{ class: ClassItem }> {
    return this.http.patch<{ class: ClassItem }>(`${this.api}/classes/${id}`, {
      subject_id: form.subject_id,
      strand: form.strand ?? null,
      section_name: form.section_name,
      room: form.room,
      academic_year: form.academic_year,
    });
  }

  deleteClass(id: number): Observable<{ deleted: boolean }> {
    return this.http.delete<{ deleted: boolean }>(`${this.api}/classes/${id}`);
  }

  // The strands the teacher's school offers. The first read seeds the
  // seven DepEd strands; a school's own additions and removals are kept.
  strands(): Observable<{ items: OfferedStrand[] }> {
    return this.http.get<{ items: OfferedStrand[] }>(`${this.api}/strands`);
  }

  addStrand(label: string): Observable<{ strand: OfferedStrand }> {
    return this.http.post<{ strand: OfferedStrand }>(`${this.api}/strands`, { label });
  }

  removeStrand(id: number): Observable<{ message: string; classes_using: number }> {
    return this.http.delete<{ message: string; classes_using: number }>(`${this.api}/strands/${id}`);
  }

  // ---------- Learners ----------

  // The directory is read in full (up to the API's 100-per-page cap) so a
  // 50-student roster is all here — the Learners tab has no paging.
  learners(search = ''): Observable<{ items: Learner[] }> {
    return this.http.get<{ items: Learner[] }>(`${this.api}/learners`, {
      params: toParams({ search, page_size: 100 }),
    });
  }

  createLearner(form: LearnerForm): Observable<{ learner: Learner }> {
    return this.http.post<{ learner: Learner }>(`${this.api}/learners`, form);
  }

  updateLearner(id: number, form: LearnerForm): Observable<{ learner: Learner }> {
    return this.http.patch<{ learner: Learner }>(`${this.api}/learners/${id}`, form);
  }

  deleteLearner(id: number): Observable<{ deleted: boolean }> {
    return this.http.delete<{ deleted: boolean }>(`${this.api}/learners/${id}`);
  }

  // Downloads the blank CSV for bulk upload: full_name, learner_id,
  // sex, birthdate (one learner per row; the old first_name/last_name
  // file still works).
  downloadLearnerTemplate(): void {
    this.http
      .get(`${this.api}/learners/upload-template`, { responseType: 'blob' })
      .subscribe({
        next: (blob) => downloadBlob(blob, 'learners-template.csv'),
      });
  }

  // Uploads a CSV of learners. The server checks every row and reports
  // which were added, which were skipped as duplicates, and which failed
  // with their reason — nothing is overwritten.
  uploadLearners(file: File): Observable<BulkUploadResult> {
    const body = new FormData();
    body.append('file', file);
    return this.http.post<BulkUploadResult>(`${this.api}/learners/upload`, body);
  }

  // Bulk-add learners into one class from the directory CSV. With
  // preview the server only checks the file; without it, one invalid
  // row stops the whole file and nothing is saved.
  uploadClassLearners(
    classId: number,
    file: File,
    preview: boolean,
    enrolment?: { transfer_in?: boolean; enrolled_on?: string; previous_school?: string },
  ): Observable<BulkEnrolResult> {
    const body = new FormData();
    body.append('file', file);
    if (preview) body.append('preview', 'true');
    if (enrolment?.transfer_in) {
      body.append('transfer_in', 'true');
      if (enrolment.enrolled_on) body.append('enrolled_on', enrolment.enrolled_on);
      if (enrolment.previous_school) body.append('previous_school', enrolment.previous_school);
    }
    return this.http.post<BulkEnrolResult>(`${this.api}/classes/${classId}/learners/upload`, body);
  }

  classLearners(classId: number): Observable<{ items: ClassLearner[] }> {
    return this.http.get<{ items: ClassLearner[] }>(`${this.api}/classes/${classId}/learners`);
  }

  enrolLearner(
    classId: number,
    learnerId: number,
    enrolment?: {
      transfer_in?: boolean;
      enrolled_on?: string;
      previous_school?: string;
    },
  ): Observable<{ enrolled: boolean; class: ClassItem }> {
    return this.http.post<{ enrolled: boolean; class: ClassItem }>(
      `${this.api}/classes/${classId}/learners`,
      { learner_id: learnerId, ...(enrolment ?? {}) },
    );
  }

  // Enrol several learners at once (Batch 13 fix 18): already-enrolled
  // learners come back in `skipped`, never as an error.
  enrolLearners(
    classId: number,
    learnerIds: number[],
    enrolment?: {
      transfer_in?: boolean;
      enrolled_on?: string;
      previous_school?: string;
    },
  ): Observable<{ enrolled: number[]; skipped: number[]; class: ClassItem }> {
    return this.http.post<{ enrolled: number[]; skipped: number[]; class: ClassItem }>(
      `${this.api}/classes/${classId}/learners/bulk`,
      { learner_ids: learnerIds, ...(enrolment ?? {}) },
    );
  }

  // Change an enrolment: flag a transferee, correct dates or schools,
  // or mark the learner transferred out (null last day reinstates them).
  patchEnrolment(
    classId: number,
    learnerId: number,
    patch: {
      transfer_in?: boolean;
      enrolled_on?: string | null;
      previous_school?: string | null;
      transferred_out_on?: string | null;
      transfer_to_school?: string | null;
    },
  ): Observable<{ class: ClassItem }> {
    return this.http.patch<{ class: ClassItem }>(
      `${this.api}/classes/${classId}/learners/${learnerId}`,
      patch,
    );
  }

  removeLearner(
    classId: number,
    learnerId: number,
  ): Observable<{ removed: boolean; class: ClassItem }> {
    return this.http.delete<{ removed: boolean; class: ClassItem }>(
      `${this.api}/classes/${classId}/learners/${learnerId}`,
    );
  }

  // ---------- Meetings and schedules ----------

  meetings(filters: { class_id?: number | null; day_of_week?: number | null } = {}): Observable<{
    items: Meeting[];
  }> {
    return this.http.get<{ items: Meeting[] }>(`${this.api}/meetings`, {
      params: toParams(filters),
    });
  }

  createMeeting(form: MeetingForm): Observable<MeetingCreateResult> {
    return this.http.post<MeetingCreateResult>(`${this.api}/meetings`, form);
  }

  updateMeeting(
    id: number,
    form: MeetingForm,
  ): Observable<MeetingCreateResult> {
    return this.http.patch<MeetingCreateResult>(
      `${this.api}/meetings/${id}`,
      form,
    );
  }

  deleteMeeting(id: number, wholeWeek = false): Observable<{ deleted: number; message?: string }> {
    return this.http.delete<{ deleted: number; message?: string }>(`${this.api}/meetings/${id}`, {
      params: toParams({ whole_week: wholeWeek ? 'true' : '' }),
    });
  }

  schedule(weekStart: string, academicYear?: string): Observable<ScheduleResponse> {
    return this.http.get<ScheduleResponse>(`${this.api}/schedules`, {
      params: toParams({ week_start: weekStart, academic_year: academicYear ?? '' }),
    });
  }

  // Downloads the week's timetable as a CSV file.
  exportScheduleCsv(weekStart: string, academicYear?: string): void {
    this.http
      .get(`${this.api}/schedules`, {
        params: toParams({ week_start: weekStart, academic_year: academicYear ?? '', format: 'csv' }),
        responseType: 'blob',
      })
      .subscribe({
        next: (blob) => downloadBlob(blob, `timetable-${weekStart}.csv`),
      });
  }
}
