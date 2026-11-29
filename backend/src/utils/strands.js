// Senior high strands (DepEd): Grades 11 and 12 belong to one strand.
// The code is what the database stores; the label is what the teacher sees.
const STRANDS = [
  { code: 'STEM', label: 'STEM' },
  { code: 'ABM', label: 'ABM' },
  { code: 'HUMSS', label: 'HUMSS' },
  { code: 'GAS', label: 'GAS' },
  { code: 'TVL', label: 'TVL' },
  { code: 'ARTS_DESIGN', label: 'Arts and Design' },
  { code: 'SPORTS', label: 'Sports' },
];

const STRAND_CODES = STRANDS.map((strand) => strand.code);

function isSeniorHigh(gradeLevel) {
  return Number(gradeLevel) >= 11;
}

function strandLabel(code) {
  return STRANDS.find((strand) => strand.code === code)?.label ?? code ?? '';
}

// The stored code for a strand a teacher types in: upper-cased, with
// anything that is not a letter or digit turned into an underscore, so
// "Health & Wellness" becomes HEALTH_WELLNESS and can be stored and
// compared like the DepEd codes.
function strandCodeFromLabel(label) {
  return String(label || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20);
}

module.exports = { STRANDS, STRAND_CODES, isSeniorHigh, strandLabel, strandCodeFromLabel };
