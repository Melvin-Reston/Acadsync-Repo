// Classes & Sections: the teacher's own subjects, classes, sections and learners.
// Grouped by subject, like the earlier Classes & Sections design: one card per subject
// with its sections inside. Learners live here too, so student counts are real and
// Batch 3 (Attendance) has a roster to work from.
import { Component, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { forkJoin, Observable, of } from 'rxjs';
import { catchError, map } from 'rxjs/operators';
import { errorMessage, fieldErrors, time12 } from '../../../core/helpers';
import { BulkEnrolResult, BulkUploadResult, ClassItem, ClassLearner, FieldErrors, Learner, Subject } from '../../../core/models';
import { ClassesService, ClassForm, LearnerForm, OfferedStrand } from '../../../core/classes.service';
import { ViewingYearService } from '../../../core/viewing-year.service';
import { ToastService } from '../../../core/toast.service';
import { DropdownComponent, DropdownOption } from '../../../shared/dropdown.component';
import { IconComponent } from '../../../shared/icon.component';
import { MenuComponent, MenuItem } from '../../../shared/menu.component';
import { ModalComponent } from '../../../shared/modal.component';
import { QrCardComponent, QrLearner } from '../../../shared/qr-card.component';

interface SubjectGroup {
  subjectId: number;
  subjectName: string;
  gradeLevel: number;
  classes: ClassItem[];
  students: number;
}

type DeleteTarget =
  | { kind: 'class'; item: ClassItem }
  | { kind: 'learner'; item: Learner }
  | { kind: 'subject'; item: Subject }
  | { kind: 'strand'; item: OfferedStrand };

@Component({
  selector: 'app-teacher-classes',
  imports: [FormsModule, DropdownComponent, IconComponent, MenuComponent, ModalComponent, QrCardComponent],
  templateUrl: './classes.component.html',
  styleUrl: './classes.component.css',
})
export class TeacherClassesComponent {
  private readonly classesService = inject(ClassesService);
  protected readonly year = inject(ViewingYearService);
  private readonly toast = inject(ToastService);

  protected readonly classes = signal<ClassItem[]>([]);
  protected readonly subjects = signal<Subject[]>([]);
  protected readonly learners = signal<Learner[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal('');
  // The academic year a load is already in flight for (see load()).
  private loadingYear: string | null = null;
  protected readonly saving = signal(false);
  protected readonly formErrors = signal<FieldErrors>({});

  protected readonly tab = signal<'classes' | 'learners'>('classes');
  protected readonly view = signal<'tiles' | 'list'>('tiles');
  protected readonly search = signal('');
  protected readonly gradeFilter = signal<number | ''>('');
  protected readonly learnerSearch = signal('');

  // Checkbox selection on the Learners tab for deleting several learners
  // at once. The selection is by learner id, so it survives a search or a
  // class filter; the confirm step always names exactly who will be deleted.
  protected readonly selectedLearnerIds = signal<Set<number>>(new Set());
  protected readonly bulkDeleteConfirm = signal(false);
  protected readonly bulkDeleting = signal(false);
  protected readonly bulkDeleteResult = signal<{
    deleted: string[];
    refused: { name: string; reason: string }[];
  } | null>(null);

  // The Learners tab shows the whole school directory, or the roster of one
  // class when a class is picked. '' means the whole directory.
  protected readonly rosterClassId = signal<number | ''>('');
  protected readonly rosterClassLearners = signal<ClassLearner[]>([]);

  // Which tab of the Add learner modal is showing. Editing a learner is
  // always the individual form — bulk upload only makes sense when adding.
  protected readonly learnerTab = signal<'individual' | 'bulk'>('individual');
  // Bulk upload (CSV) of learners into the school directory (the Bulk tab
  // of the Add learner modal; the Upload CSV button opens the same modal).
  protected readonly uploadResult = signal<BulkUploadResult | null>(null);
  protected readonly uploading = signal(false);
  protected uploadFile: File | null = null;

  // The 3-dots actions on a learner row: QR Card, Edit, Delete. On a class
  // roster (a class picked on the Learners tab) the menu also offers
  // transfer details and marking the learner transferred out, and
  // "Remove from class" — removing is for a learner added by mistake;
  // a learner who left goes through Mark transferred out, so their past
  // attendance and grades stay on record.
  protected learnerMenuItemsFor(learner: {
    transfer_in?: boolean;
    transferred_out_on?: string | null;
  }): MenuItem[] {
    const items: MenuItem[] = [
      { value: 'qr', label: 'QR Card' },
      { value: 'edit', label: 'Edit' },
      { value: 'delete', label: 'Delete', danger: true },
    ];
    if (this.rosterClassId() !== '') {
      items.push({ value: 'transfer', label: 'Transfer details' });
      items.push(
        learner.transferred_out_on
          ? { value: 'undo-out', label: 'Undo transferred out' }
          : { value: 'mark-out', label: 'Mark transferred out', danger: true },
      );
      items.push({ value: 'remove', label: 'Remove from class', danger: true });
    }
    return items;
  };

  protected readonly expandedSubject = signal<number | null>(null);
  protected readonly expandedDetail = signal<{
    classId: number;
    classLabel: string;
    learners: ClassLearner[];
    meetings: { day_name: string; start_time: string; end_time: string; room: string }[];
  } | null>(null);

  // The learner whose QR pass card is open (with the class it is shown for).
  protected readonly qrLearner = signal<{ learner: QrLearner; classLabel: string } | null>(null);

  // Add / edit class
  protected readonly classFormOpen = signal(false);
  protected editingClass: ClassItem | null = null;
  protected subjectChoice: 'existing' | 'new' = 'existing';
  protected formSubjectId: number | null = null;
  protected formNewSubject = '';
  protected formGrade: number | '' = 10;
  // Senior high strand, asked only when the class is Grade 11 or 12.
  protected formStrand = '';
  protected formSection = '';
  protected formRoom = '';
  protected formYear = '';

  // Manage subjects
  protected readonly subjectsOpen = signal(false);
  protected newSubjectName = '';
  protected newSubjectGrade: number | '' = 10;
  // The subject group decides the default weights under DO 015 (core
  // 20/50/30, MAPEH and EPP/TLE 20/60/20). It is guessed from the name as
  // the teacher types, until the teacher picks one.
  protected newSubjectGroup: 'core' | 'mapeh' | 'epp_tle' = 'core';
  protected newSubjectGroupTouched = false;
  protected editingSubjectId: number | null = null;
  protected editingSubjectName = '';
  protected editingSubjectGroup: 'core' | 'mapeh' | 'epp_tle' = 'core';

  // Enrol learners into a class
  protected readonly enrolClass = signal<ClassItem | null>(null);
  // The ids already enrolled in the open modal's class — only used to keep
  // them out of the "Enrol a learner" picker. The roster itself lives on
  // the Learners tab, not in the modal.
  protected readonly enrolledLearnerIds = signal<Set<number>>(new Set());
  protected enrolLearnerIds: number[] = [];
  // Short result line after a bulk enrol, e.g. "3 enrolled." Cleared
  // when the modal opens and whenever the selection changes.
  protected readonly enrolResult = signal('');
  protected quickFirst = '';
  protected quickLast = '';
  protected quickId = '';
  protected quickSex: 'Male' | 'Female' = 'Female';
  protected quickBirthdate = '';
  // Transferee-in enrolment: the first day in this class and the school
  // the learner came from. The first day defaults to today.
  protected enrolTransferIn = false;
  protected enrolFirstDay = '';
  protected enrolPreviousSchool = '';
  // Bulk-add into this class by CSV (same file as the directory upload):
  // preview first, then enrol. Nothing is saved while a row is invalid.
  protected enrolCsvFile: File | null = null;
  protected readonly enrolCsvPreview = signal<BulkEnrolResult | null>(null);
  protected readonly enrolCsvDone = signal<BulkEnrolResult | null>(null);
  protected readonly enrolCsvBusy = signal(false);
  protected readonly enrolCsvError = signal('');

  // Transfer details for one enrolment on the Learners tab roster.
  protected readonly transferFormOpen = signal(false);
  protected transferLearner: ClassLearner | null = null;
  protected transferFlag = false;
  protected transferFirstDay = '';
  protected transferPreviousSchool = '';
  protected transferLastDay = '';
  protected transferToSchool = '';

  // Add / edit learner
  protected readonly learnerFormOpen = signal(false);
  protected editingLearner: Learner | null = null;
  protected learnerFirst = '';
  protected learnerMiddle = '';
  protected learnerLast = '';
  protected learnerIdText = '';
  protected learnerSex: 'Male' | 'Female' = 'Female';
  protected learnerBirthdate = '';

  // Delete confirmation
  protected readonly deleteTarget = signal<DeleteTarget | null>(null);

  protected readonly time12 = time12;

  protected readonly filteredClasses = computed(() => {
    const query = this.search().trim().toLowerCase();
    return this.classes().filter((klass) => {
      if (this.gradeFilter() !== '' && klass.grade_level !== this.gradeFilter()) return false;
      if (!query) return true;
      return `${klass.subject_name} ${klass.section_name} ${klass.room}`
        .toLowerCase()
        .includes(query);
    });
  });

  protected readonly groups = computed<SubjectGroup[]>(() => {
    const bySubject = new Map<number, SubjectGroup>();
    for (const klass of this.filteredClasses()) {
      let group = bySubject.get(klass.subject_id);
      if (!group) {
        group = {
          subjectId: klass.subject_id,
          subjectName: klass.subject_name,
          gradeLevel: klass.grade_level,
          classes: [],
          students: 0,
        };
        bySubject.set(klass.subject_id, group);
      }
      group.classes.push(klass);
      group.students += klass.learner_count;
    }
    return [...bySubject.values()].sort((a, b) => a.subjectName.localeCompare(b.subjectName));
  });

  protected readonly grades = computed(() => {
    const grades = new Set(this.classes().map((klass) => klass.grade_level));
    return [...grades].sort((a, b) => a - b);
  });

  protected readonly totalStudents = computed(() =>
    this.classes().reduce((sum, klass) => sum + klass.learner_count, 0),
  );

  protected readonly filteredLearners = computed(() => {
    const query = this.learnerSearch().trim().toLowerCase();
    if (!query) return this.learners();
    return this.learners().filter((learner) =>
      `${learner.first_name} ${learner.last_name} ${learner.learner_id}`
        .toLowerCase()
        .includes(query),
    );
  });

  protected readonly availableLearners = computed(() => {
    const enrolled = this.enrolledLearnerIds();
    return this.learners().filter((learner) => !enrolled.has(learner.id));
  });

  // The class picker on the Learners tab: the whole directory, or one class.
  protected readonly rosterOptions = computed<DropdownOption[]>(() => [
    { value: '', label: 'All learners' },
    ...this.classes().map((klass) => ({
      value: klass.id,
      label: `${klass.subject_name} · ${klass.section_name}`,
      sub: `Grade ${klass.grade_level} · AY ${klass.academic_year}`,
    })),
  ]);

  // The rows of the Learners tab: the whole school directory, or the roster
  // of the picked class. Both carry birthdate and school; roster rows
  // also carry the enrolment fields, for the transfer pills and menu.
  protected readonly rosterRows = computed(() => {
    const query = this.learnerSearch().trim().toLowerCase();
    const rows =
      this.rosterClassId() === ''
        ? this.learners()
        : this.rosterClassLearners();
    const mapped = rows.map((learner) => ({
      id: learner.id,
      first_name: learner.first_name,
      middle_name: learner.middle_name ?? null,
      last_name: learner.last_name,
      learner_id: learner.learner_id,
      sex: learner.sex,
      birthdate: learner.birthdate,
      school_name: learner.school_name,
      transfer_in: (learner as ClassLearner).transfer_in ?? false,
      enrolled_on: (learner as ClassLearner).enrolled_on ?? null,
      transferred_out_on: (learner as ClassLearner).transferred_out_on ?? null,
      previous_school: (learner as ClassLearner).previous_school ?? null,
      transfer_to_school: (learner as ClassLearner).transfer_to_school ?? null,
    }));
    if (!query) return mapped;
    return mapped.filter((learner) =>
      `${learner.first_name} ${learner.last_name} ${learner.learner_id} ${learner.school_name}`
        .toLowerCase()
        .includes(query),
    );
  });

  // The selected learners, by name, for the bulk-delete confirm step.
  // Resolved from both lists, since a roster row may not be in the
  // directory list when a class is picked. Only the fields the confirm
  // step and the delete calls need are kept.
  protected readonly selectedLearners = computed(() => {
    const byId = new Map<
      number,
      { id: number; first_name: string; last_name: string; learner_id: string }
    >();
    for (const learner of this.learners()) byId.set(learner.id, learner);
    for (const learner of this.rosterClassLearners()) byId.set(learner.id, learner);
    return [...this.selectedLearnerIds()]
      .map((id) => byId.get(id))
      .filter(
        (
          learner,
        ): learner is { id: number; first_name: string; last_name: string; learner_id: string } =>
          !!learner,
      );
  });

  // The header checkbox: checked when every shown row is selected,
  // indeterminate when only some are. It covers the rows on screen —
  // the search and class filter decide which rows those are.
  protected readonly allVisibleSelected = computed(() => {
    const rows = this.rosterRows();
    return rows.length > 0 && rows.every((row) => this.selectedLearnerIds().has(row.id));
  });

  protected readonly someVisibleSelected = computed(() =>
    this.rosterRows().some((row) => this.selectedLearnerIds().has(row.id)),
  );

  protected readonly gradeOptions = computed<DropdownOption[]>(() => [
    { value: '', label: 'All grades' },
    ...this.grades().map((grade) => ({ value: grade, label: `Grade ${grade}` })),
  ]);

  protected readonly gradeLevelOptions: DropdownOption[] = [7, 8, 9, 10, 11, 12].map((grade) => ({
    value: grade,
    label: `Grade ${grade}`,
  }));

  // The strands this school offers, from the API: the seven DepEd strands
  // seeded on first read, plus any the school added, minus any it removed.
  // The value is what the API stores. When the class being edited carries a
  // strand the school no longer offers, it stays as a choice so the edit
  // does not force a change.
  protected readonly strands = signal<OfferedStrand[]>([]);
  protected readonly strandOptions = computed<DropdownOption[]>(() => {
    const options = this.strands().map((strand) => ({ value: strand.code, label: strand.label }));
    const editing = this.formStrand;
    if (editing && !options.some((option) => option.value === editing)) {
      options.push({ value: editing, label: this.depedStrandLabel(editing) });
    }
    return options;
  });

  // The DepEd label for a strand code, for a strand no longer on the
  // school's offered list. A school's own strand shows its code.
  protected depedStrandLabel(code: string): string {
    const labels: Record<string, string> = {
      STEM: 'STEM',
      ABM: 'ABM',
      HUMSS: 'HUMSS',
      GAS: 'GAS',
      TVL: 'TVL',
      ARTS_DESIGN: 'Arts and Design',
      SPORTS: 'Sports',
    };
    return labels[code] ?? code;
  }

  protected readonly subjectOptions = computed<DropdownOption[]>(() =>
    this.subjects().map((subject) => ({
      value: subject.id,
      label: `${subject.name} · Grade ${subject.grade_level}`,
      sub: `${subject.class_count} ${subject.class_count === 1 ? 'class' : 'classes'}`,
    })),
  );

  protected readonly sexOptions: DropdownOption[] = [
    { value: 'Female', label: 'Female' },
    { value: 'Male', label: 'Male' },
  ];

  protected readonly subjectGroupOptions: DropdownOption[] = [
    { value: 'core', label: 'Core' },
    { value: 'mapeh', label: 'MAPEH' },
    { value: 'epp_tle', label: 'EPP/TLE' },
  ];

  protected readonly enrolLearnerOptions = computed<DropdownOption[]>(() =>
    this.availableLearners().map((learner) => ({
      value: learner.id,
      label: `${learner.last_name}, ${learner.first_name}`,
      sub: learner.learner_id,
    })),
  );

  // "Last, First Middle", with the middle name or initial only when one
  // is on file. Dropdowns, initials and QR cards keep the short form.
  protected fullLearnerName(learner: {
    first_name: string;
    middle_name?: string | null;
    last_name: string;
  }): string {
    return `${learner.last_name}, ${learner.first_name}${learner.middle_name ? ` ${learner.middle_name}` : ''}`;
  }

  protected initialsOf(learner: { first_name: string; last_name: string }): string {
    return `${learner.first_name[0] ?? ''}${learner.last_name[0] ?? ''}`.toUpperCase();
  }

  protected onRosterClassChange(value: number | '' | null): void {
    const classId = value ?? '';
    this.rosterClassId.set(classId);
    if (classId === '') {
      this.rosterClassLearners.set([]);
      return;
    }
    this.classesService.classLearners(classId).subscribe({
      next: (response) => this.rosterClassLearners.set(response.items),
      error: (error) => this.error.set(errorMessage(error)),
    });
  }

  protected learnerMenuAction(
    action: string,
    learner: {
      id: number;
      first_name: string;
      middle_name?: string | null;
      last_name: string;
      learner_id: string;
      sex: 'Male' | 'Female';
      birthdate: string | null;
      school_name: string;
      transfer_in?: boolean;
      transferred_out_on?: string | null;
    },
  ): void {
    if (action === 'qr') {
      this.qrLearner.set({ learner, classLabel: '' });
      return;
    }
    if (action === 'edit') {
      this.openEditLearner(learner as Learner);
      return;
    }
    if (action === 'transfer') {
      this.openTransferDetails(learner.id, false);
      return;
    }
    if (action === 'mark-out') {
      this.openTransferDetails(learner.id, true);
      return;
    }
    if (action === 'undo-out') {
      this.undoTransferredOut(learner.id);
      return;
    }
    if (action === 'remove') {
      this.removeFromClass(learner.id);
      return;
    }
    if (action === 'delete') {
      this.deleteTarget.set({ kind: 'learner', item: learner as Learner });
    }
  }

  // Today's date for a date input, in the browser's local calendar.
  private todayText(): string {
    const now = new Date();
    const pad = (value: number): string => String(value).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  }

  // The transfer-details modal for one enrolment. Marking transferred out
  // pre-fills the last day with today; the teacher still confirms it.
  protected openTransferDetails(learnerId: number, markOut: boolean): void {
    const classId = this.rosterClassId();
    if (classId === '') return;
    const learner = this.rosterClassLearners().find((row) => row.id === learnerId);
    if (!learner) return;
    this.transferLearner = learner;
    this.transferFlag = learner.transfer_in ?? false;
    this.transferFirstDay = learner.enrolled_on ?? this.todayText();
    this.transferPreviousSchool = learner.previous_school ?? '';
    this.transferLastDay = learner.transferred_out_on ?? (markOut ? this.todayText() : '');
    this.transferToSchool = learner.transfer_to_school ?? '';
    this.formErrors.set({});
    this.transferFormOpen.set(true);
  }

  // Save the transfer details for the open modal's enrolment. Blank
  // dates and schools are sent as null, which clears them.
  protected saveTransferDetails(): void {
    const classId = this.rosterClassId();
    const learner = this.transferLearner;
    if (classId === '' || !learner) return;
    this.saving.set(true);
    this.classesService
      .patchEnrolment(classId, learner.id, {
        transfer_in: this.transferFlag,
        enrolled_on: this.transferFirstDay || null,
        previous_school: this.transferPreviousSchool.trim() || null,
        transferred_out_on: this.transferLastDay || null,
        transfer_to_school: this.transferToSchool.trim() || null,
      })
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.transferFormOpen.set(false);
          this.transferLearner = null;
          this.onRosterClassChange(classId);
          this.toast.success('Transfer details saved.');
        },
        error: (error) => {
          this.saving.set(false);
          this.formErrors.set(fieldErrors(error));
          this.error.set(errorMessage(error));
        },
      });
  }

  // Reinstate a learner marked transferred out: the last day and the
  // school they went to are cleared, and the roll and SF2 include them
  // again across their enrolment window.
  protected undoTransferredOut(learnerId: number): void {
    const classId = this.rosterClassId();
    if (classId === '') return;
    this.classesService
      .patchEnrolment(classId, learnerId, { transferred_out_on: null, transfer_to_school: null })
      .subscribe({
        next: () => {
          this.toast.success('Learner reinstated in the class.');
          this.onRosterClassChange(classId);
        },
        error: (error) => this.error.set(errorMessage(error)),
      });
  }

  // Unenrol a learner from the class picked on the Learners tab. The old
  // modal Remove button did this with no confirmation, so neither does this.
  protected removeFromClass(learnerId: number): void {
    const classId = this.rosterClassId();
    if (classId === '') return;
    this.classesService.removeLearner(classId, learnerId).subscribe({
      next: () => {
        this.toast.success('Learner removed from the class.');
        this.load();
      },
      error: (error) => this.error.set(errorMessage(error)),
    });
  }

  // ---------- Bulk upload ----------

  protected openUpload(): void {
    this.uploadFile = null;
    this.uploadResult.set(null);
    this.error.set('');
    this.learnerTab.set('bulk');
    this.learnerFormOpen.set(true);
  }

  protected onUploadFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.uploadFile = input.files?.[0] ?? null;
    this.uploadResult.set(null);
  }

  protected downloadUploadTemplate(): void {
    this.classesService.downloadLearnerTemplate();
  }

  protected uploadCsv(): void {
    if (!this.uploadFile) return;
    this.uploading.set(true);
    this.classesService.uploadLearners(this.uploadFile).subscribe({
      next: (result) => {
        this.uploading.set(false);
        this.uploadResult.set(result);
        this.uploadFile = null;
        this.toast.success(
          `${result.summary.added} added, ${result.summary.skipped} skipped, ${result.summary.failed} with errors.`,
        );
        this.load();
      },
      error: (error) => {
        this.uploading.set(false);
        this.error.set(errorMessage(error));
      },
    });
  }

  constructor() {
    // The list follows the year in the top bar; the server filters it.
    effect(() => {
      if (this.year.selectedYear() || this.year.loaded()) this.load();
    });
  }

  protected load(): void {
    // The viewing-year effect fires when either the selected year or the
    // loaded flag changes, which can be the same year twice on first
    // render — loading the classes, subjects and learners twice for it
    // is wasted work (and on the free tiers, wasted wake-ups). While a
    // load for a year is in flight, a second call for the same year is
    // ignored; the guard clears when the load settles, so Refresh and
    // later saves still reload.
    const yearKey = this.year.selectedYear() ?? '';
    if (yearKey === this.loadingYear) return;
    this.loadingYear = yearKey;
    this.loading.set(true);
    this.classesService.classes({ academic_year: this.year.selectedYear() ?? '' }).subscribe({
      next: (response) => {
        this.loadingYear = null;
        this.classes.set(response.items);
        this.loading.set(false);
      },
      error: (error) => {
        this.loadingYear = null;
        this.loading.set(false);
        this.error.set(errorMessage(error));
      },
    });
    this.classesService.subjects().subscribe({
      next: (response) => this.subjects.set(response.items),
      error: () => undefined,
    });
    this.loadStrands();
    this.classesService.learners().subscribe({
      next: (response) => this.learners.set(response.items),
      error: () => undefined,
    });
    // A class roster showing on the Learners tab is re-read after any change.
    if (this.rosterClassId() !== '') {
      this.onRosterClassChange(this.rosterClassId());
    }
  }

  protected toggleSubject(subjectId: number): void {
    this.expandedSubject.set(this.expandedSubject() === subjectId ? null : subjectId);
  }

  protected toggleDetail(klass: ClassItem): void {
    if (this.expandedDetail()?.classId === klass.id) {
      this.expandedDetail.set(null);
      return;
    }
    this.classesService.classDetail(klass.id).subscribe({
      next: (response) =>
        this.expandedDetail.set({
          classId: klass.id,
          classLabel: `${response.class.subject_name} · ${response.class.section_name}`,
          learners: response.class.learners,
          meetings: response.class.meetings,
        }),
      error: (error) => this.error.set(errorMessage(error)),
    });
  }

  // ---------- Class form ----------

  protected openAddClass(): void {
    this.editingClass = null;
    this.subjectChoice = this.subjects().length > 0 ? 'existing' : 'new';
    this.formSubjectId = this.subjects()[0]?.id ?? null;
    this.formNewSubject = '';
    this.formGrade = 10;
    this.formStrand = '';
    this.formSection = '';
    this.formRoom = '';
    // A new class is filed under the current year, not the year being viewed.
    this.formYear = this.year.currentYear() ?? '';
    this.formErrors.set({});
    this.classFormOpen.set(true);
  }

  protected openEditClass(klass: ClassItem): void {
    this.editingClass = klass;
    this.subjectChoice = 'existing';
    this.formSubjectId = klass.subject_id;
    this.formNewSubject = '';
    this.formGrade = klass.grade_level;
    this.formStrand = klass.strand ?? '';
    this.formSection = klass.section_name;
    this.formRoom = klass.room;
    this.formYear = klass.academic_year;
    this.formErrors.set({});
    this.classFormOpen.set(true);
  }

  protected chosenSubject(): Subject | undefined {
    return this.subjects().find((subject) => subject.id === this.formSubjectId);
  }

  // The grade the class will be filed under: the chosen subject's grade,
  // or the grade picked for a new subject.
  protected formGradeLevel(): number {
    return this.subjectChoice === 'existing'
      ? (this.chosenSubject()?.grade_level ?? Number(this.formGrade))
      : Number(this.formGrade);
  }

  protected strandLabel(code: string | null): string {
    if (!code) return '';
    return this.strandOptions().find((option) => option.value === code)?.label ?? this.depedStrandLabel(code);
  }

  // The strand shown on a subject card: only when every section of the
  // subject is in the same strand. Mixed strands show nothing there —
  // each section's strand is on its own detail row.
  protected groupStrand(group: SubjectGroup): string {
    if (group.gradeLevel < 11) return '';
    const strands = new Set(group.classes.map((klass) => klass.strand).filter(Boolean));
    return strands.size === 1 ? this.strandLabel([...strands][0] ?? null) : '';
  }

  protected saveClass(): void {
    const grade = this.formGradeLevel();
    // The strand field only shows for Grades 11 and 12; the server
    // refuses a senior high class with no strand, so stop here too.
    if (grade >= 11 && !this.formStrand) {
      this.formErrors.set({ strand: 'Choose a strand for a Grade 11 or 12 class.' });
      return;
    }
    const form: ClassForm = {
      subject_id: this.subjectChoice === 'existing' ? this.formSubjectId : null,
      new_subject_name: this.formNewSubject.trim(),
      grade_level: grade,
      strand: grade >= 11 ? this.formStrand : null,
      section_name: this.formSection.trim(),
      room: this.formRoom.trim(),
      academic_year: this.formYear.trim(),
    };
    this.saving.set(true);
    const request = this.editingClass
      ? this.classesService.updateClass(this.editingClass.id, form)
      : this.classesService.createClass(form);
    request.subscribe({
      next: () => {
        this.saving.set(false);
        this.classFormOpen.set(false);
        this.toast.success(
          this.editingClass ? 'Class updated.' : 'Class added.',
        );
        this.load();
      },
      error: (error) => {
        this.saving.set(false);
        this.formErrors.set(fieldErrors(error));
        this.error.set(errorMessage(error));
      },
    });
  }

  // ---------- Subjects ----------

  protected openSubjects(): void {
    this.newSubjectName = '';
    this.newSubjectGrade = 10;
    this.newSubjectGroup = 'core';
    this.newSubjectGroupTouched = false;
    this.editingSubjectId = null;
    this.editingSubjectName = '';
    this.editingSubjectGroup = 'core';
    this.formErrors.set({});
    this.subjectsOpen.set(true);
  }

  // ---------- Strands ----------

  protected readonly strandsOpen = signal(false);
  protected newStrandName = '';

  protected openStrands(): void {
    this.newStrandName = '';
    this.formErrors.set({});
    this.strandsOpen.set(true);
  }

  // Refresh the offered strands after an add or a remove, so the class
  // form's strand list and the card labels follow at once.
  protected loadStrands(): void {
    this.classesService.strands().subscribe({
      next: (response) => this.strands.set(response.items),
      error: () => undefined,
    });
  }

  protected addStrand(): void {
    if (!this.newStrandName.trim()) return;
    this.saving.set(true);
    this.classesService.addStrand(this.newStrandName.trim()).subscribe({
      next: () => {
        this.saving.set(false);
        this.newStrandName = '';
        this.toast.success('Strand added.');
        this.loadStrands();
      },
      error: (error) => {
        this.saving.set(false);
        this.formErrors.set(fieldErrors(error));
        this.error.set(errorMessage(error));
      },
    });
  }

  // The group a subject belongs to, guessed from its name (Music and Arts
  // is MAPEH). The teacher can always pick another group.
  protected detectSubjectGroup(name: string): 'core' | 'mapeh' | 'epp_tle' {
    const lower = name.toLowerCase();
    if (
      lower.includes('music') || lower.includes('arts') ||
      lower.includes('physical education') || lower.includes('health') ||
      lower === 'pe' || lower.startsWith('pe ') || lower.endsWith(' pe')
    ) {
      return 'mapeh';
    }
    if (
      lower.startsWith('epp') || lower.includes(' epp') ||
      lower.startsWith('tle') || lower.includes(' tle') || lower.endsWith('tle')
    ) {
      return 'epp_tle';
    }
    return 'core';
  }

  protected onNewSubjectNameChange(): void {
    if (!this.newSubjectGroupTouched) {
      this.newSubjectGroup = this.detectSubjectGroup(this.newSubjectName);
    }
  }

  protected subjectGroupLabel(group: string): string {
    if (group === 'mapeh') return 'MAPEH';
    if (group === 'epp_tle') return 'EPP/TLE';
    return 'Core';
  }

  protected addSubject(): void {
    if (!this.newSubjectName.trim() || this.newSubjectGrade === '') return;
    this.saving.set(true);
    this.classesService
      .createSubject({ name: this.newSubjectName.trim(), grade_level: Number(this.newSubjectGrade), group: this.newSubjectGroup })
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.newSubjectName = '';
          this.newSubjectGroup = 'core';
          this.newSubjectGroupTouched = false;
          this.toast.success('Subject added.');
          this.load();
        },
        error: (error) => {
          this.saving.set(false);
          this.formErrors.set(fieldErrors(error));
          this.error.set(errorMessage(error));
        },
      });
  }

  protected startEditSubject(subject: Subject): void {
    this.editingSubjectId = subject.id;
    this.editingSubjectName = subject.name;
    this.editingSubjectGroup = subject.group;
  }

  protected saveSubjectName(subject: Subject): void {
    if (!this.editingSubjectName.trim()) return;
    this.saving.set(true);
    this.classesService
      .updateSubject(subject.id, {
        name: this.editingSubjectName.trim(),
        grade_level: subject.grade_level,
        group: this.editingSubjectGroup,
      })
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.editingSubjectId = null;
          this.toast.success('Subject updated.');
          this.load();
        },
        error: (error) => {
          this.saving.set(false);
          this.formErrors.set(fieldErrors(error));
          this.error.set(errorMessage(error));
        },
      });
  }

  // ---------- Enrolment ----------

  protected openEnrol(klass: ClassItem): void {
    this.enrolClass.set(klass);
    this.enrolLearnerIds = [];
    this.enrolResult.set('');
    this.quickFirst = '';
    this.quickLast = '';
    this.quickId = '';
    this.quickSex = 'Female';
    this.quickBirthdate = '';
    this.enrolTransferIn = false;
    this.enrolFirstDay = this.todayText();
    this.enrolPreviousSchool = '';
    this.enrolCsvFile = null;
    this.enrolCsvPreview.set(null);
    this.enrolCsvDone.set(null);
    this.enrolCsvError.set('');
    this.formErrors.set({});
    this.refreshEnrolledIds(klass.id);
  }

  private refreshEnrolledIds(classId: number): void {
    this.classesService.classLearners(classId).subscribe({
      next: (response) =>
        this.enrolledLearnerIds.set(new Set(response.items.map((learner) => learner.id))),
      error: (error) => this.error.set(errorMessage(error)),
    });
  }

  // The enrolment fields for the open enrol modal: only when the
  // learner is flagged as transferred in, with the first day defaulting
  // to today when the teacher leaves it blank.
  private enrolmentFields(): {
    transfer_in?: boolean;
    enrolled_on?: string;
    previous_school?: string;
  } {
    if (!this.enrolTransferIn) return {};
    return {
      transfer_in: true,
      enrolled_on: this.enrolFirstDay || undefined,
      previous_school: this.enrolPreviousSchool.trim() || undefined,
    };
  }

  protected enrolSelected(): void {
    const klass = this.enrolClass();
    if (!klass || this.enrolLearnerIds.length === 0) return;
    this.saving.set(true);
    this.classesService.enrolLearners(klass.id, this.enrolLearnerIds, this.enrolmentFields()).subscribe({
      next: (response) => {
        this.saving.set(false);
        this.enrolLearnerIds = [];
        const enrolled = response.enrolled.length;
        const skipped = response.skipped.length;
        this.enrolResult.set(
          skipped > 0
            ? `${enrolled} enrolled, ${skipped} already enrolled.`
            : `${enrolled} enrolled.`,
        );
        this.refreshEnrolledIds(klass.id);
        this.load();
      },
      error: (error) => {
        this.saving.set(false);
        this.formErrors.set(fieldErrors(error));
        this.error.set(errorMessage(error));
      },
    });
  }

  protected onEnrolSelectionChange(): void {
    this.enrolResult.set('');
  }

  protected onEnrolCsvSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.enrolCsvFile = input.files?.[0] ?? null;
    this.enrolCsvPreview.set(null);
    this.enrolCsvDone.set(null);
    this.enrolCsvError.set('');
  }

  protected previewEnrolCsv(): void {
    const klass = this.enrolClass();
    if (!klass || !this.enrolCsvFile) return;
    this.enrolCsvBusy.set(true);
    this.classesService.uploadClassLearners(klass.id, this.enrolCsvFile, true, this.enrolmentFields()).subscribe({
      next: (result) => {
        this.enrolCsvBusy.set(false);
        this.enrolCsvPreview.set(result);
        this.enrolCsvDone.set(null);
      },
      error: (error) => {
        this.enrolCsvBusy.set(false);
        this.enrolCsvError.set(errorMessage(error));
      },
    });
  }

  protected confirmEnrolCsv(): void {
    const klass = this.enrolClass();
    const preview = this.enrolCsvPreview();
    if (!klass || !this.enrolCsvFile || !preview || preview.summary.failed > 0) return;
    this.enrolCsvBusy.set(true);
    this.classesService.uploadClassLearners(klass.id, this.enrolCsvFile, false, this.enrolmentFields()).subscribe({
      next: (result) => {
        this.enrolCsvBusy.set(false);
        this.enrolCsvDone.set(result);
        this.enrolCsvPreview.set(null);
        this.enrolCsvFile = null;
        this.toast.success(
          `${result.summary.added_enrolled} added and enrolled, ${result.summary.enrolled_existing} enrolled from the directory, ${result.summary.skipped} skipped.`,
        );
        this.refreshEnrolledIds(klass.id);
        this.load();
      },
      error: (error) => {
        this.enrolCsvBusy.set(false);
        this.enrolCsvError.set(errorMessage(error));
        const body = (error as { error?: BulkEnrolResult })?.error;
        if (body?.results) this.enrolCsvPreview.set(body);
      },
    });
  }

  protected quickAddLearner(): void {
    const klass = this.enrolClass();
    if (!klass || !this.quickFirst.trim() || !this.quickLast.trim() || !this.quickId.trim()) return;
    this.saving.set(true);
    this.classesService
      .createLearner({
        first_name: this.quickFirst.trim(),
        middle_name: '',
        last_name: this.quickLast.trim(),
        learner_id: this.quickId.trim(),
        sex: this.quickSex,
        birthdate: this.quickBirthdate || '',
      })
      .subscribe({
        next: (response) => {
          this.saving.set(false);
          this.quickFirst = '';
          this.quickLast = '';
          this.quickId = '';
          this.quickBirthdate = '';
          this.classesService.enrolLearner(klass.id, response.learner.id, this.enrolmentFields()).subscribe({
            next: () => {
              this.refreshEnrolledIds(klass.id);
              this.load();
            },
            error: (error) => this.error.set(errorMessage(error)),
          });
        },
        error: (error) => {
          this.saving.set(false);
          this.formErrors.set(fieldErrors(error));
          this.error.set(errorMessage(error));
        },
      });
  }

  // ---------- Learners ----------

  protected openAddLearner(): void {
    this.editingLearner = null;
    this.learnerFirst = '';
    this.learnerMiddle = '';
    this.learnerLast = '';
    this.learnerIdText = '';
    this.learnerSex = 'Female';
    this.learnerBirthdate = '';
    this.formErrors.set({});
    this.learnerTab.set('individual');
    this.learnerFormOpen.set(true);
  }

  protected openEditLearner(learner: Learner): void {
    this.editingLearner = learner;
    this.learnerFirst = learner.first_name;
    this.learnerMiddle = learner.middle_name ?? '';
    this.learnerLast = learner.last_name;
    this.learnerIdText = learner.learner_id;
    this.learnerSex = learner.sex;
    this.learnerBirthdate = learner.birthdate ?? '';
    this.formErrors.set({});
    this.learnerFormOpen.set(true);
  }

  protected saveLearner(): void {
    const form: LearnerForm = {
      first_name: this.learnerFirst.trim(),
      middle_name: this.learnerMiddle.trim(),
      last_name: this.learnerLast.trim(),
      learner_id: this.learnerIdText.trim(),
      sex: this.learnerSex,
      birthdate: this.learnerBirthdate || '',
    };
    this.saving.set(true);
    const request = this.editingLearner
      ? this.classesService.updateLearner(this.editingLearner.id, form)
      : this.classesService.createLearner(form);
    request.subscribe({
      next: () => {
        this.saving.set(false);
        this.learnerFormOpen.set(false);
        this.toast.success(this.editingLearner ? 'Learner updated.' : 'Learner added.');
        this.load();
      },
      error: (error) => {
        this.saving.set(false);
        this.formErrors.set(fieldErrors(error));
        this.error.set(errorMessage(error));
      },
    });
  }

  // ---------- Bulk delete ----------

  protected toggleLearnerSelected(id: number, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    const next = new Set(this.selectedLearnerIds());
    if (checked) next.add(id);
    else next.delete(id);
    this.selectedLearnerIds.set(next);
  }

  protected toggleSelectAllVisible(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    const next = new Set(this.selectedLearnerIds());
    for (const row of this.rosterRows()) {
      if (checked) next.add(row.id);
      else next.delete(row.id);
    }
    this.selectedLearnerIds.set(next);
  }

  protected clearSelection(): void {
    this.selectedLearnerIds.set(new Set());
  }

  // Deletes every selected learner through the same single-delete
  // endpoint as the row menu, one request per learner, and reports each
  // result: a learner who is enrolled or has records is refused by the
  // server with a plain reason and is kept, never silently dropped.
  protected confirmBulkDelete(): void {
    const targets = this.selectedLearners();
    if (targets.length === 0) return;
    this.bulkDeleting.set(true);
    forkJoin(
      targets.map((learner) =>
        this.classesService.deleteLearner(learner.id).pipe(
          map(() => ({ learner, ok: true as const, reason: '' })),
          catchError((error: unknown) =>
            of({ learner, ok: false as const, reason: errorMessage(error) }),
          ),
        ),
      ),
    ).subscribe({
      next: (results) => {
        this.bulkDeleting.set(false);
        this.bulkDeleteConfirm.set(false);
        this.bulkDeleteResult.set({
          deleted: results
            .filter((result) => result.ok)
            .map((result) => `${result.learner.first_name} ${result.learner.last_name}`),
          refused: results
            .filter((result) => !result.ok)
            .map((result) => ({
              name: `${result.learner.first_name} ${result.learner.last_name}`,
              reason: result.reason,
            })),
        });
        this.selectedLearnerIds.set(new Set());
        const deletedCount = results.filter((result) => result.ok).length;
        if (deletedCount > 0) {
          this.toast.success(
            `${deletedCount} ${deletedCount === 1 ? 'learner' : 'learners'} deleted.`,
          );
        }
        this.load();
      },
      error: (error: unknown) => {
        this.bulkDeleting.set(false);
        this.error.set(errorMessage(error));
      },
    });
  }

  // ---------- Delete ----------

  protected confirmDelete(): void {
    const target = this.deleteTarget();
    if (!target) return;
    const request: Observable<unknown> =
      target.kind === 'class'
        ? this.classesService.deleteClass(target.item.id)
        : target.kind === 'learner'
          ? this.classesService.deleteLearner(target.item.id)
          : target.kind === 'strand'
            ? this.classesService.removeStrand(target.item.id)
            : this.classesService.deleteSubject(target.item.id);
    request.subscribe({
      next: () => {
        this.deleteTarget.set(null);
        this.toast.success(target.kind === 'strand' ? 'Strand removed.' : 'Deleted.');
        this.load();
      },
      error: (error) => {
        this.deleteTarget.set(null);
        this.error.set(errorMessage(error));
      },
    });
  }

  protected deleteTitle(): string {
    const target = this.deleteTarget();
    if (!target) return '';
    if (target.kind === 'class') {
      return `Delete ${target.item.subject_name} · ${target.item.section_name}?`;
    }
    if (target.kind === 'learner') {
      return `Delete ${target.item.first_name} ${target.item.last_name}?`;
    }
    if (target.kind === 'strand') {
      return `Remove ${target.item.label} from the strands your school offers?`;
    }
    return `Delete ${target.item.name}?`;
  }

  protected deleteText(): string {
    const target = this.deleteTarget();
    if (!target) return '';
    if (target.kind === 'class') {
      return 'This removes the class, its enrolments and its meetings. This cannot be undone.';
    }
    if (target.kind === 'learner') {
      return 'This removes the learner from the school directory. A learner who is enrolled in a class, or who has attendance or grade records, cannot be deleted.';
    }
    if (target.kind === 'strand') {
      return 'New Grade 11 and 12 classes will no longer offer this strand. Classes already filed under it keep their strand.';
    }
    return 'A subject in use by a class cannot be deleted.';
  }
}
