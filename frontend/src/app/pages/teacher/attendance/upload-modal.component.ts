// The attendance upload modal: a CSV grid of past records for one class, for
// a teacher who joined AcadSync after classes started. The file is one row
// per learner and one column per date — the shape of a paper record book —
// and may span several months at once. The template download gives one
// month's school days; the upload accepts any dates. Nothing is saved
// until the teacher sees the preview and confirms: unknown Learner IDs and
// unrecognised marks block the upload, name mismatches and weekend or
// future dates are warnings, and the server reports every mark it skips
// (already saved, not a school day, after today) without overwriting
// anything already marked.
//
// The template's date headers are YYYY-MM-DD, but opening the template in
// Excel or Sheets and saving it again rewrites them in the spreadsheet's
// own date format (in the Philippines usually DD/MM/YYYY, as in
// 02/11/2026). The preview therefore accepts those rewritten headers and
// normalises them back to YYYY-MM-DD, so a file saved from Excel uploads
// as-is instead of being rejected for every date column.
import { Component, inject, input, OnInit, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  AttendanceImportRecord,
  AttendanceImportResult,
  AttendanceService,
} from '../../../core/attendance.service';
import { ToastService } from '../../../core/toast.service';
import { downloadBlob, errorMessage, manilaNow } from '../../../core/helpers';
import { AttendanceRow, AttendanceStatus } from '../../../core/models';
import { DropdownComponent, DropdownOption } from '../../../shared/dropdown.component';
import { IconComponent } from '../../../shared/icon.component';
import { ModalComponent } from '../../../shared/modal.component';

const STATUS_FROM_CELL: Record<string, AttendanceStatus> = {
  P: 'present',
  PRESENT: 'present',
  L: 'late',
  LATE: 'late',
  A: 'absent',
  ABSENT: 'absent',
  X: 'absent',
  E: 'excused',
  EXCUSED: 'excused',
};

const SKIP_REASON: Record<string, string> = {
  not_enrolled: 'Learner is not enrolled in this class.',
  duplicate_in_file: 'Listed twice in the file.',
  future_date: 'Date is after today.',
  not_a_school_day: 'Not a school day (weekend, holiday, or outside the first/last day of classes).',
  already_saved: 'That day already has a saved mark — left as it was.',
  outside_enrolment: 'Before the learner joined this class, or after they transferred out.',
};

interface UploadPreview {
  records: AttendanceImportRecord[];
  errors: string[];
  warnings: string[];
  counts: Record<AttendanceStatus, number>;
  learners: number;
  dates: number;
  months: string[];
}

// The same small quoted-CSV reader the manual-grades upload uses: commas
// and newlines inside quotes stay inside the cell, and CRLF files read
// the same as LF files.
function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (char === '\r') {
      // CRLF: the \n that follows ends the row.
    } else {
      cell += char;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const MONTH_NUMBERS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9,
  september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

function toIsoDate(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const fullYear = year < 100 ? 2000 + year : year;
  const date = new Date(Date.UTC(fullYear, month - 1, day));
  if (
    date.getUTCFullYear() !== fullYear ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${fullYear}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// Turns a date-column header into YYYY-MM-DD, or null when it is not a
// recognisable date. Accepts the template's own YYYY-MM-DD, the
// DD/MM/YYYY form Excel writes when a template is opened and saved again
// (02/11/2026), the same day/month with - or . separators, a two-digit
// year, month-name forms such as 02 Nov 2026 or Nov 2, 2026, and an Excel
// serial number. A slash date with both parts 12 or below is read as
// day/month, the Philippine order Excel uses here; when only one part can
// be a month, that reading wins (so 11/13/2026 is still November 13).
function normalizeDateHeader(value: string): string | null {
  let text = value.trim().replace(/^\uFEFF/, '').replace(/^'/, '').trim();
  if (!text) return null;
  // A time Excel may have appended to a saved date, e.g. "02/11/2026 00:00".
  text = text.replace(/\s+\d{1,2}:\d{2}(:\d{2})?(\s*[AP]M)?$/i, '').trim();

  // Excel serial date: days since 1899-12-30. Only a bare 5-digit number
  // can be one, so an ordinary header can never be mistaken for it.
  if (/^\d{5}$/.test(text)) {
    const serial = Number(text);
    if (serial >= 30000 && serial <= 80000) {
      const date = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
      return toIsoDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
    }
    return null;
  }

  // YYYY-MM-DD (also YYYY/MM/DD and YYYY.MM.DD), anywhere in the header,
  // so "2026-11-02 (Mon)" and an ISO timestamp still read correctly.
  const iso = text.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (iso) return toIsoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  // Month-name forms: "02 Nov 2026", "2-Nov-26", "Nov 2, 2026".
  const dayMonthName = text.match(/^(\d{1,2})[ -]([A-Za-z]+)\.?[ ,-]+(\d{2,4})$/);
  if (dayMonthName) {
    const month = MONTH_NUMBERS[dayMonthName[2].toLowerCase()];
    if (month) return toIsoDate(Number(dayMonthName[3]), month, Number(dayMonthName[1]));
  }
  const monthNameDay = text.match(/^([A-Za-z]+)\.?[ ]+(\d{1,2})(?:st|nd|rd|th)?[ ,]+(\d{2,4})$/);
  if (monthNameDay) {
    const month = MONTH_NUMBERS[monthNameDay[1].toLowerCase()];
    if (month) return toIsoDate(Number(monthNameDay[3]), month, Number(monthNameDay[2]));
  }

  // Numeric day/month/year, with /, - or . separators.
  const numeric = text.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
  if (numeric) {
    const first = Number(numeric[1]);
    const second = Number(numeric[2]);
    const year = Number(numeric[3]);
    if (first > 12) return toIsoDate(year, second, first);
    if (second > 12) return toIsoDate(year, first, second);
    return toIsoDate(year, second, first);
  }
  return null;
}

const NAME_SUFFIX_TOKENS = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);

function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((token) => token && !NAME_SUFFIX_TOKENS.has(token))
    .sort();
}

// Whether the name in the file is the roster learner's name. Only the
// surname and the first given name have to match: the template writes
// "Last, First Middle", so requiring an exact token-for-token match warned
// on every learner with a middle name or initial, even on a file the
// template itself produced. A middle name written in the file, or left out
// of it, never warns on its own; a different surname or first given name
// still warns. The first given name is taken in written order, not sorted
// order, so "KEVIN JAMES" matches on "kevin", not "james".
function rosterNameMatchesFile(nameCell: string, learner: AttendanceRow): boolean {
  const fileTokens = new Set(nameTokens(nameCell));
  const surnameTokens = nameTokens(learner.last_name);
  const firstToken = learner.first_name
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean)[0];
  return (
    surnameTokens.every((token) => fileTokens.has(token)) &&
    (firstToken === undefined || fileTokens.has(firstToken))
  );
}

@Component({
  selector: 'app-upload-modal',
  imports: [FormsModule, DropdownComponent, IconComponent, ModalComponent],
  templateUrl: './upload-modal.component.html',
  styleUrl: './upload-modal.component.css',
})
export class UploadModalComponent implements OnInit {
  private readonly attendance = inject(AttendanceService);
  private readonly toast = inject(ToastService);

  readonly classId = input.required<number>();
  readonly classLabel = input.required<string>();
  readonly monthOptions = input.required<DropdownOption[]>();
  readonly defaultMonth = input.required<string>();

  readonly imported = output<void>();
  readonly closed = output<void>();

  protected readonly templateMonth = signal('');
  protected readonly roster = signal<AttendanceRow[]>([]);
  protected readonly rosterError = signal('');
  protected readonly fileName = signal('');
  protected readonly preview = signal<UploadPreview | null>(null);
  protected readonly importing = signal(false);
  protected readonly importError = signal('');
  protected readonly result = signal<AttendanceImportResult | null>(null);
  protected readonly downloadingTemplate = signal(false);

  protected readonly skipReason = SKIP_REASON;

  ngOnInit(): void {
    this.templateMonth.set(this.defaultMonth() || String(this.monthOptions()[0]?.value ?? ''));
    // The roster is the class's roll for today: the learners, whatever
    // their marks. Preview matching runs against these rows only.
    this.attendance.roll(this.classId(), manilaNow().date).subscribe({
      next: (roll) => this.roster.set(roll.learners),
      error: (error) => this.rosterError.set(errorMessage(error)),
    });
  }

  protected close(): void {
    if (this.result()) this.imported.emit();
    this.closed.emit();
  }

  protected downloadTemplate(): void {
    const month = this.templateMonth();
    if (!month || this.downloadingTemplate()) return;
    this.downloadingTemplate.set(true);
    this.attendance.importTemplate(this.classId(), month).subscribe({
      next: (blob) => {
        this.downloadingTemplate.set(false);
        downloadBlob(blob, `attendance-template-${month}.csv`);
      },
      error: (error) => {
        this.downloadingTemplate.set(false);
        this.toast.error(errorMessage(error));
      },
    });
  }

  protected onFile(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    this.result.set(null);
    this.importError.set('');
    if (!file) {
      this.fileName.set('');
      this.preview.set(null);
      return;
    }
    this.fileName.set(file.name);
    const reader = new FileReader();
    reader.onload = () => this.preview.set(this.buildPreview(String(reader.result ?? '')));
    reader.onerror = () => {
      this.preview.set(null);
      this.importError.set('Could not read that file. Try choosing it again.');
    };
    reader.readAsText(file);
  }

  protected upload(): void {
    const preview = this.preview();
    if (!preview || preview.errors.length > 0 || this.importing()) return;
    this.importing.set(true);
    this.importError.set('');
    this.attendance.importRecords(this.classId(), preview.records).subscribe({
      next: (result) => {
        this.importing.set(false);
        this.result.set(result);
      },
      error: (error) => {
        this.importing.set(false);
        this.importError.set(errorMessage(error));
      },
    });
  }

  protected skippedName(skipped: { learner_id: number }): string {
    const learner = this.roster().find((row) => row.id === skipped.learner_id);
    return learner ? `${learner.last_name}, ${learner.first_name} (${learner.learner_id})` : `Learner ${skipped.learner_id}`;
  }

  private buildPreview(text: string): UploadPreview {
    const preview: UploadPreview = {
      records: [],
      errors: [],
      warnings: [],
      counts: { present: 0, late: 0, absent: 0, excused: 0 },
      learners: 0,
      dates: 0,
      months: [],
    };
    const rawRows = parseCsvRows(text.replace(/^\uFEFF/, '')).filter((row) =>
      row.some((cell) => cell.trim() !== '')
    );
    if (rawRows.length === 0) {
      preview.errors.push('The file is empty. Download the CSV template and fill it in.');
      return preview;
    }
    const header = rawRows[0].map((cell) => cell.trim());
    if (header.length < 3) {
      preview.errors.push('The header must have Learner ID, Student Name, and at least one date column (YYYY-MM-DD or DD/MM/YYYY).');
      return preview;
    }
    if (header[0].toLowerCase() !== 'learner id' || header[1].toLowerCase() !== 'student name') {
      preview.errors.push('The first two columns must be Learner ID and Student Name, in that order.');
      return preview;
    }
    const dates: string[] = [];
    const seenDates = new Set<string>();
    for (const cell of header.slice(2)) {
      const normalized = normalizeDateHeader(cell);
      if (!normalized) {
        preview.errors.push(
          `'${cell}' is not a date. Date columns must be YYYY-MM-DD (for example 2026-06-15) or DD/MM/YYYY (for example 02/11/2026, as Excel saves the template).`
        );
        continue;
      }
      if (seenDates.has(normalized)) {
        preview.errors.push(`The date ${normalized} appears twice. Keep one column per date.`);
        continue;
      }
      seenDates.add(normalized);
      dates.push(normalized);
    }
    if (preview.errors.length > 0) return preview;

    const today = manilaNow().date;
    for (const date of dates) {
      const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
      if (weekday === 0 || weekday === 6) {
        preview.warnings.push(`${date} is a weekend and will be skipped.`);
      }
      if (date > today) {
        preview.warnings.push(`${date} is after today and will be skipped.`);
      }
    }

    const rosterById = new Map(
      this.roster().map((learner) => [learner.learner_id.trim().toLowerCase(), learner])
    );
    const matched = new Set<number>();
    const dateSet = new Set<string>();
    const monthSet = new Set<string>();
    rawRows.slice(1).forEach((row, index) => {
      const rowNumber = index + 2;
      const learnerIdCell = (row[0] ?? '').trim();
      if (learnerIdCell === '') {
        preview.errors.push(`Row ${rowNumber} has no Learner ID.`);
        return;
      }
      const learner = rosterById.get(learnerIdCell.toLowerCase());
      if (!learner) {
        preview.errors.push(`Unknown Learner ID '${learnerIdCell}' on row ${rowNumber}. It is not enrolled in this class.`);
        return;
      }
      const nameCell = (row[1] ?? '').trim();
      if (nameCell !== '' && !rosterNameMatchesFile(nameCell, learner)) {
        preview.warnings.push(
          `Row ${rowNumber}: the name '${nameCell}' does not match the roster name for ${learner.learner_id} — the marks still use the Learner ID.`
        );
      }
      matched.add(learner.id);
      dates.forEach((date, dateIndex) => {
        const cell = (row[2 + dateIndex] ?? '').trim().toUpperCase();
        if (cell === '') return;
        const status = STATUS_FROM_CELL[cell];
        if (!status) {
          preview.errors.push(
            `Unrecognised mark '${cell}' for ${learner.learner_id} on ${date}. Use P, L, A or E (X also means Absent).`
          );
          return;
        }
        preview.records.push({ learner_id: learner.id, date, status });
        preview.counts[status] += 1;
        dateSet.add(date);
        monthSet.add(date.slice(0, 7));
      });
    });

    preview.learners = matched.size;
    preview.dates = dateSet.size;
    preview.months = [...monthSet].sort();
    if (preview.records.length === 0 && preview.errors.length === 0) {
      preview.errors.push('No marks found. Fill in P, L, A or E under the date columns.');
    }
    return preview;
  }
}
