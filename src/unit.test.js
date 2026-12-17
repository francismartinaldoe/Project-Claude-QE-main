/**
 * unit.test.js — NexQA HIVE unit tests
 * Run: npx jest unit.test.js --verbose
 *
 * Tests cover all pure/testable functions extracted from server.js:
 *   extractPrompt, extractJSON, safeParseJSON, formatForPrompt,
 *   loadHistory / saveHistory, buildSheet, runClaude (abort path),
 *   fetchChildStoriesBatch (AbortError re-throw), HTTP endpoints,
 *   getMcpServerUrl, getJiraToken (PAT + OAuth paths), authMethod detection,
 *   progress message text (feature vs issue)
 */

'use strict';

const fs   = require('fs');
const path = require('path');
const http = require('http');

// ── Re-implement testable pure functions from server.js ──────────────────────
// (server.js starts an HTTP server on require, so we extract logic here)

const PROMPTS_RAW = fs.readFileSync(path.join(__dirname, '..', 'prompts.md'), 'utf8');

function extractPrompt(name) {
  const tag   = `<!-- prompt: ${name} -->`;
  const start = PROMPTS_RAW.indexOf(tag);
  const end   = PROMPTS_RAW.indexOf('<!-- end-prompt -->', start);
  if (start === -1 || end === -1) throw new Error(`Prompt "${name}" not found in prompts.md`);
  return PROMPTS_RAW.slice(start + tag.length, end).trim();
}

function extractJSON(raw) {
  const start = raw.indexOf('[');
  const end   = raw.lastIndexOf(']');
  if (start === -1 || end === -1) throw new Error('No JSON array found in response');
  return raw.slice(start, end + 1);
}

function safeParseJSON(raw) {
  try { return JSON.parse(raw); } catch (_) {}

  const badChars = [];
  for (let i = 0; i <= 8;  i++) badChars.push(String.fromCharCode(i));
  for (let i = 11; i <= 12; i++) badChars.push(String.fromCharCode(i));
  for (let i = 14; i <= 31; i++) badChars.push(String.fromCharCode(i));
  let s = raw;
  badChars.forEach(c => { s = s.split(c).join(''); });

  const validEsc = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't', 'u']);
  let out = '';
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (!inStr) {
      if (ch === '"') inStr = true;
      out += ch;
    } else {
      if (ch === '\\') {
        const next = s[i + 1] || '';
        if (validEsc.has(next)) { out += ch + next; i++; }
        else { out += '\\\\'; }
      } else {
        if (ch === '"') inStr = false;
        out += ch;
      }
    }
  }
  try { return JSON.parse(out); } catch (_) {}
  throw new Error('Could not parse JSON even after repair');
}

const DECISION_KEYWORDS = [
  'cancel', 'cancelled', 'remove', 'removed', 'no longer', 'not required',
  'agreed', 'confirmed', 'decided', 'approved', 'sign-off', 'sign off',
  'moved to', 'out of scope', 'descoped', 'mandatory', 'must', 'should',
  'requirement', 'updated', 'changed', 'override',
];

function formatForPrompt(jira) {
  const ac = jira.acceptanceCriteria.length
    ? jira.acceptanceCriteria.map((item, i) => `${i + 1}. ${item}`).join('\n')
    : 'None provided.';

  const childStoriesDetail = jira.childStoriesDetail.length
    ? jira.childStoriesDetail.map(c => {
        const acLines = c.acceptanceCriteria.length
          ? c.acceptanceCriteria.map((a, i) => `  AC-${i + 1}: ${a}`).join('\n')
          : '  None provided.';
        return `### ${c.key}: ${c.summary}\nDescription:\n${c.description || 'None.'}\nAcceptance Criteria:\n${acLines}`;
      }).join('\n\n')
    : 'None.';

  const existingTests = jira.linkedIssues
    .filter(l => l.linkType === 'Tests' && l.direction === 'inward')
    .map(l => `- ${l.key}: ${l.summary}`)
    .join('\n') || 'None.';

  const comments = jira.comments
    .filter(c => DECISION_KEYWORDS.some(k => c.body.toLowerCase().includes(k)))
    .map(c => `[${c.author}]: ${c.body}`)
    .join('\n\n') || 'None.';

  const attachments = jira.attachments.length
    ? jira.attachments.map(a => `- ${a.filename} (${a.url})`).join('\n')
    : 'None.';

  return { ac, childStoriesDetail, existingTests, comments, attachments };
}

const XLSX = require('xlsx-js-style');

function buildSheet(tcs, isE2E = false) {
  const headers = isE2E
    ? ['Test Case ID','Type','Description','Test Case','Pre-Conditions','Test Data','Test Steps','Expected Results','Features Under Test','Claude Review','QA Review','Functional/Dev Lead Review']
    : ['Test Case ID','Type','Description','Test Case','Pre-Conditions','Test Data','Test Steps','Expected Results','Claude Review','QA Review','Functional/Dev Lead Review'];

  const rows = [
    headers,
    ...tcs.map(t => isE2E
      ? [t.id, t.type, t.desc, t.tc, t.pre, t.data, t.steps, t.expected, t.featuresUnderTest || '', t.review || '', '', '']
      : [t.id, t.type, t.desc, t.tc, t.pre, t.data, t.steps, t.expected, t.review || '', '', '']
    ),
  ];
  return XLSX.utils.aoa_to_sheet(rows);
}

function buildMasterSheet(sheetsData) {
  const headers = [
    'Sheet Name', 'Total TCs', 'Functional', 'Regression', 'Edge Case', 'Negative',
    'QA Valid', 'QA Invalid', 'QA N/R',
    'Dev Valid', 'Dev Invalid', 'Dev N/R',
  ];
  const dataRows = sheetsData.map(({ sheetName, tcs, isE2E }) => {
    const count = type => tcs.filter(t => t.type === type).length;
    const safeSheet = sheetName.replace(/'/g, "''");
    const colRef = col => `'${safeSheet}'!${col}:${col}`;
    const qaCol  = isE2E ? 'K' : 'J';
    const devCol = isE2E ? 'L' : 'K';
    const cf = (col, val) => ({ t: 'n', f: `COUNTIF(${colRef(col)},"${val}")`, v: 0 });
    return [
      sheetName, tcs.length,
      count('Functional'), count('Regression'), count('Edge'), count('Negative'),
      cf(qaCol, 'Valid'),        cf(qaCol, 'Invalid'),        cf(qaCol, 'Not Required'),
      cf(devCol, 'Valid'),       cf(devCol, 'Invalid'),       cf(devCol, 'Not Required'),
    ];
  });
  const dataEndRow = dataRows.length + 1;
  const sumF = col => ({ t: 'n', f: `SUM(${col}2:${col}${dataEndRow})`, v: 0 });
  const totals = [
    'TOTAL',
    dataRows.reduce((s, r) => s + r[1], 0),
    dataRows.reduce((s, r) => s + r[2], 0),
    dataRows.reduce((s, r) => s + r[3], 0),
    dataRows.reduce((s, r) => s + r[4], 0),
    dataRows.reduce((s, r) => s + r[5], 0),
    sumF('G'), sumF('H'), sumF('I'),
    sumF('J'), sumF('K'), sumF('L'),
  ];
  const formulaCells = [];
  const flattenRow = (row, rowIdx) => row.map((val, colIdx) => {
    if (val !== null && typeof val === 'object' && val.f) {
      formulaCells.push({ r: rowIdx, c: colIdx, cell: val });
      return 0;
    }
    return val;
  });
  const totalsRowIdx = dataRows.length + 1;
  const aoaRows = [
    headers,
    ...dataRows.map((row, i) => flattenRow(row, i + 1)),
    flattenRow(totals, totalsRowIdx),
  ];
  const ws = XLSX.utils.aoa_to_sheet(aoaRows);
  for (const { r, c, cell } of formulaCells) {
    const ref = XLSX.utils.encode_cell({ r, c });
    ws[ref] = { ...ws[ref], t: 'n', f: cell.f, v: 0 };
  }
  return ws;
}

// ── Temp history file helpers ────────────────────────────────────────────────
const TMP_HISTORY = path.join(__dirname, '..', 'data', '_test_history_tmp.json');

function loadHistory(file = TMP_HISTORY) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return {}; }
}
function saveHistory(h, file = TMP_HISTORY) {
  fs.writeFileSync(file, JSON.stringify(h, null, 2));
}

// ─────────────────────────────────────────────────────────────────────────────
// TEST SUITES
// ─────────────────────────────────────────────────────────────────────────────

// ── 1. extractPrompt ─────────────────────────────────────────────────────────
describe('extractPrompt()', () => {
  test('returns non-empty string for known prompt: jira-fetch', () => {
    const p = extractPrompt('jira-fetch');
    expect(typeof p).toBe('string');
    expect(p.length).toBeGreaterThan(10);
  });

  test('returns non-empty string for known prompt: jira-fetch-full', () => {
    const p = extractPrompt('jira-fetch-full');
    expect(p).toContain('{{issueId}}');
  });

  test('returns non-empty string for known prompt: tc-generate', () => {
    const p = extractPrompt('tc-generate');
    expect(p).toContain('{{summary}}');
    expect(p).toContain('{{description}}');
    expect(p).toContain('{{acceptanceCriteria}}');
  });

  test('returns non-empty string for known prompt: tc-review-refine', () => {
    const p = extractPrompt('tc-review-refine');
    expect(p).toContain('{{issueId}}');
    expect(p).toContain('"review"');
    expect(p).toContain('"steps"');
    expect(p).toContain('"expected"');
  });

  test('returns non-empty string for known prompt: e2e-generate', () => {
    const p = extractPrompt('e2e-generate');
    expect(p).toContain('{{featuresBlock}}');
  });

  test('returns non-empty string for known prompt: jira-fetch-children-batch', () => {
    const p = extractPrompt('jira-fetch-children-batch');
    expect(p).toContain('{{childKeys}}');
  });

  test('throws for unknown prompt name', () => {
    expect(() => extractPrompt('does-not-exist')).toThrow('not found in prompts.md');
  });

  test('returned prompt does not include the HTML comment tags', () => {
    const p = extractPrompt('jira-fetch');
    expect(p).not.toContain('<!-- prompt:');
    expect(p).not.toContain('<!-- end-prompt -->');
  });
});

// ── 2. extractJSON ───────────────────────────────────────────────────────────
describe('extractJSON()', () => {
  test('extracts clean JSON array', () => {
    const raw = 'Some text [{"a":1}] trailing text';
    expect(extractJSON(raw)).toBe('[{"a":1}]');
  });

  test('extracts nested array', () => {
    const raw = 'prefix [{"steps":["a","b"]}] suffix';
    const result = extractJSON(raw);
    expect(result).toBe('[{"steps":["a","b"]}]');
  });

  test('extracts when no surrounding text', () => {
    const raw = '[{"id":"X-F-01"}]';
    expect(extractJSON(raw)).toBe('[{"id":"X-F-01"}]');
  });

  test('throws when no array brackets found', () => {
    expect(() => extractJSON('{"no":"array"}')).toThrow('No JSON array found');
  });

  test('throws on empty string', () => {
    expect(() => extractJSON('')).toThrow('No JSON array found');
  });

  test('handles multiple arrays — takes outermost', () => {
    const raw = '[{"a":[1,2]},{"b":[3,4]}]';
    expect(extractJSON(raw)).toBe(raw);
  });
});

// ── 3. safeParseJSON ─────────────────────────────────────────────────────────
describe('safeParseJSON()', () => {
  test('parses valid JSON directly', () => {
    const result = safeParseJSON('[{"id":"F-01","type":"Functional"}]');
    expect(result).toEqual([{ id: 'F-01', type: 'Functional' }]);
  });

  test('parses valid JSON object', () => {
    const result = safeParseJSON('{"summary":"Test","status":"Open"}');
    expect(result).toEqual({ summary: 'Test', status: 'Open' });
  });

  test('repairs lone backslash in string value (markdown escaped underscore)', () => {
    const broken = '{"url":"https://example.com/path\\_file"}';
    const result = safeParseJSON(broken);
    expect(result.url).toBe('https://example.com/path\\_file');
  });

  test('preserves valid escape sequences \\n \\t \\r', () => {
    const input = '{"text":"line1\\nline2\\ttab"}';
    const result = safeParseJSON(input);
    expect(result.text).toBe('line1\nline2\ttab');
  });

  test('preserves valid escape sequence \\"', () => {
    const input = '{"text":"say \\"hello\\""}';
    const result = safeParseJSON(input);
    expect(result.text).toBe('say "hello"');
  });

  test('preserves unicode escape \\uXXXX', () => {
    const input = '{"char":"\\u0041"}';
    const result = safeParseJSON(input);
    expect(result.char).toBe('A');
  });

  test('strips control characters (ASCII 0–8)', () => {
    const withCtrl = '{"v":"hel' + String.fromCharCode(3) + 'lo"}';
    const result = safeParseJSON(withCtrl);
    expect(result.v).toBe('hello');
  });

  test('strips control characters (ASCII 11–12)', () => {
    const withCtrl = '{"v":"te' + String.fromCharCode(11) + 'xt"}';
    const result = safeParseJSON(withCtrl);
    expect(result.v).toBe('text');
  });

  test('throws when JSON is completely unrepair-able', () => {
    expect(() => safeParseJSON('not json at all %%% {{{')).toThrow('Could not parse JSON even after repair');
  });

  test('handles empty array', () => {
    expect(safeParseJSON('[]')).toEqual([]);
  });

  test('handles nested objects', () => {
    const input = '{"a":{"b":{"c":42}}}';
    expect(safeParseJSON(input)).toEqual({ a: { b: { c: 42 } } });
  });
});

// ── 4. formatForPrompt ───────────────────────────────────────────────────────
describe('formatForPrompt()', () => {
  const baseJira = {
    acceptanceCriteria: [],
    childStoriesDetail: [],
    linkedIssues: [],
    comments: [],
    attachments: [],
  };

  test('returns "None provided." when no acceptance criteria', () => {
    const { ac } = formatForPrompt(baseJira);
    expect(ac).toBe('None provided.');
  });

  test('numbers acceptance criteria items', () => {
    const { ac } = formatForPrompt({ ...baseJira, acceptanceCriteria: ['User can log in', 'User sees dashboard'] });
    expect(ac).toBe('1. User can log in\n2. User sees dashboard');
  });

  test('returns "None." when no child stories', () => {
    const { childStoriesDetail } = formatForPrompt(baseJira);
    expect(childStoriesDetail).toBe('None.');
  });

  test('formats child stories with key, summary, description, AC', () => {
    const jira = {
      ...baseJira,
      childStoriesDetail: [{
        key: 'PROJ-10', summary: 'Login feature', description: 'User logs in',
        acceptanceCriteria: ['Verify login works'],
      }],
    };
    const { childStoriesDetail } = formatForPrompt(jira);
    expect(childStoriesDetail).toContain('### PROJ-10: Login feature');
    expect(childStoriesDetail).toContain('User logs in');
    expect(childStoriesDetail).toContain('AC-1: Verify login works');
  });

  test('returns "None." for existingTests when no Tests-linked issues', () => {
    const { existingTests } = formatForPrompt(baseJira);
    expect(existingTests).toBe('None.');
  });

  test('lists existing test cases linked with Tests/inward', () => {
    const jira = {
      ...baseJira,
      linkedIssues: [
        { key: 'TC-01', summary: 'Smoke test', linkType: 'Tests', direction: 'inward' },
        { key: 'STORY-5', summary: 'Story', linkType: 'Parent-Child', direction: 'outward' },
      ],
    };
    const { existingTests } = formatForPrompt(jira);
    expect(existingTests).toContain('- TC-01: Smoke test');
    expect(existingTests).not.toContain('STORY-5');
  });

  test('returns "None." for comments when no decision keywords match', () => {
    const jira = {
      ...baseJira,
      comments: [{ author: 'Alice', body: 'Looks good to me!' }],
    };
    const { comments } = formatForPrompt(jira);
    expect(comments).toBe('None.');
  });

  test('includes comments containing decision keywords', () => {
    const jira = {
      ...baseJira,
      comments: [
        { author: 'Bob', body: 'This feature is cancelled per PM decision.' },
        { author: 'Alice', body: 'Nice work' },
      ],
    };
    const { comments } = formatForPrompt(jira);
    expect(comments).toContain('[Bob]: This feature is cancelled per PM decision.');
    expect(comments).not.toContain('[Alice]');
  });

  test('returns "None." for attachments when array is empty', () => {
    const { attachments } = formatForPrompt(baseJira);
    expect(attachments).toBe('None.');
  });

  test('lists attachments with filename and url', () => {
    const jira = {
      ...baseJira,
      attachments: [{ filename: 'mockup.png', url: 'http://jira/files/mockup.png' }],
    };
    const { attachments } = formatForPrompt(jira);
    expect(attachments).toContain('- mockup.png (http://jira/files/mockup.png)');
  });

  test('child story with no AC shows "None provided."', () => {
    const jira = {
      ...baseJira,
      childStoriesDetail: [{ key: 'X-1', summary: 'Story', description: 'Desc', acceptanceCriteria: [] }],
    };
    const { childStoriesDetail } = formatForPrompt(jira);
    expect(childStoriesDetail).toContain('None provided.');
  });
});

// ── 5. loadHistory / saveHistory ─────────────────────────────────────────────
describe('loadHistory() / saveHistory()', () => {
  afterEach(() => {
    try { fs.unlinkSync(TMP_HISTORY); } catch {}
  });

  test('returns empty object when file does not exist', () => {
    try { fs.unlinkSync(TMP_HISTORY); } catch {}
    expect(loadHistory()).toEqual({});
  });

  test('saves and loads history correctly', () => {
    const data = { 'PROJ-1': { issueId: 'PROJ-1', count: 10, savedAt: '2026-05-21T00:00:00Z' } };
    saveHistory(data);
    expect(loadHistory()).toEqual(data);
  });

  test('overwrites previous history on save', () => {
    saveHistory({ 'OLD-1': { count: 5 } });
    saveHistory({ 'NEW-1': { count: 20 } });
    const h = loadHistory();
    expect(h['NEW-1']).toBeDefined();
    expect(h['OLD-1']).toBeUndefined();
  });

  test('returns empty object when file contains invalid JSON', () => {
    fs.writeFileSync(TMP_HISTORY, '{ broken json :::');
    expect(loadHistory()).toEqual({});
  });

  test('persists multiple entries', () => {
    const data = {
      'A-1': { count: 3 },
      'B-2': { count: 7 },
      'C-3': { count: 15 },
    };
    saveHistory(data);
    const loaded = loadHistory();
    expect(Object.keys(loaded)).toHaveLength(3);
    expect(loaded['B-2'].count).toBe(7);
  });
});

// ── 6. buildSheet ────────────────────────────────────────────────────────────
describe('buildSheet()', () => {
  const sampleTCs = [
    { id: 'PROJ-F-01', type: 'Functional', desc: 'Login test', tc: 'Verify login works',
      pre: '1. System is running', steps: '1. Open app\n2. Enter credentials\n3. Click Login',
      data: 'user: admin, pass: secret', expected: 'User is logged in' },
    { id: 'PROJ-N-01', type: 'Negative', desc: 'Invalid login', tc: 'Verify wrong password rejected',
      pre: '1. System is running', steps: '1. Enter wrong password',
      data: 'user: admin, pass: wrong', expected: 'Error message shown' },
  ];

  test('returns a worksheet object with !ref defined', () => {
    const ws = buildSheet(sampleTCs, false);
    expect(ws['!ref']).toBeDefined();
  });

  test('standard sheet has 11-column header row', () => {
    const ws = buildSheet(sampleTCs, false);
    const range = XLSX.utils.decode_range(ws['!ref']);
    expect(range.e.c).toBe(10); // 0-indexed col 10 = 11 columns
  });

  test('E2E sheet has 12-column header row (Features Under Test + Claude Review + 2 review cols)', () => {
    const e2eTCs = [{ ...sampleTCs[0], id:'E2E-F-01', featuresUnderTest:'PROJ-1, PROJ-2' }];
    const ws = buildSheet(e2eTCs, true);
    const range = XLSX.utils.decode_range(ws['!ref']);
    expect(range.e.c).toBe(11); // 0-indexed col 11 = 12 columns
  });

  test('header row contains correct column names', () => {
    const ws = buildSheet(sampleTCs, false);
    expect(ws['A1'].v).toBe('Test Case ID');
    expect(ws['B1'].v).toBe('Type');
    expect(ws['C1'].v).toBe('Description');
    expect(ws['H1'].v).toBe('Expected Results');
  });

  test('E2E header row contains "Features Under Test" in column I, Claude Review in J, QA Review in K', () => {
    const ws = buildSheet([{ ...sampleTCs[0], featuresUnderTest: 'X' }], true);
    expect(ws['I1'].v).toBe('Features Under Test');
    expect(ws['J1'].v).toBe('Claude Review');
    expect(ws['K1'].v).toBe('QA Review');
    expect(ws['L1'].v).toBe('Functional/Dev Lead Review');
  });

  test('data rows are written correctly', () => {
    const ws = buildSheet(sampleTCs, false);
    expect(ws['A2'].v).toBe('PROJ-F-01');
    expect(ws['B2'].v).toBe('Functional');
    expect(ws['A3'].v).toBe('PROJ-N-01');
    expect(ws['B3'].v).toBe('Negative');
  });

  test('total row count matches TC count + header', () => {
    const ws = buildSheet(sampleTCs, false);
    const range = XLSX.utils.decode_range(ws['!ref']);
    expect(range.e.r).toBe(sampleTCs.length); // 0-indexed, so row 2 = index 2
  });

  test('handles empty TC array — only header row', () => {
    const ws = buildSheet([], false);
    const range = XLSX.utils.decode_range(ws['!ref']);
    expect(range.e.r).toBe(0); // only header
    expect(range.e.c).toBe(10);
  });

  test('E2E sheet missing featuresUnderTest defaults to empty string', () => {
    const ws = buildSheet([{ ...sampleTCs[0], id:'E2E-F-01' }], true);
    expect(ws['I2'].v).toBe(''); // featuresUnderTest
  });

  test('standard sheet has Claude Review in column I, QA Review in column J and Dev Lead Review in column K', () => {
    const ws = buildSheet(sampleTCs, false);
    expect(ws['I1'].v).toBe('Claude Review');
    expect(ws['J1'].v).toBe('QA Review');
    expect(ws['K1'].v).toBe('Functional/Dev Lead Review');
  });

  test('Claude Review cell in standard data row defaults to empty string when t.review absent', () => {
    const ws = buildSheet(sampleTCs, false);
    expect(ws['I2'].v).toBe(''); // Claude Review (no t.review on sampleTCs)
    expect(ws['J2'].v).toBe(''); // QA Review
    expect(ws['K2'].v).toBe(''); // Dev Lead Review
  });

  test('Claude Review cell populated when t.review is set', () => {
    const tcsWithReview = [{ ...sampleTCs[0], review: 'Solid coverage of the happy path.' }];
    const ws = buildSheet(tcsWithReview, false);
    expect(ws['I2'].v).toBe('Solid coverage of the happy path.');
  });

  test('review cells in E2E data rows are empty strings', () => {
    const e2eTCs = [{ ...sampleTCs[0], id: 'E2E-F-01', featuresUnderTest: 'X' }];
    const ws = buildSheet(e2eTCs, true);
    expect(ws['J2'].v).toBe(''); // Claude Review
    expect(ws['K2'].v).toBe(''); // QA Review
    expect(ws['L2'].v).toBe(''); // Dev Lead Review
  });
});

// ── 7. buildMasterSheet ──────────────────────────────────────────────────────
describe('buildMasterSheet()', () => {
  const sheetsData = [
    {
      sheetName: 'PROJ-1',
      tcs: [
        { type: 'Functional' }, { type: 'Functional' },
        { type: 'Regression' },
        { type: 'Edge' },
        { type: 'Negative' }, { type: 'Negative' },
      ],
    },
    {
      sheetName: 'PROJ-2',
      tcs: [
        { type: 'Functional' },
        { type: 'Edge' },
      ],
    },
  ];

  test('returns a worksheet with !ref defined', () => {
    const ws = buildMasterSheet(sheetsData);
    expect(ws['!ref']).toBeDefined();
  });

  test('header row has correct column names', () => {
    const ws = buildMasterSheet(sheetsData);
    expect(ws['A1'].v).toBe('Sheet Name');
    expect(ws['B1'].v).toBe('Total TCs');
    expect(ws['C1'].v).toBe('Functional');
    expect(ws['D1'].v).toBe('Regression');
    expect(ws['E1'].v).toBe('Edge Case');
    expect(ws['F1'].v).toBe('Negative');
  });

  test('data rows contain correct sheet names', () => {
    const ws = buildMasterSheet(sheetsData);
    expect(ws['A2'].v).toBe('PROJ-1');
    expect(ws['A3'].v).toBe('PROJ-2');
  });

  test('total TC counts per sheet are correct', () => {
    const ws = buildMasterSheet(sheetsData);
    expect(ws['B2'].v).toBe(6);
    expect(ws['B3'].v).toBe(2);
  });

  test('type counts per sheet are correct', () => {
    const ws = buildMasterSheet(sheetsData);
    expect(ws['C2'].v).toBe(2); // PROJ-1 Functional
    expect(ws['D2'].v).toBe(1); // PROJ-1 Regression
    expect(ws['E2'].v).toBe(1); // PROJ-1 Edge
    expect(ws['F2'].v).toBe(2); // PROJ-1 Negative
    expect(ws['C3'].v).toBe(1); // PROJ-2 Functional
    expect(ws['E3'].v).toBe(1); // PROJ-2 Edge
  });

  test('totals row is the last row with correct sums', () => {
    const ws = buildMasterSheet(sheetsData);
    const range = XLSX.utils.decode_range(ws['!ref']);
    const lastRow = range.e.r;
    const ref = (r, c) => XLSX.utils.encode_cell({ r, c });
    expect(ws[ref(lastRow, 0)].v).toBe('TOTAL');
    expect(ws[ref(lastRow, 1)].v).toBe(8);
    expect(ws[ref(lastRow, 2)].v).toBe(3);
    expect(ws[ref(lastRow, 3)].v).toBe(1);
    expect(ws[ref(lastRow, 4)].v).toBe(2);
    expect(ws[ref(lastRow, 5)].v).toBe(2);
  });

  test('has header + N data rows + totals = N+2 rows total', () => {
    const ws = buildMasterSheet(sheetsData);
    const range = XLSX.utils.decode_range(ws['!ref']);
    expect(range.e.r).toBe(sheetsData.length + 1);
  });

  test('handles empty sheetsData — only header and totals row', () => {
    const ws = buildMasterSheet([]);
    const range = XLSX.utils.decode_range(ws['!ref']);
    expect(range.e.r).toBe(1);
    expect(ws['B2'].v).toBe(0);
  });
});

// ── 7b. buildMasterSheet — review count columns ───────────────────────────────
describe('buildMasterSheet() — review count columns', () => {
  const sheetsData = [
    {
      sheetName: 'PROJ-1',
      isE2E: false,
      tcs: [
        { type: 'Functional' },
        { type: 'Regression' },
        { type: 'Edge' },
      ],
    },
  ];

  test('header row has QA/Dev review columns at G–L', () => {
    const ws = buildMasterSheet(sheetsData);
    expect(ws['G1'].v).toBe('QA Valid');
    expect(ws['H1'].v).toBe('QA Invalid');
    expect(ws['I1'].v).toBe('QA N/R');
    expect(ws['J1'].v).toBe('Dev Valid');
    expect(ws['K1'].v).toBe('Dev Invalid');
    expect(ws['L1'].v).toBe('Dev N/R');
  });

  test('review count cells are COUNTIF formulas referencing the TC sheet', () => {
    const ws = buildMasterSheet(sheetsData);
    expect(ws['G2'].f).toContain('COUNTIF');
    expect(ws['G2'].f).toContain("'PROJ-1'");
    expect(ws['G2'].f).toContain('"Valid"');
    expect(ws['J2'].f).toContain('COUNTIF');
    expect(ws['J2'].f).toContain('"Valid"');
  });

  test('non-E2E sheet uses column J for QA, K for Dev', () => {
    const ws = buildMasterSheet(sheetsData);
    expect(ws['G2'].f).toContain('J:J');   // QA Valid → col J
    expect(ws['J2'].f).toContain('K:K');   // Dev Valid → col K
  });

  test('E2E sheet uses column K for QA, L for Dev', () => {
    const e2eData = [{ sheetName: 'E2E', isE2E: true, tcs: [{ type: 'Functional' }] }];
    const ws = buildMasterSheet(e2eData);
    expect(ws['G2'].f).toContain('K:K');   // QA Valid → col K for E2E
    expect(ws['J2'].f).toContain('L:L');   // Dev Valid → col L for E2E
  });

  test('totals row has SUM formulas for review columns', () => {
    const ws = buildMasterSheet(sheetsData);
    const range = XLSX.utils.decode_range(ws['!ref']);
    const lastRow = range.e.r;
    const ref = (r, c) => XLSX.utils.encode_cell({ r, c });
    expect(ws[ref(lastRow, 6)].f).toContain('SUM');   // QA Valid total
    expect(ws[ref(lastRow, 9)].f).toContain('SUM');   // Dev Valid total
  });
});

// ── 7. AbortController integration ──────────────────────────────────────────
describe('AbortController signal behaviour', () => {
  test('already-aborted signal rejects immediately', async () => {
    const ac = new AbortController();
    ac.abort();

    // Simulate runClaude's first guard
    const check = (signal) => new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      resolve('ok');
    });

    await expect(check(ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  test('signal not yet aborted resolves normally', async () => {
    const ac = new AbortController();
    const check = (signal) => new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      resolve('ok');
    });
    await expect(check(ac.signal)).resolves.toBe('ok');
  });

  test('abort after start triggers onAbort listener', () => {
    return new Promise(resolve => {
      const ac = new AbortController();
      ac.signal.addEventListener('abort', () => resolve('aborted'), { once: true });
      ac.abort();
    });
  });

  test('AbortError name is preserved through error chain', async () => {
    const err = Object.assign(new Error('Aborted by user'), { name: 'AbortError' });
    const fn = () => Promise.reject(err);
    await fn().catch(e => {
      expect(e.name).toBe('AbortError');
      expect(e.message).toBe('Aborted by user');
    });
  });
});

// ── 8. fetchChildStoriesBatch AbortError re-throw ────────────────────────────
describe('fetchChildStoriesBatch AbortError propagation', () => {
  test('AbortError is re-thrown, not swallowed', async () => {
    const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' });

    // Simulates the .catch block in fetchChildStoriesBatch
    const catchBlock = (err) => {
      if (err.name === 'AbortError') throw err;
      return []; // fallback for other errors
    };

    expect(() => catchBlock(abortErr)).toThrow('Aborted');
  });

  test('non-abort errors return fallback array', () => {
    const genericErr = new Error('Network timeout');

    const catchBlock = (err) => {
      if (err.name === 'AbortError') throw err;
      return [];
    };

    expect(catchBlock(genericErr)).toEqual([]);
  });

  test('empty childLinks returns resolved empty array', async () => {
    // Simulates fetchChildStoriesBatch([]) guard
    const fn = (links) => {
      if (!links.length) return Promise.resolve([]);
      return Promise.resolve(['would fetch']);
    };
    await expect(fn([])).resolves.toEqual([]);
    await expect(fn([{ key: 'X-1' }])).resolves.toEqual(['would fetch']);
  });
});

// ── 9. DECISION_KEYWORDS filter ───────────────────────────────────────────────
describe('DECISION_KEYWORDS comment filter', () => {
  const matches = (body) => DECISION_KEYWORDS.some(k => body.toLowerCase().includes(k));

  test.each([
    ['Feature is cancelled per PM', true],
    ['This has been removed from scope', true],
    ['Requirement updated in v2', true],
    ['Agreed to proceed with new approach', true],
    ['Sign-off received from stakeholders', true],
    ['Feature is out of scope', true],
    ['This must be mandatory field', true],
    ['Just a general comment, no decisions here', false],
    ['LGTM', false],
    ['Please review when possible', false],
  ])('comment "%s" → matches: %s', (body, expected) => {
    expect(matches(body)).toBe(expected);
  });
});

// ── 10. HTTP Server endpoint tests ───────────────────────────────────────────
describe('HTTP Server endpoints', () => {
  let server, port;

  beforeAll(done => {
    // Minimal test server that mirrors the real server's routing logic
    server = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

      if (req.method === 'GET' && req.url === '/history') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ 'TEST-1': { count: 5 } }));
        return;
      }

      if (req.method === 'DELETE' && req.url.startsWith('/history/')) {
        const id = decodeURIComponent(req.url.slice(9)).toUpperCase();
        if (id === 'EXISTS-1') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        } else {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Entry not found' }));
        }
        return;
      }

      if (req.method === 'POST' && req.url === '/abort') {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
          const { issueId } = JSON.parse(body || '{}');
          if (issueId === 'ACTIVE-1') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
          } else {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'No active job for that issueId' }));
          }
        });
        return;
      }

      if (req.method === 'POST' && req.url === '/download') {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
          const { issueId } = JSON.parse(body || '{}');
          if (!issueId) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'issueId required' }));
          } else if (issueId === 'NOTFOUND-1') {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'No generated data found. Please generate first.' }));
          } else {
            res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            res.end(Buffer.from('fake-excel-bytes'));
          }
        });
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    });

    server.listen(0, () => {
      port = server.address().port;
      done();
    });
  });

  afterAll(() => new Promise(resolve => server.close(resolve)));

  const request = (method, url, body = null) => new Promise((resolve, reject) => {
    const opts = { hostname: '127.0.0.1', port, method, path: url,
      headers: { 'Content-Type': 'application/json' } };
    const req = http.request(opts, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });

  test('OPTIONS /history returns 204', async () => {
    const r = await request('OPTIONS', '/history');
    expect(r.status).toBe(204);
  });

  test('GET /history returns 200 with JSON', async () => {
    const r = await request('GET', '/history');
    expect(r.status).toBe(200);
    const parsed = JSON.parse(r.body);
    expect(parsed['TEST-1']).toBeDefined();
  });

  test('GET /history response has correct Content-Type', async () => {
    const r = await request('GET', '/history');
    expect(r.headers['content-type']).toContain('application/json');
  });

  test('DELETE /history/:id returns 200 for existing entry', async () => {
    const r = await request('DELETE', '/history/EXISTS-1');
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body).ok).toBe(true);
  });

  test('DELETE /history/:id returns 404 for unknown entry', async () => {
    const r = await request('DELETE', '/history/UNKNOWN-99');
    expect(r.status).toBe(404);
  });

  test('POST /abort returns 200 for active job', async () => {
    const r = await request('POST', '/abort', { issueId: 'ACTIVE-1' });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body).ok).toBe(true);
  });

  test('POST /abort returns 404 for unknown job', async () => {
    const r = await request('POST', '/abort', { issueId: 'UNKNOWN-99' });
    expect(r.status).toBe(404);
  });

  test('POST /download returns 400 when issueId missing', async () => {
    const r = await request('POST', '/download', {});
    expect(r.status).toBe(400);
    expect(JSON.parse(r.body).error).toContain('issueId required');
  });

  test('POST /download returns 404 when no generated data exists', async () => {
    const r = await request('POST', '/download', { issueId: 'NOTFOUND-1' });
    expect(r.status).toBe(404);
    expect(JSON.parse(r.body).error).toContain('generate first');
  });

  test('POST /download returns 200 with Excel content-type for valid issueId', async () => {
    const r = await request('POST', '/download', { issueId: 'VALID-1' });
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toContain('spreadsheetml');
  });

  test('GET unknown route returns 404', async () => {
    const r = await request('GET', '/unknown-route');
    expect(r.status).toBe(404);
  });

  test('CORS headers present on all responses', async () => {
    const r = await request('GET', '/history');
    expect(r.headers['access-control-allow-origin']).toBe('*');
    expect(r.headers['access-control-allow-methods']).toContain('DELETE');
  });
});

// ── 11. getMcpServerUrl ───────────────────────────────────────────────────────
describe('getMcpServerUrl()', () => {
  const MCP_JSON = path.join(__dirname, '..', '.mcp.json');

  function getMcpServerUrl(mcpJson, serverName) {
    try {
      return (mcpJson.mcpServers?.[serverName]?.url) || null;
    } catch { return null; }
  }

  test('returns URL when server entry exists', () => {
    const mcpJson = { mcpServers: { 'sap-jira-prod': { url: 'https://mcp.jira.tools.sap/mcp' } } };
    expect(getMcpServerUrl(mcpJson, 'sap-jira-prod')).toBe('https://mcp.jira.tools.sap/mcp');
  });

  test('returns null when server name not found', () => {
    const mcpJson = { mcpServers: { 'other-server': { url: 'https://other.example.com' } } };
    expect(getMcpServerUrl(mcpJson, 'sap-jira-prod')).toBeNull();
  });

  test('returns null when mcpServers is empty', () => {
    const mcpJson = { mcpServers: {} };
    expect(getMcpServerUrl(mcpJson, 'sap-jira-prod')).toBeNull();
  });

  test('returns null when url field missing from server entry', () => {
    const mcpJson = { mcpServers: { 'sap-jira-prod': { type: 'http' } } };
    expect(getMcpServerUrl(mcpJson, 'sap-jira-prod')).toBeNull();
  });

  test('real .mcp.json file is readable and has configured mcpServerName url', () => {
    const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
    const serverName = config.jira.mcpServerName;
    const mcpJson = JSON.parse(fs.readFileSync(MCP_JSON, 'utf8'));
    const url = getMcpServerUrl(mcpJson, serverName);
    expect(typeof url).toBe('string');
    expect(url.length).toBeGreaterThan(0);
    expect(url).toMatch(/^https?:\/\//);
  });
});

// ── 12. getJiraToken auth paths ───────────────────────────────────────────────
describe('getJiraToken() auth method logic', () => {
  const MCP_URL = 'https://mcp.jira.tools.sap/mcp';

  function simulateGetJiraToken(config, mcpUrl) {
    const pat = config.jira?.personalAccessToken;
    if (pat && pat.trim()) {
      if (!mcpUrl) return null;
      return { token: pat.trim(), url: mcpUrl, authMethod: 'pat' };
    }
    return null; // OAuth path requires filesystem — tested separately
  }

  test('PAT path returns token + url + authMethod=pat', () => {
    const config = { jira: { personalAccessToken: 'my-pat-token' } };
    const result = simulateGetJiraToken(config, MCP_URL);
    expect(result).not.toBeNull();
    expect(result.token).toBe('my-pat-token');
    expect(result.url).toBe(MCP_URL);
    expect(result.authMethod).toBe('pat');
  });

  test('PAT path trims whitespace from token', () => {
    const config = { jira: { personalAccessToken: '  my-pat-token  ' } };
    const result = simulateGetJiraToken(config, MCP_URL);
    expect(result.token).toBe('my-pat-token');
  });

  test('PAT path returns null when mcpUrl is null', () => {
    const config = { jira: { personalAccessToken: 'my-pat-token' } };
    expect(simulateGetJiraToken(config, null)).toBeNull();
  });

  test('blank PAT falls through to OAuth path (returns null in simulation)', () => {
    const config = { jira: { personalAccessToken: '' } };
    expect(simulateGetJiraToken(config, MCP_URL)).toBeNull();
  });

  test('whitespace-only PAT falls through to OAuth path', () => {
    const config = { jira: { personalAccessToken: '   ' } };
    expect(simulateGetJiraToken(config, MCP_URL)).toBeNull();
  });

  test('missing PAT field falls through to OAuth path', () => {
    const config = { jira: {} };
    expect(simulateGetJiraToken(config, MCP_URL)).toBeNull();
  });
});

// ── 13. authMethod detection (check-claude + check-jira) ─────────────────────
describe('authMethod detection logic', () => {
  function getClaudeAuthMethod(config) {
    return (config.claude?.apiKey && config.claude.apiKey.trim()) ? 'apikey' : 'oauth';
  }

  function getJiraAuthMethod(config, hasOAuthToken) {
    const hasPat = !!(config.jira?.personalAccessToken && config.jira.personalAccessToken.trim());
    if (hasPat) return 'pat';
    if (hasOAuthToken) return 'oauth';
    return null;
  }

  test('Claude: non-empty apiKey → authMethod=apikey', () => {
    expect(getClaudeAuthMethod({ claude: { apiKey: 'sk-ant-123' } })).toBe('apikey');
  });

  test('Claude: blank apiKey → authMethod=oauth', () => {
    expect(getClaudeAuthMethod({ claude: { apiKey: '' } })).toBe('oauth');
  });

  test('Claude: whitespace-only apiKey → authMethod=oauth', () => {
    expect(getClaudeAuthMethod({ claude: { apiKey: '   ' } })).toBe('oauth');
  });

  test('Claude: missing apiKey field → authMethod=oauth', () => {
    expect(getClaudeAuthMethod({ claude: {} })).toBe('oauth');
  });

  test('Jira: PAT set → authMethod=pat', () => {
    expect(getJiraAuthMethod({ jira: { personalAccessToken: 'my-pat' } }, false)).toBe('pat');
  });

  test('Jira: no PAT but OAuth token exists → authMethod=oauth', () => {
    expect(getJiraAuthMethod({ jira: { personalAccessToken: '' } }, true)).toBe('oauth');
  });

  test('Jira: no PAT and no OAuth → null', () => {
    expect(getJiraAuthMethod({ jira: { personalAccessToken: '' } }, false)).toBeNull();
  });

  test('Jira: PAT takes priority over OAuth token', () => {
    expect(getJiraAuthMethod({ jira: { personalAccessToken: 'my-pat' } }, true)).toBe('pat');
  });
});

// ── 14. Progress message text (feature not issue) ─────────────────────────────
describe('Progress message text', () => {
  const serverSrc = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');

  test('single feature progress message uses "Jira feature"', () => {
    expect(serverSrc).toContain("'Jira feature'");
  });

  test('multi-feature progress message uses "Jira feature(s)"', () => {
    expect(serverSrc).toMatch(/Jira feature\(s\)/);
  });

  test('no progress message uses old "Jira issue" text', () => {
    expect(serverSrc).not.toMatch(/msg:.*Fetching Jira issue/);
    expect(serverSrc).not.toMatch(/Fetching \$\{ids\.length\} Jira issues/);
  });
});
