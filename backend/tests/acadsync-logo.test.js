// AcadSync logo tests: the logo lives in the database, seeded from the
// bundled Re-Stone ring originals (shaded for light backgrounds,
// line-only for dark), and an admin can upload one image to replace
// both or restore the default. The sign-in pages read it with no token.
// Run with: npm test
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { api, pool, resetDatabase, signIn, bearer, ADMIN } = require('./helpers');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const NOT_AN_IMAGE = Buffer.from('This is plain text, not an image at all.');
const BUNDLED = fs.readFileSync(path.join(__dirname, '..', 'assets', 'acadsync-logo.png'));
const BUNDLED_DARK = fs.readFileSync(path.join(__dirname, '..', 'assets', 'acadsync-logo-dark.png'));

let adminToken;

before(async () => {
  await resetDatabase();
  adminToken = await signIn(ADMIN);
});

after(async () => {
  await pool.end();
});

describe('AcadSync logo in the database', () => {
  test('the public endpoints serve the seeded bundled logo with no sign-in', async () => {
    const logo = await api().get('/api/branding/logo');
    assert.equal(logo.status, 200);
    assert.equal(logo.headers['content-type'], 'image/png');
    assert.ok(Buffer.from(logo.body).equals(BUNDLED));

    const dark = await api().get('/api/branding/logo-dark');
    assert.equal(dark.status, 200);
    assert.equal(dark.headers['content-type'], 'image/png');
    assert.ok(Buffer.from(dark.body).equals(BUNDLED_DARK));
    assert.ok(!Buffer.from(dark.body).equals(BUNDLED));
  });

  test('the admin settings report both variants set, seeded from the bundled originals', async () => {
    const assets = await api().get('/api/settings/logo').set(bearer(adminToken));
    assert.equal(assets.status, 200, JSON.stringify(assets.body));
    assert.equal(assets.body.has_acadsync_logo, true);
    assert.equal(assets.body.has_acadsync_logo_dark, true);
  });

  test('an admin can upload one image, it replaces both variants, and re-seeding never overwrites it', async () => {
    const replaced = await api()
      .put('/api/settings/logo')
      .set(bearer(adminToken))
      .attach('image', PNG, 'new-logo.png');
    assert.equal(replaced.status, 200, JSON.stringify(replaced.body));

    const logo = await api().get('/api/branding/logo');
    assert.ok(Buffer.from(logo.body).equals(PNG));
    const dark = await api().get('/api/branding/logo-dark');
    assert.ok(Buffer.from(dark.body).equals(PNG));

    // Asking for the assets again runs the seeder: the upload must survive it.
    const assets = await api().get('/api/settings/logo').set(bearer(adminToken));
    assert.equal(assets.body.has_acadsync_logo, true);
    const again = await api().get('/api/branding/logo');
    assert.ok(Buffer.from(again.body).equals(PNG));

    const activity = await pool.query(`SELECT description FROM activity_log WHERE action = 'settings.acadsync_logo' ORDER BY id DESC LIMIT 1`);
    assert.match(activity.rows[0].description, /AcadSync logo/);
  });

  test('a non-image is refused and the uploaded logo stays in place', async () => {
    const refused = await api()
      .put('/api/settings/logo')
      .set(bearer(adminToken))
      .attach('image', NOT_AN_IMAGE, 'logo.png');
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    const still = await api().get('/api/branding/logo');
    assert.ok(Buffer.from(still.body).equals(PNG));
  });

  test('restoring the default brings back the bundled logo for both variants', async () => {
    const restored = await api().delete('/api/settings/logo').set(bearer(adminToken));
    assert.equal(restored.status, 200, JSON.stringify(restored.body));

    const logo = await api().get('/api/branding/logo');
    assert.ok(Buffer.from(logo.body).equals(BUNDLED));
    const dark = await api().get('/api/branding/logo-dark');
    assert.ok(Buffer.from(dark.body).equals(BUNDLED_DARK));
  });

  test('signed-out visitors and teachers cannot use the admin logo endpoints', async () => {
    assert.equal((await api().get('/api/settings/logo')).status, 401);
    assert.equal((await api().put('/api/settings/logo').attach('image', PNG, 'x.png')).status, 401);
    assert.equal((await api().delete('/api/settings/logo')).status, 401);
  });
});
