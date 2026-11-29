// The AcadSync logo, from the database (fix 22): the shaded Re-Stone
// ring for light backgrounds and the white line-only ring for dark
// backgrounds, seeded from the bundled originals. The endpoints are
// public, so the sign-in pages can show the logo before anyone has a
// token. If the logo cannot be loaded (for example, an older backend
// is still running), the signals stay empty and the brand marks fall
// back to the letter "A" as before, so nothing ever shows blank.
import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { environment } from '../../environments/environment';

@Injectable({ providedIn: 'root' })
export class LogoService {
  private readonly http = inject(HttpClient);
  private readonly api = environment.apiUrl;

  readonly logoUrl = signal('');
  readonly logoDarkUrl = signal('');
  private loading = false;

  load(): void {
    if (this.loading || this.logoUrl() || this.logoDarkUrl()) return;
    this.loading = true;
    this.http.get(`${this.api}/branding/logo`, { responseType: 'blob' }).subscribe({
      next: (blob) => this.logoUrl.set(URL.createObjectURL(blob)),
      error: () => undefined,
    });
    this.http.get(`${this.api}/branding/logo-dark`, { responseType: 'blob' }).subscribe({
      next: (blob) => this.logoDarkUrl.set(URL.createObjectURL(blob)),
      error: () => undefined,
    });
  }

  // After an admin upload or restore, fetch the new logo everywhere.
  refresh(): void {
    this.revoke();
    this.loading = false;
    this.load();
  }

  private revoke(): void {
    if (this.logoUrl()) URL.revokeObjectURL(this.logoUrl());
    if (this.logoDarkUrl()) URL.revokeObjectURL(this.logoDarkUrl());
    this.logoUrl.set('');
    this.logoDarkUrl.set('');
  }
}
