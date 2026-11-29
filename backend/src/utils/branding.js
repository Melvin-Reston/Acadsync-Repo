// Images stored in the database (migration 020), so they survive a
// redeploy on a host whose disk is wiped on every deploy: the two
// payment QR codes, the two DepEd logos, and the AcadSync logo itself
// (fix 22). The school seal lives on the school row instead (one seal
// per school), in the same byte form.
//
// The DepEd logos are the national logos: they do not change. Their
// originals ship with the backend in backend/assets/ and are copied
// into the database the first time they are needed, only when no row
// exists yet — so an admin replacement is never overwritten by a later
// deploy or upgrade. An admin replaces a logo through Settings; the
// bundled files are never read again once a row exists.
//
// The AcadSync logo works the same way, with two variants: the shaded
// Re-Stone ring for light backgrounds and the white line-only ring for
// dark backgrounds (sidebar, brand panel). Both ship in backend/assets/
// and are seeded only when no row exists. An admin uploads one image in
// Settings and it replaces both variants; restoring the default deletes
// both rows and the bundled originals are seeded again on the next read.
const fs = require('fs');
const path = require('path');
const db = require('../db');
const { detectImageType } = require('./uploads');

const PAYMENT_QR_KEY = 'payment_qr';
const PAYMENT_QR2_KEY = 'payment_qr2';
const DEP_SEAL_KEY = 'deped_seal';
const DEP_LOGO_KEY = 'deped_logo';
const ACADSYNC_LOGO_KEY = 'acadsync_logo';
const ACADSYNC_LOGO_DARK_KEY = 'acadsync_logo_dark';

// Bundled DepEd originals, copied from frontend/public/. The backend
// cannot read the frontend folder on the live host (it is deployed
// separately), so the copies live here, with the API.
const DEP_FILES = [
  { key: DEP_SEAL_KEY, file: 'deped-seal.png', mime: 'image/png' },
  { key: DEP_LOGO_KEY, file: 'deped-logo.webp', mime: 'image/webp' },
];

// Bundled AcadSync logo: the shaded Re-Stone ring (light backgrounds)
// and its white line-only form (dark backgrounds). See branding.js header.
const LOGO_FILES = [
  { key: ACADSYNC_LOGO_KEY, file: 'acadsync-logo.png', mime: 'image/png' },
  { key: ACADSYNC_LOGO_DARK_KEY, file: 'acadsync-logo-dark.png', mime: 'image/png' },
];

async function readBrandingImage(key, client = db) {
  const result = await client.query('SELECT image_data, mime_type FROM branding_images WHERE key = $1', [key]);
  if (result.rowCount === 0) return null;
  return { data: result.rows[0].image_data, mime: result.rows[0].mime_type };
}

async function hasBrandingImage(key, client = db) {
  const result = await client.query('SELECT 1 FROM branding_images WHERE key = $1', [key]);
  return result.rowCount > 0;
}

async function brandingFlags(client = db) {
  const result = await client.query('SELECT key FROM branding_images');
  const keys = new Set(result.rows.map((row) => row.key));
  return {
    has_qr: keys.has(PAYMENT_QR_KEY),
    has_qr2: keys.has(PAYMENT_QR2_KEY),
    has_deped_seal: keys.has(DEP_SEAL_KEY),
    has_deped_logo: keys.has(DEP_LOGO_KEY),
    has_acadsync_logo: keys.has(ACADSYNC_LOGO_KEY),
    has_acadsync_logo_dark: keys.has(ACADSYNC_LOGO_DARK_KEY),
  };
}

async function saveBrandingImage(key, image, client = db) {
  await client.query(
    `INSERT INTO branding_images (key, image_data, mime_type, updated_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (key) DO UPDATE SET image_data = EXCLUDED.image_data, mime_type = EXCLUDED.mime_type, updated_at = NOW()`,
    [key, image.buffer, image.mime]
  );
}

async function deleteBrandingImage(key, client = db) {
  await client.query('DELETE FROM branding_images WHERE key = $1', [key]);
}

// Copies the bundled DepEd logos into the database, but only for keys
// with no row yet. A row an admin uploaded is left exactly as it is.
async function ensureDepedAssets(client = db) {
  for (const asset of DEP_FILES) {
    if (await hasBrandingImage(asset.key, client)) continue;
    const full = path.join(__dirname, '..', '..', 'assets', asset.file);
    let data;
    try {
      data = await fs.promises.readFile(full);
    } catch {
      continue; // No bundled file (for example, a partial checkout): the logo simply stays unset.
    }
    const type = detectImageType(data);
    await client.query(
      `INSERT INTO branding_images (key, image_data, mime_type, updated_at)
       VALUES ($1, $2, $3, NOW()) ON CONFLICT (key) DO NOTHING`,
      [asset.key, data, type ? type.mime : asset.mime]
    );
  }
}

// Reads a DepEd logo, seeding the bundled originals first when the
// database has no row for it yet.
async function readDepedImage(key, client = db) {
  const found = await readBrandingImage(key, client);
  if (found) return found;
  await ensureDepedAssets(client);
  return readBrandingImage(key, client);
}

// Copies the bundled AcadSync logo into the database, but only for keys
// with no row yet. A row an admin uploaded is left exactly as it is.
async function ensureAcadsyncLogoAssets(client = db) {
  for (const asset of LOGO_FILES) {
    if (await hasBrandingImage(asset.key, client)) continue;
    const full = path.join(__dirname, '..', '..', 'assets', asset.file);
    let data;
    try {
      data = await fs.promises.readFile(full);
    } catch {
      continue; // No bundled file (for example, a partial checkout): the logo simply stays unset.
    }
    const type = detectImageType(data);
    await client.query(
      `INSERT INTO branding_images (key, image_data, mime_type, updated_at)
       VALUES ($1, $2, $3, NOW()) ON CONFLICT (key) DO NOTHING`,
      [asset.key, data, type ? type.mime : asset.mime]
    );
  }
}

// Reads one AcadSync logo variant, seeding the bundled originals first
// when the database has no row for it yet.
async function readAcadsyncLogoImage(key, client = db) {
  const found = await readBrandingImage(key, client);
  if (found) return found;
  await ensureAcadsyncLogoAssets(client);
  return readBrandingImage(key, client);
}

module.exports = {
  PAYMENT_QR_KEY,
  PAYMENT_QR2_KEY,
  DEP_SEAL_KEY,
  DEP_LOGO_KEY,
  ACADSYNC_LOGO_KEY,
  ACADSYNC_LOGO_DARK_KEY,
  readBrandingImage,
  hasBrandingImage,
  brandingFlags,
  saveBrandingImage,
  deleteBrandingImage,
  ensureDepedAssets,
  readDepedImage,
  ensureAcadsyncLogoAssets,
  readAcadsyncLogoImage,
};
