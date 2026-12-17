/**
 * Usage: node generate_tc.js
 *
 * Flow:
 *  1. Ask user for Jira Issue ID (once)
 *  2. Fetch Jira issue via `claude` CLI → MCP (server name from config.json)
 *  3. Generate TCs via `claude` CLI (no API key needed)
 *  4. Write <ISSUE-ID>_TestCases.xlsx
 */

const path         = require('path');
const fs           = require('fs');
const XLSX         = require('xlsx-js-style');
const JSZip        = require('jszip');
const readline     = require('readline');
const { spawn } = require('child_process');

// ── Load central config ───────────────────────────────────────────────────────
let CONFIG;
try {
  CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
} catch (e) {
  console.error('\n  ERROR: config.json not found or invalid.\n  Details:', e.message, '\n');
  process.exit(1);
}

const PROMPTS  = fs.readFileSync(path.join(__dirname, '..', 'prompts.md'), 'utf8');
const MCP_TOOL = `mcp__${CONFIG.jira.mcpServerName}__jira_get_issue`;

function extractPrompt(name) {
  const tag   = `<!-- prompt: ${name} -->`;
  const start = PROMPTS.indexOf(tag);
  const end   = PROMPTS.indexOf('<!-- end-prompt -->', start);
  if (start === -1 || end === -1) throw new Error(`Prompt "${name}" not found in prompts.md`);
  return PROMPTS.slice(start + tag.length, end).trim().replace(/\{\{mcpTool\}\}/g, MCP_TOOL);
}

function runClaude(prompt, extraArgs = []) {
  return new Promise((resolve, reject) => {
    const proc = spawn('claude', ['-p', '-', ...extraArgs], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env
    });

    let stdout = '', stderr = '';
    proc.stdout.on('data', d => { stdout += d; });
    proc.stderr.on('data', d => { stderr += d; });
    proc.stdin.write(prompt);
    proc.stdin.end();

    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error(`claude CLI timed out after ${CONFIG.claude.timeoutSeconds}s`));
    }, CONFIG.claude.timeoutSeconds * 1000);

    proc.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`claude exited ${code}: ${stderr.slice(0, 500)}`));
      resolve(stdout.trim());
    });
    proc.on('error', err => { clearTimeout(timer); reject(err); });
  });
}

// ── Progress logger ───────────────────────────────────────────────────────────
let dotTimer = null;

let currentLabel = '';

function printLine(msg) {
  process.stdout.write(msg + '\n');
}

function startSpinner(label) {
  currentLabel = label;
  printLine(`\n  [ IN PROGRESS ]  ${label}`);
  let count = 0;
  dotTimer = setInterval(() => {
    count++;
    printLine(`  [ IN PROGRESS ]  ${label} ... (${count * 3}s elapsed)`);
  }, 3000);
}

function stopSpinner(doneLabel, status = 'completed') {
  if (dotTimer) { clearInterval(dotTimer); dotTimer = null; }
  const statusText = status === 'completed' ? 'COMPLETED' : 'FAILED';
  printLine(`  [ ${statusText} ]  ${doneLabel}`);
}

// ── Prompt helper ─────────────────────────────────────────────────────────────
function askQuestion(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => {
    rl.question(question, answer => {
      rl.close();
      resolve(answer.trim().toUpperCase());
    });
  });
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

function fetchJiraViaMCP(issueId) {
  return new Promise((resolve, reject) => {
    const prompt = extractPrompt('jira-fetch').replace(/\{\{issueId\}\}/g, issueId);
    runClaude(prompt, ['--allowedTools', MCP_TOOL, '--model', CONFIG.claude.model])
      .then(raw => {
        const start = raw.indexOf('{'), end = raw.lastIndexOf('}');
        if (start === -1 || end === -1) return reject(new Error(`No JSON object in Jira response:\n${raw.slice(0, 300)}`));
        try {
          const data = safeParseJSON(raw.slice(start, end + 1));
          const jira = {
            summary:            data.summary            || '',
            description:        data.description        || '',
            attachments:        [],
            comments:           Array.isArray(data.comments)     ? data.comments     : [],
            linkedIssues:       Array.isArray(data.linkedIssues) ? data.linkedIssues : [],
            acceptanceCriteria: [],
          };

          // Guard — must have at minimum a summary before proceeding
          if (!jira.summary) return reject(new Error('Jira fetch incomplete — summary missing. Cannot generate test cases.'));

          resolve(jira);
        } catch {
          reject(new Error(`Failed to parse Jira response:\n${raw.slice(0, 300)}`));
        }
      })
      .catch(reject);
  });
}

const DECISION_KEYWORDS = [
  'cancel', 'cancelled', 'remove', 'removed', 'no longer', 'not required',
  'agreed', 'confirmed', 'decided', 'approved', 'sign-off', 'sign off',
  'moved to', 'out of scope', 'descoped', 'mandatory', 'must', 'should',
  'requirement', 'updated', 'changed', 'override'
];

function formatForPrompt(jira) {
  const ac = jira.acceptanceCriteria.length
    ? jira.acceptanceCriteria.map((item, i) => `${i + 1}. ${item}`).join('\n')
    : 'None provided.';

  const childStories = jira.linkedIssues
    .filter(l => l.linkType === 'Parent-Child' && l.direction === 'outward')
    .map(l => `- ${l.key}: ${l.summary}`)
    .join('\n') || 'None.';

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

  return { ac, childStories, existingTests, comments, attachments };
}

// ── Step 2: Generate TCs via claude CLI ──────────────────────────────────────
function buildPrompt(issueId, jira) {
  const { ac, childStories, existingTests, comments, attachments } = formatForPrompt(jira);
  return extractPrompt('tc-generate')
    .replace(/\{\{issueId\}\}/g,            issueId)
    .replace(/\{\{summary\}\}/g,            jira.summary)
    .replace(/\{\{description\}\}/g,        jira.description)
    .replace(/\{\{acceptanceCriteria\}\}/g, ac)
    .replace(/\{\{childStoriesDetail\}\}/g,  childStories)
    .replace(/\{\{comments\}\}/g,           comments)
    .replace(/\{\{attachments\}\}/g,        attachments)
    .replace(/\{\{existingTests\}\}/g,      existingTests);
}

function generateTestCases(issueId, jira) {
  return runClaude(buildPrompt(issueId, jira))
    .then(raw => {
      try { return safeParseJSON(extractJSON(raw)); }
      catch (e) { throw new Error(`TC response was not valid JSON: ${e.message}\n${raw.slice(0, 300)}`); }
    });
}

// ── Step 3: Write Excel ───────────────────────────────────────────────────────
function buildDVXml(sqrefs) {
  const formula = '&quot;Valid,Invalid,Not Required&quot;';
  const items = sqrefs.map(sqref =>
    `<dataValidation type="list" allowBlank="1" showDropDown="0" sqref="${sqref}">` +
    `<formula1>${formula}</formula1></dataValidation>`
  );
  return `<dataValidations count="${items.length}">${items.join('')}</dataValidations>`;
}

async function patchXlsxBuffer(buf, sheetDVMap) {
  const zip = await JSZip.loadAsync(buf);
  for (const [sheetNum, sqrefs] of Object.entries(sheetDVMap)) {
    const filePath = `xl/worksheets/sheet${sheetNum}.xml`;
    const xml = await zip.file(filePath).async('text');
    const dvXml = buildDVXml(sqrefs);
    // <dataValidations> must precede <ignoredErrors> per OOXML schema
    const patched = xml.includes('<ignoredErrors>')
      ? xml.replace('<ignoredErrors>', dvXml + '<ignoredErrors>')
      : xml.replace('</worksheet>', dvXml + '</worksheet>');
    zip.file(filePath, patched);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function writeExcel(issueId, tcs) {
  const headers = [
    'Test Case ID', 'Type', 'Description', 'Test Case',
    'Pre-Conditions', 'Test Steps', 'Test Data', 'Expected Results',
    'QA Review', 'Functional/Dev Lead Review'
  ];
  const rows = [headers, ...tcs.map(t => [t.id, t.type, t.desc, t.tc, t.pre, t.steps, t.data, t.expected, '', ''])];
  const ws = XLSX.utils.aoa_to_sheet(rows);

  ws['!cols'] = [
    { wch: 18 }, { wch: 14 }, { wch: 42 }, { wch: 55 },
    { wch: 48 }, { wch: 60 }, { wch: 40 }, { wch: 52 },
    { wch: 20 }, { wch: 20 },
  ];

  ws['!rows'] = [{ hpt: 30 }];
  for (let r = 1; r < rows.length; r++) ws['!rows'][r] = { hpt: 135 };

  ws['!freeze'] = { xSplit: 0, ySplit: 1, topLeftCell: 'A2', activeCell: 'A2', sqref: 'A2' };

  const BORDER = {
    top:    { style: 'thin', color: { rgb: 'D0D0D0' } },
    bottom: { style: 'thin', color: { rgb: 'D0D0D0' } },
    left:   { style: 'thin', color: { rgb: 'D0D0D0' } },
    right:  { style: 'thin', color: { rgb: 'D0D0D0' } },
  };
  const TYPE_FILL = { Functional:'DBEAFE', Regression:'EDE9FE', Edge:'FEF3C7', Negative:'FEE2E2' };
  const TYPE_FONT = { Functional:'1D4ED8', Regression:'6D28D9', Edge:'D97706', Negative:'B91C1C' };

  const range = XLSX.utils.decode_range(ws['!ref']);
  for (let R = range.s.r; R <= range.e.r; R++) {
    const isHeader = R === 0;
    const rowFill  = R % 2 === 1 ? 'F0F7FF' : 'FFFFFF';
    const typeRef  = XLSX.utils.encode_cell({ r: R, c: 1 });
    const typeVal  = ws[typeRef] ? String(ws[typeRef].v || '') : '';

    for (let C = range.s.c; C <= range.e.c; C++) {
      const ref = XLSX.utils.encode_cell({ r: R, c: C });
      if (!ws[ref]) ws[ref] = { t: 's', v: '' };

      if (isHeader) {
        ws[ref].s = {
          fill:      { patternType: 'solid', fgColor: { rgb: '0070F2' } },
          font:      { bold: true, color: { rgb: 'FFFFFF' }, sz: 10, name: 'Calibri' },
          alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
          border:    BORDER,
        };
      } else if (C === 0) {
        ws[ref].s = {
          fill:      { patternType: 'solid', fgColor: { rgb: rowFill } },
          font:      { bold: true, color: { rgb: '0057C2' }, sz: 9, name: 'Courier New' },
          alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
          border:    BORDER,
        };
      } else if (C === 1) {
        ws[ref].s = {
          fill:      { patternType: 'solid', fgColor: { rgb: TYPE_FILL[typeVal] || 'F5F5F5' } },
          font:      { bold: true, color: { rgb: TYPE_FONT[typeVal] || '333333' }, sz: 9, name: 'Calibri' },
          alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
          border:    BORDER,
        };
      } else {
        ws[ref].s = {
          fill:      { patternType: 'solid', fgColor: { rgb: rowFill } },
          font:      { sz: 9, name: 'Calibri', color: { rgb: '1D2D3E' } },
          alignment: { horizontal: 'left', vertical: 'center', wrapText: true },
          border:    BORDER,
        };
      }
    }
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, issueId.substring(0, 31));
  const outFile = `${issueId}_TestCases.xlsx`;
  const raw = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const patchedBuf = await patchXlsxBuffer(raw, { 1: ['I2:I1000', 'J2:J1000'] });
  fs.writeFileSync(outFile, patchedBuf);
  return outFile;
}

// ── MAIN ──────────────────────────────────────────────────────────────────────
(async () => {
  console.log('\n╔══════════════════════════════════════════╗');
  console.log('║      Jira → Test Case Generator          ║');
  console.log('╚══════════════════════════════════════════╝');

  const ISSUE_ID = await askQuestion('\n  Enter Jira Issue ID (e.g. ARTNGCS-1054): ');
  if (!ISSUE_ID) {
    console.error('\n  ERROR: Jira Issue ID cannot be empty.\n');
    process.exit(1);
  }

  console.log(`\n  Issue ID : ${ISSUE_ID}`);
  console.log('  ─────────────────────────────────────────');

  try {
    // ── Step 1: Fetch from Jira via MCP ────────────────────────────────────
    startSpinner('Fetching Jira issue');
    let jira;
    try {
      jira = await fetchJiraViaMCP(ISSUE_ID);
      stopSpinner('Fetching Jira issue');
    } catch (e) {
      stopSpinner('Fetching Jira issue', 'failed');
      throw e;
    }

    // ── Step 2: Generate TCs ────────────────────────────────────────────────
    startSpinner('Generating test cases');
    let tcs;
    try {
      tcs = await generateTestCases(ISSUE_ID, jira);
      stopSpinner(`Generating test cases (${tcs.length} TCs)`);
    } catch (e) {
      stopSpinner('Generating test cases', 'failed');
      throw e;
    }

    // ── Step 3: Write Excel ─────────────────────────────────────────────────
    startSpinner('Writing Excel file');
    let outFile;
    try {
      outFile = await writeExcel(ISSUE_ID, tcs);
      stopSpinner('Writing Excel file');
    } catch (e) {
      stopSpinner('Writing Excel file', 'failed');
      throw e;
    }

    // ── Done ────────────────────────────────────────────────────────────────
    console.log('\n  ─────────────────────────────────────────');
    console.log(`  Status  : COMPLETED`);
    console.log(`  Output  : ${outFile}`);
    console.log(`  Total   : ${tcs.length} test cases`);
    console.log('  ─────────────────────────────────────────\n');

  } catch (err) {
    console.error(`\n  ERROR: ${err.message}\n`);
    process.exit(1);
  }
})();
