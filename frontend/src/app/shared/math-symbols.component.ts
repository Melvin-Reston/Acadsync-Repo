// Math symbol helper (fix 35): small insert buttons for the symbols a
// math teacher and learner need — × ÷ √ π ² ³ ≤ ≥ ≠ ° ± and a fraction
// skeleton. Plain unicode text, no math-rendering library. The parent
// appends the symbol to its field.
//
//   <app-math-symbols (insert)="appendSymbol($event)" />
import { Component, output } from '@angular/core';

@Component({
  selector: 'app-math-symbols',
  template: `
    <div class="symbols" role="group" aria-label="Insert a math symbol">
      @for (symbol of symbols; track symbol) {
        <button type="button" class="symbol" (click)="insert.emit(symbol)" [attr.aria-label]="'Insert ' + symbol">
          {{ symbol }}
        </button>
      }
      <button type="button" class="symbol fraction" (click)="insert.emit('()/()')" aria-label="Insert a fraction">
        a/b
      </button>
    </div>
  `,
  styles: `
    .symbols {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin-top: 6px;
    }
    .symbol {
      min-width: 34px;
      min-height: 34px;
      padding: 4px 8px;
      border: 1px solid var(--border, #e3d5c8);
      border-radius: 8px;
      background: var(--surface, #fffdf9);
      color: inherit;
      font: inherit;
      cursor: pointer;
    }
    .symbol:hover {
      border-color: var(--accent, #b44a1f);
    }
    .fraction {
      font-size: 0.85em;
    }
  `,
})
export class MathSymbolsComponent {
  readonly insert = output<string>();
  protected readonly symbols = ['×', '÷', '√', 'π', '²', '³', '≤', '≥', '≠', '°', '±'];
}
