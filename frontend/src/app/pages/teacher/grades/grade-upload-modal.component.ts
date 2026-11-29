// Grade upload modal: a CSV of past scores for one class and one period,
// for a teacher who joined AcadSync mid-year with paper or Excel records.
// The template download gives one empty column per score column on the
// sheet; the upload accepts the template or the exported sheet as-is
// (computed columns are ignored). Nothing is saved until the teacher
// sees the preview and confirms: unknown Learner IDs, unknown columns
// and out-of-range scores block the whole upload, name mismatches are
// warnings, and a blank cell keeps the score already on the sheet —
// clearing stays a typing-on-the-page action. Only cells whose file
// value differs from the saved score are sent, through the existing
// saveScores endpoint, so uploading an unchanged file saves nothing
// and never clears a filed submission.
import { Component, inject, input, output, signal } from '@angular/core';
import { GradesService, ScoreCell } from '../../../core/grades.service';
import { errorMessage } from '../../../core/helpers';
import { GradeColumn, GradeLearnerRow, GradeSheet } from '../../../core/models';
import { IconComponent } from '../../../shared/icon.component';
import { ModalComponent } from '../../../shared/modal.component';

export interface GradeUploadResult {
  saved: number;
  submissionCleared: boolean;
}

interface PreviewCell {
  value: number;
  saved: number | null;
  replaces: boolean;
}

interface PreviewRow {
  learner: GradeLearnerRow;
  cells: (PreviewCell | null)[];
}

interface GradeUploadPreview {
  columns: GradeColumn[];
  rows: PreviewRow[];
  errors: string[];
  warnings: string[];
  scoreCount: number;
  changedCount: number;
  replaceCount: number;
  learners: number;
  skipped: number;
  changed: ScoreCell[];
}

// The same small quoted-CSV reader the manual-grades and attendance
// uploads use: commas and newlines inside quotes stay inside the cell,
// and CRLF files read the same as LF files.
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

function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean)
    .sort();
}

@Component({
  selector: 'app-grade-upload-modal',
  imports: [IconComponent, ModalComponent],
  templateUrl: './grade-upload-modal.component.html',
  styleUrl: './grade-upload-modal.component.css',
})
export class GradeUploadModalComponent {
  private readonly grades = inject(GradesService);

  readonly sheet = input.required<GradeSheet>();
  // Unsaved typed scores on the page: uploading must not silently
  // discard them, so the Upload button stays disabled until they are
  // saved or discarded first.
  readonly hasUnsaved = input.required<boolean>();

  readonly uploaded = output<GradeUploadResult>();
  readonly closed = output<void>();

  protected readonly fileName = signal('');
  protected readonly preview = signal<GradeUploadPreview | null>(null);
  protected readonly uploading = signal(false);
  protected readonly uploadError = signal('');
  protected readonly noChange = signal(false);

  protected readonly modalTitle = () => {
    const sheet = this.sheet();
    return `Upload grades · ${sheet.class.subject_name} – ${sheet.class.section_name} · ${sheet.grading.period_label} ${sheet.quarter}`;
  };

  protected downloadTemplate(): void {
    const sheet = this.sheet();
    const safe = (value: string) => value.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase();
    const filename = `grades-template-${safe(sheet.class.subject_name)}-${safe(sheet.class.section_name)}-${sheet.grading.period_short.toLowerCase()}${sheet.quarter}.csv`;
    this.grades.downloadTemplate(sheet.class.id, sheet.quarter, filename);
  }

  protected onFile(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    // Letting the same file be chosen again re-runs the parse, so a
    // corrected file with the same name is picked up.
    input.value = '';
    this.uploadError.set('');
    this.noChange.set(false);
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
      this.uploadError.set('Could not read that file. Try choosing it again.');
    };
    reader.readAsText(file);
  }

  protected upload(): void {
    const preview = this.preview();
    if (!preview || preview.errors.length > 0 || this.uploading() || this.hasUnsaved()) return;
    if (preview.changed.length === 0) {
      // Nothing new: do not call the API, so a filed submission is
      // never cleared for an unchanged file.
      this.noChange.set(true);
      return;
    }
    this.uploading.set(true);
    this.uploadError.set('');
    const sheet = this.sheet();
    this.grades.saveScores(sheet.class.id, sheet.quarter, preview.changed).subscribe({
      next: (response) => {
        this.uploading.set(false);
        this.uploaded.emit({ saved: response.saved, submissionCleared: response.submission_cleared });
      },
      error: (error) => {
        this.uploading.set(false);
        this.uploadError.set(errorMessage(error));
      },
    });
  }

  protected close(): void {
    this.closed.emit();
  }

  private buildPreview(text: string): GradeUploadPreview {
    const sheet = this.sheet();
    const preview: GradeUploadPreview = {
      columns: [],
      rows: [],
      errors: [],
      warnings: [],
      scoreCount: 0,
      changedCount: 0,
      replaceCount: 0,
      learners: 0,
      skipped: 0,
      changed: [],
    };
    const rawRows = parseCsvRows(text.replace(/^\uFEFF/, '')).filter((row) =>
      row.some((cell) => cell.trim() !== ''),
    );
    if (rawRows.length === 0) {
      preview.errors.push('The file is empty. Download the CSV template and fill it in.');
      return preview;
    }
    const headers = rawRows[0].map((cell) => cell.trim());
    const findHeader = (pattern: RegExp): number => headers.findIndex((cell) => pattern.test(cell));
    const learnerIdx = findHeader(/^learner$/i);
    const lrnIdx = findHeader(/^(lrn|learner id)$/i);
    const sexIdx = findHeader(/^sex$/i);
    if (learnerIdx < 0 || lrnIdx < 0 || sexIdx < 0) {
      preview.errors.push('The file must have Learner, LRN and Sex columns. Download the CSV template and fill it in.');
      return preview;
    }

    // Every name a score column may be written under: the sheet's own
    // column name, the component-and-position shorthand (WW1, PT2, EX1
    // or QA1 under DO 8), and the short forms of the Examinations
    // labels (ST1, ST2, TE).
    const aliases = new Map<string, GradeColumn[]>();
    const addAlias = (alias: string, column: GradeColumn) => {
      const key = alias.toLowerCase();
      const list = aliases.get(key) ?? [];
      if (!list.includes(column)) list.push(column);
      aliases.set(key, list);
    };
    for (const column of sheet.columns) {
      addAlias(column.name, column);
      const prefix = column.component === 'EX' ? sheet.grading.third_short : column.component;
      addAlias(`${prefix}${column.position}`, column);
      addAlias(`${column.component}${column.position}`, column);
      if (column.label) {
        const label = column.label.toLowerCase();
        const summative = /^summative test (\d)$/.exec(label);
        if (summative) addAlias(`st${summative[1]}`, column);
        if (label === 'term exam') addAlias('te', column);
        if (label === 'quarterly assessment') addAlias('qa', column);
      }
    }

    // Headers the exported sheet carries that hold no scores: they are
    // ignored so the export can be re-uploaded as-is.
    const computed = new Set<string>();
    for (const label of ['WW', 'PT', sheet.grading.third_short]) {
      const lower = label.toLowerCase();
      computed.add(`${lower} total`);
      computed.add(`${lower} ps`);
      computed.add(`${lower} ws`);
    }
    computed.add('initial grade');
    computed.add(sheet.grading.grade_label.toLowerCase());
    computed.add('status');
    computed.add('learner');
    computed.add('lrn');
    computed.add('learner id');
    computed.add('sex');

    // Map each header position to a sheet column, or to "ignored".
    const columnAt: (GradeColumn | null)[] = headers.map(() => null);
    const ignoredAt = new Set<number>([learnerIdx, lrnIdx, sexIdx]);
    const seenColumns = new Set<number>();
    headers.forEach((header, index) => {
      if (ignoredAt.has(index)) return;
      const suffix = /^(.*?)\s*\((\d+(?:\.\d+)?)\)\s*$/.exec(header);
      const base = (suffix ? suffix[1] : header).trim().toLowerCase();
      if (computed.has(base)) {
        ignoredAt.add(index);
        return;
      }
      const matches = aliases.get(base) ?? [];
      if (matches.length === 0) {
        preview.errors.push(`Unknown column "${header}" — add the column on the Grades page first, then upload again.`);
        return;
      }
      if (matches.length > 1) {
        preview.errors.push(`Column "${header}" matches more than one column on the sheet. Rename it to one column name and try again.`);
        return;
      }
      const column = matches[0];
      if (suffix) {
        const given = Number(suffix[2]);
        if (given !== column.highest_possible) {
          preview.errors.push(
            `${column.name} says highest possible ${given}, but the sheet has ${column.highest_possible} — download a fresh template.`,
          );
          return;
        }
      }
      if (seenColumns.has(column.id)) {
        preview.errors.push(`The column "${column.name}" appears twice. Keep one column per score.`);
        return;
      }
      seenColumns.add(column.id);
      columnAt[index] = column;
    });
    if (preview.errors.length > 0) return preview;

    preview.columns = sheet.columns.filter((column) => seenColumns.has(column.id));
    if (preview.columns.length === 0) {
      preview.errors.push('No score columns found. Download the CSV template and fill in the scores.');
      return preview;
    }

    const rosterById = new Map(
      sheet.learners.map((learner) => [learner.learner_id.trim().toLowerCase(), learner]),
    );
    const seenLearners = new Set<string>();
    const matched = new Set<number>();
    const changed: ScoreCell[] = [];
    let scoreCount = 0;
    let replaceCount = 0;

    rawRows.slice(1).forEach((row, index) => {
      const line = index + 2;
      const lrn = (row[lrnIdx] ?? '').trim();
      if (lrn === '') {
        preview.errors.push(`Row ${line} has no LRN.`);
        return;
      }
      const key = lrn.toLowerCase();
      if (seenLearners.has(key)) {
        preview.errors.push(`Row ${line}: LRN "${lrn}" appears more than once.`);
        return;
      }
      seenLearners.add(key);
      const learner = rosterById.get(key);
      if (!learner) {
        preview.errors.push(`Row ${line}: LRN "${lrn}" is not enrolled in this class.`);
        return;
      }
      const fileName = (row[learnerIdx] ?? '').trim();
      if (fileName !== '') {
        const rosterName = `${learner.last_name}, ${learner.first_name}${learner.middle_name ? ` ${learner.middle_name}` : ''}`;
        if (nameTokens(fileName).join(' ') !== nameTokens(rosterName).join(' ')) {
          preview.warnings.push(
            `Row ${line}: the name "${fileName}" does not match the roster name "${rosterName}" for ${lrn} — the row is matched by LRN.`,
          );
        }
      }
      matched.add(learner.id);
      const cells: (PreviewCell | null)[] = [];
      let rowHasScore = false;
      for (const column of preview.columns) {
        const headerIndex = headers.findIndex((_, idx) => columnAt[idx]?.id === column.id);
        const raw = (row[headerIndex] ?? '').trim();
        if (raw === '') {
          cells.push(null);
          continue;
        }
        rowHasScore = true;
        if (!/^-?\d+(\.\d+)?$/.test(raw)) {
          preview.errors.push(`Row ${line}: "${raw}" is not a valid score for ${lrn} in ${column.name}.`);
          cells.push(null);
          continue;
        }
        const value = Number(raw);
        if (value < 0) {
          preview.errors.push(`Row ${line}: ${value} is below 0 for ${lrn} in ${column.name}.`);
          cells.push(null);
          continue;
        }
        if (value > column.highest_possible) {
          preview.errors.push(
            `Row ${line}: ${value} is over the highest possible score of ${column.highest_possible} for ${lrn} in ${column.name}.`,
          );
          cells.push(null);
          continue;
        }
        const saved = learner.scores[column.id] ?? null;
        const replaces = saved !== null && saved !== value;
        if (replaces) replaceCount += 1;
        if (value !== saved) {
          changed.push({ column_id: column.id, learner_id: learner.id, score: value });
        }
        scoreCount += 1;
        cells.push({ value, saved, replaces });
      }
      if (!rowHasScore) {
        preview.skipped += 1;
        return;
      }
      preview.rows.push({ learner, cells });
    });

    if (preview.rows.length === 0 && preview.errors.length === 0) {
      preview.errors.push('No learner rows found in the file.');
      return preview;
    }
    preview.learners = matched.size;
    preview.scoreCount = scoreCount;
    preview.replaceCount = replaceCount;
    preview.changed = changed;
    preview.changedCount = changed.length;
    return preview;
  }
}
