/**
 * server.js  –  Local backend for the TC Generator HTML UI
 *
 * Endpoints:
 *   GET  /config               → returns safe config subset (port, model, mcpTool)
 *   GET  /health               → returns { ok: true, uptime }
 *   GET  /check-claude         → verifies claude CLI is installed and responsive
 *   GET  /check-confluence     → verifies Confluence MCP connectivity
 *   GET  /check-jira           → verifies Jira MCP tool is reachable via claude CLI
 *   GET  /history              → returns history.json
 *   DELETE /history/:issueId   → removes entry + deletes file
 *   GET  /instructions-history          → returns saved extra instructions list
 *   DELETE /instructions-history/:index → removes one instruction by index
 *   POST /generate             → streams SSE events while generating
 *   POST /save                 → records save path in history
 *   POST /download             → streams Excel binary to browser
 *   POST /open                 → opens a local file with the OS default app
 *
 * Run:  node server.js
 * Then open http://localhost:<port> in a browser
 */

const http   = require('http');
const https  = require('https');
const fs     = require('fs');
const path   = require('path');
const { spawn } = require('child_process');
const XLSX   = require('xlsx-js-style');
const JSZip  = require('jszip');

// ── Load central config ───────────────────────────────────────────────────────
let CONFIG;
try {
  CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
} catch (e) {
  console.error('\n  [ERR]  config.json not found or invalid JSON.\n         Copy config.json to the project folder and try again.\n         Details:', e.message, '\n');
  process.exit(1);
}

const PORT                = CONFIG.server.port;
const HISTORY_FILE        = path.join(__dirname, '..', 'data', 'tc_history.json');
const INSTRUCTIONS_FILE   = path.join(__dirname, '..', 'data', 'instructions_history.json');
const WIKI_HISTORY_FILE   = path.join(__dirname, '..', 'data', 'wiki_history.json');
const MAX_INSTRUCTIONS    = 20;
const MAX_WIKI_HISTORY    = 20;
const SERVER_START        = Date.now();
const MCP_SERVER          = CONFIG.jira.mcpServerName;

// ── Session log file (logs/server-YYYY-MM-DD_HH-MM-SS.log) ───────────────────
const LOGS_DIR = path.join(__dirname, '..', 'logs');
if (!fs.existsSync(LOGS_DIR)) fs.mkdirSync(LOGS_DIR, { recursive: true });
const _sessionTs = new Date().toISOString().replace('T', '_').replace(/:/g, '-').slice(0, 19);
const LOG_FILE = path.join(LOGS_DIR, `server-${_sessionTs}.log`);
const _logStream = fs.createWriteStream(LOG_FILE, { flags: 'a' });
const MCP_TOOL            = `mcp__${MCP_SERVER}__jira_get_issue`;
const WIKI_MCP_SERVER     = CONFIG.confluence?.mcpServerName || 'sap-confluence';
const WIKI_MCP_SEARCH     = `mcp__${WIKI_MCP_SERVER}__search_confluence`;
const WIKI_MCP_GET_PAGE   = `mcp__${WIKI_MCP_SERVER}__get_page_content`;


// Registry of in-flight generations: issueId → AbortController
const activeJobs = new Map();

const PROMPTS = fs.readFileSync(path.join(__dirname, '..', 'prompts.md'), 'utf8');

function extractPrompt(name) {
  const tag   = `<!-- prompt: ${name} -->`;
  const start = PROMPTS.indexOf(tag);
  const end   = PROMPTS.indexOf('<!-- end-prompt -->', start);
  if (start === -1 || end === -1) throw new Error(`Prompt "${name}" not found in prompts.md`);
  return PROMPTS.slice(start + tag.length, end).trim().replace(/\{\{mcpTool\}\}/g, MCP_TOOL);
}

// ── Logger ────────────────────────────────────────────────────────────────────

function log(level, msg) {
  const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const prefix = { INFO: '\x1b[36mINFO \x1b[0m', OK: '\x1b[32m OK  \x1b[0m', WARN: '\x1b[33mWARN \x1b[0m', ERR: '\x1b[31m ERR \x1b[0m' };
  console.log(`  [${ts}] ${prefix[level] || level}  ${msg}`);
  _logStream.write(`[${ts}] ${(level + '    ').slice(0, 4)}  ${msg}\n`);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function loadHistory() {
  try { return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')); }
  catch { return {}; }
}

function saveHistory(h) {
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(h, null, 2));
}

function loadInstructions() {
  try { return JSON.parse(fs.readFileSync(INSTRUCTIONS_FILE, 'utf8')); }
  catch { return []; }
}

function saveInstruction(text, ids) {
  const trimmed = text.trim();
  if (!trimmed) return;
  const entry = { text: trimmed, issueIds: ids, savedAt: new Date().toISOString() };
  let list = loadInstructions().filter(i => i.text !== trimmed);
  list.unshift(entry);
  if (list.length > MAX_INSTRUCTIONS) list = list.slice(0, MAX_INSTRUCTIONS);
  fs.writeFileSync(INSTRUCTIONS_FILE, JSON.stringify(list, null, 2));
}

function loadWikiHistory() {
  try { return JSON.parse(fs.readFileSync(WIKI_HISTORY_FILE, 'utf8')); }
  catch { return []; }
}

function saveWikiUrlHistory(urls) {
  if (!urls || !urls.length) return;
  const urlKey = urls.join('\n');
  let list = loadWikiHistory().filter(i => i.urls.join('\n') !== urlKey);
  list.unshift({ urls, savedAt: new Date().toISOString() });
  if (list.length > MAX_WIKI_HISTORY) list = list.slice(0, MAX_WIKI_HISTORY);
  fs.writeFileSync(WIKI_HISTORY_FILE, JSON.stringify(list, null, 2));
}

function runClaude(prompt, extraArgs = [], signal = null) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));

    // Inject API key if set in config — otherwise rely on existing OAuth credentials
    const claudeEnv = { ...process.env };
    if (CONFIG.claude.apiKey && CONFIG.claude.apiKey.trim()) {
      claudeEnv.ANTHROPIC_API_KEY = CONFIG.claude.apiKey.trim();
    }

    const proc = spawn('claude', ['-p', '-', ...extraArgs], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: claudeEnv,
      cwd: path.join(__dirname, '..'),
      windowsHide: true
    });
    let stdout = '', stderr = '';

    // Reset the inactivity timer on every chunk of output so the timeout
    // only fires if Claude goes completely silent, not just slow to finish.
    let timer = null;
    const resetTimer = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        proc.kill();
        reject(new Error(`claude CLI timed out after ${CONFIG.claude.timeoutSeconds}s`));
      }, CONFIG.claude.timeoutSeconds * 1000);
    };
    resetTimer();

    proc.stdout.on('data', d => { stdout += d; resetTimer(); });
    proc.stderr.on('data', d => { stderr += d; });
    proc.stdin.write(prompt);
    proc.stdin.end();

    const onAbort = () => {
      clearTimeout(timer);
      proc.kill();
      reject(Object.assign(new Error('Aborted by user'), { name: 'AbortError' }));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    proc.on('close', code => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (signal?.aborted) return;
      if (code !== 0) return reject(new Error(`claude exited ${code}: ${stderr.slice(0, 500)}`));
      resolve(stdout.trim());
    });
    proc.on('error', err => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(err);
    });
  });
}

function extractJSON(raw) {
  const start = raw.indexOf('[');
  const end   = raw.lastIndexOf(']');
  if (start === -1 || end === -1) throw new Error('No JSON array found in response');
  return raw.slice(start, end + 1);
}

// Repair common LLM JSON escaping failures before parsing
function safeParseJSON(raw) {
  try { return JSON.parse(raw); } catch (_) {}

  // Pass 1: strip ASCII control chars (keep tab/newline/CR)
  const badChars = [];
  for (let i = 0; i <= 8;  i++) badChars.push(String.fromCharCode(i));
  for (let i = 11; i <= 12; i++) badChars.push(String.fromCharCode(i));
  for (let i = 14; i <= 31; i++) badChars.push(String.fromCharCode(i));
  let s = raw;
  badChars.forEach(c => { s = s.split(c).join(''); });

  // Pass 2: fix lone backslashes inside JSON strings
  // Walk char-by-char: inside a string, a backslash not followed by a
  // valid JSON escape char is invalid — double it.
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
        if (validEsc.has(next)) {
          out += ch + next; i++;
        } else {
          out += '\\\\'; // double the backslash
        }
      } else {
        if (ch === '"') inStr = false;
        out += ch;
      }
    }
  }

  try { return JSON.parse(out); } catch (_) {}

  // Pass 3: markdown content (e.g. \*\*, \_, \#) leaves \\* \\_ etc inside JSON strings.
  // Replace every \\<non-escape-char> sequence with just the character itself.
  const pass3 = out.replace(/\\([^"\\\/bfnrtu])/g, '$1');
  try { return JSON.parse(pass3); } catch (_) {}

  throw new Error('Could not parse JSON even after repair');
}
// Patterns that indicate a genuine MCP auth failure — keep these specific enough
// that ordinary Jira ticket content (e.g. "credentials", "401 in acceptance criteria")
// doesn't trigger a false positive.
const AUTH_ERROR_PATTERNS = [
  'authentication has failed',
  'authentication failed',
  'token expired',
  'token has expired',
  'invalid token',
  'access token',
  'oauth',
  'please reauthenticate',
  'please re-authenticate',
  'session expired',
  'not authenticated',
];

// Only match near the beginning of the response (first 400 chars) where MCP error
// messages appear, or when the entire response is short (< 300 chars, i.e. no ticket body).
function isAuthError(text) {
  const trimmed = text.trim();
  const searchIn = trimmed.length < 300 ? trimmed.toLowerCase() : trimmed.slice(0, 400).toLowerCase();
  return AUTH_ERROR_PATTERNS.some(p => searchIn.includes(p));
}

// Read MCP server URL from .mcp.json — never hardcoded
function getMcpServerUrl() {
  try {
    const mcpJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.mcp.json'), 'utf8'));
    return (mcpJson.mcpServers?.[MCP_SERVER]?.url) || null;
  } catch { return null; }
}

// ── Confluence helpers (MCP-based) ───────────────────────────────────────────

function extractConfluencePageId(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const pathMatch = u.pathname.match(/\/pages\/(\d+)/);
    if (pathMatch) return pathMatch[1];
    const qp = u.searchParams.get('pageId');
    if (qp && /^\d+$/.test(qp)) return qp;
    return null;
  } catch { return null; }
}

async function fetchOnePageViaMCP(pageId, signal) {
  const prompt = extractPrompt('wiki-fetch-page')
    .replace(/\{\{wikiMcpTool\}\}/g, WIKI_MCP_GET_PAGE)
    .replace(/\{\{pageId\}\}/g, pageId);
  const raw = await runClaude(prompt, ['--allowedTools', WIKI_MCP_GET_PAGE, '--model', CONFIG.claude.model], signal);
  if (isAuthError(raw)) throw Object.assign(new Error('Confluence authentication failed — re-run "claude mcp" to authenticate.'), { authFailed: true });
  const start = raw.indexOf('{'), end = raw.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error(`No JSON in wiki page response for pageId=${pageId}`);
  const data = safeParseJSON(raw.slice(start, end + 1));
  return { title: data.title || 'Untitled', content: data.content || '(no content)' };
}

async function fetchConfluencePages(wikiUrls, signal) {
  const maxDepth = Math.min(5, Math.max(0, Number(CONFIG.confluence?.maxChildDepth ?? 2)));
  log('INFO', `[wiki] Fetching ${wikiUrls.length} URL(s) via MCP — maxChildDepth=${maxDepth}`);

  const allPages = [];
  for (const url of wikiUrls) {
    if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const pageId = extractConfluencePageId(url);
    if (!pageId) throw new Error(`Cannot extract page ID from: ${url}. Use .../pages/{id}/... or ?pageId={id} format.`);
    log('INFO', `[wiki] Fetching pageId=${pageId}`);
    const page = await fetchOnePageViaMCP(pageId, signal);
    allPages.push({ pageId, title: page.title, content: page.content, depth: 0 });
    log('INFO', `[wiki] Fetched "${page.title}" (${page.content.length} chars)`);
  }
  log('INFO', `[wiki] All URLs done — ${allPages.length} total page(s)`);

  if (CONFIG.confluence?.dumpWikiContent) {
    try {
      const dumpLines = allPages.map(p =>
        `${'='.repeat(60)}\n[depth ${p.depth}] ${p.title} (pageId: ${p.pageId})\n${'='.repeat(60)}\n${p.content}\n`
      ).join('\n');
      const dumpPath = require('path').join(__dirname, '..', 'data', 'wiki_dump.txt');
      require('fs').writeFileSync(dumpPath, `Wiki dump — ${new Date().toISOString()}\nURLs: ${wikiUrls.join(', ')}\nTotal pages: ${allPages.length}\n\n` + dumpLines, 'utf8');
      log('INFO', `[wiki] Content dumped to data/wiki_dump.txt`);
    } catch (e) {
      log('WARN', `[wiki] Could not write dump file: ${e.message}`);
    }
  }
  return allPages;
}

// ─────────────────────────────────────────────────────────────────────────────

// Read the best valid sap-jira token:
//   PAT from config.json takes priority (no OAuth needed)
//   Falls back to OAuth credentials in ~/.claude/.credentials.json
function getJiraToken() {
  // PAT path — use token from config + URL from .mcp.json
  if (CONFIG.jira.personalAccessToken && CONFIG.jira.personalAccessToken.trim()) {
    const mcpUrl = getMcpServerUrl();
    if (!mcpUrl) return null;
    return { token: CONFIG.jira.personalAccessToken.trim(), url: mcpUrl, authMethod: 'pat' };
  }
  // OAuth path — existing behaviour, unchanged
  try {
    const credsPath = path.join(process.env.USERPROFILE || process.env.HOME, '.claude', '.credentials.json');
    const creds = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
    const now = Date.now();
    const entry = Object.values(creds.mcpOAuth || {})
      .filter(v => v.serverName === MCP_SERVER && v.accessToken && (!v.expiresAt || v.expiresAt > now))
      .sort((a, b) => (b.expiresAt || 0) - (a.expiresAt || 0))[0];
    return entry ? { token: entry.accessToken, url: entry.serverUrl, authMethod: 'oauth' } : null;
  } catch { return null; }
}

// Ping the Jira MCP server directly with the stored token (no claude subprocess)
function checkJiraToken() {
  return new Promise(resolve => {
    const cred = getJiraToken();
    if (!cred) {
      const hasPat = !!(CONFIG.jira.personalAccessToken && CONFIG.jira.personalAccessToken.trim());
      const reason = hasPat
        ? 'PAT set in config.json but .mcp.json MCP server URL could not be read'
        : `No ${MCP_SERVER} OAuth token found — run: claude mcp, or set jira.personalAccessToken in config.json`;
      resolve({ ok: false, authFailed: true, authMethod: hasPat ? 'pat' : 'oauth', reason });
      return;
    }

    const mcpUrl = new URL(cred.url);
    // Send a minimal MCP tools/list request — just enough to confirm the token is valid
    const body = JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'tools/list', params: {}
    });
    const options = {
      hostname: mcpUrl.hostname,
      port: 443,
      path: mcpUrl.pathname,
      method: 'POST',
      headers: {
        'Content-Type':  'application/json',
        'Authorization': `Bearer ${cred.token}`,
        'Content-Length': Buffer.byteLength(body)
      },
      timeout: 10000
    };
    const req = https.request(options, res2 => {
      let data = '';
      res2.on('data', d => { data += d; });
      res2.on('end', () => {
        if (res2.statusCode === 401 || res2.statusCode === 403) {
          resolve({ ok: false, authFailed: true, authMethod: cred.authMethod, reason: `HTTP ${res2.statusCode}` });
        } else {
          resolve({ ok: true, authMethod: cred.authMethod });
        }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: true, authMethod: cred.authMethod }); });
    req.on('error', e => {
      // Network error (VPN off, DNS) — not an auth failure
      resolve({ ok: false, authFailed: false, authMethod: cred.authMethod, reason: e.message });
    });
    req.write(body);
    req.end();
  });
}

async function checkConfluence() {
  try {
    const prompt = extractPrompt('wiki-check')
      .replace(/\{\{wikiMcpTool\}\}/g, WIKI_MCP_SEARCH);
    const raw = await runClaude(prompt, ['--allowedTools', WIKI_MCP_SEARCH, '--model', CONFIG.claude.model], AbortSignal.timeout(20000));
    if (isAuthError(raw)) return { ok: false, authFailed: true, reason: 'Confluence authentication failed' };
    return { ok: true };
  } catch (e) {
    if (e.name === 'TimeoutError' || e.name === 'AbortError') return { ok: false, authFailed: false, reason: 'Connection timed out' };
    return { ok: false, authFailed: false, reason: e.message };
  }
}


function fetchJiraViaMCP(issueId, signal) {
  const prompt = extractPrompt('jira-fetch-full').replace(/\{\{issueId\}\}/g, issueId);
  return runClaude(prompt, ['--allowedTools', MCP_TOOL, '--model', CONFIG.claude.model], signal)
    .then(raw => {
      // Auth errors come back as plain English — check the whole response first
      if (isAuthError(raw)) {
        const authErr = Object.assign(
          new Error('Jira authentication failed — your MCP token has expired.\nClick "Re-authenticate Jira" in the status bar to log in again.'),
          { authFailed: true }
        );
        throw authErr;
      }

      const start = raw.indexOf('{'), end = raw.lastIndexOf('}');
      if (start === -1 || end === -1) {
        throw new Error(`No JSON object in Jira response:\n${raw.slice(0, 300)}`);
      }
      let data;
      try {
        data = safeParseJSON(raw.slice(start, end + 1));
      } catch (e) {
        const snippet = raw.slice(Math.max(0, start), Math.min(raw.length, start + 300));
        throw new Error(`Jira response JSON parse failed: ${e.message}\nSnippet: ${snippet}`);
      }

      const jira = {
        summary:            data.summary            || '',
        description:        data.description        || '',
        status:             data.status             || '',
        issuetype:          data.issuetype          || '',
        priority:           data.priority           || '',
        reporter:           data.reporter           || '',
        assignee:           data.assignee           || 'Unassigned',
        labels:             Array.isArray(data.labels)             ? data.labels             : [],
        created:            data.created            || '',
        updated:            data.updated            || '',
        attachments:        [],
        comments:           Array.isArray(data.comments)           ? data.comments           : [],
        linkedIssues:       Array.isArray(data.linkedIssues)       ? data.linkedIssues       : [],
        acceptanceCriteria: [],
        childStoriesDetail: [],
      };

      if (!jira.summary) throw new Error('Jira fetch incomplete — summary missing. Cannot generate test cases.');

      return jira;
    });
}

const MAX_CHILD_FETCH = CONFIG.jira.maxChildFetch;

const CHILD_BATCH_SIZE = 5; // parallel batches of this size

function fetchOneBatch(links, signal) {
  const childKeys = links.map(l => l.key).join(', ');
  const prompt = extractPrompt('jira-fetch-children-batch').replace(/\{\{childKeys\}\}/g, childKeys);
  return runClaude(prompt, ['--allowedTools', MCP_TOOL, '--model', CONFIG.claude.model], signal)
    .then(raw => {
      const start = raw.indexOf('['), end = raw.lastIndexOf(']');
      if (start === -1 || end === -1) return links.map(l => ({ key: l.key, summary: l.summary, description: '', acceptanceCriteria: [], comments: [] }));
      try {
        const parsed = safeParseJSON(raw.slice(start, end + 1));
        const fetched = parsed.filter(Boolean);
        const skipped = links.filter(l => !fetched.find(f => f.key === l.key));
        if (skipped.length) log('INFO', `fetchOneBatch — skipped ${skipped.length} Blocked/Cancelled: ${skipped.map(s => s.key).join(', ')}`);
        return fetched;
      }
      catch { return links.map(l => ({ key: l.key, summary: l.summary, description: '', acceptanceCriteria: [], comments: [] })); }
    })
    .catch(err => {
      if (err.name === 'AbortError') throw err;
      return links.map(l => ({ key: l.key, summary: l.summary, description: '', acceptanceCriteria: [], comments: [] }));
    });
}

async function fetchChildStoriesBatch(childLinks, signal) {
  if (!childLinks.length) return [];

  // Cap total, split into parallel batches of CHILD_BATCH_SIZE
  const toFetch = childLinks.slice(0, MAX_CHILD_FETCH);
  const batches = [];
  for (let i = 0; i < toFetch.length; i += CHILD_BATCH_SIZE) {
    batches.push(toFetch.slice(i, i + CHILD_BATCH_SIZE));
  }

  log('INFO', `fetchChildStoriesBatch — ${toFetch.length} stories in ${batches.length} parallel batch(es) of ${CHILD_BATCH_SIZE}`);
  const results = await Promise.all(batches.map(batch => fetchOneBatch(batch, signal)));
  const fetched = results.flat();

  // Any beyond the cap get summary-only stubs
  const extras = childLinks.slice(MAX_CHILD_FETCH).map(l => ({ key: l.key, summary: l.summary, description: '', acceptanceCriteria: [], comments: [] }));
  return [...fetched, ...extras];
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

  const childStoriesDetail = jira.childStoriesDetail.length
    ? jira.childStoriesDetail.map(c => {
        const acLines = c.acceptanceCriteria.length
          ? c.acceptanceCriteria.map((a, i) => `  AC-${i + 1}: ${a}`).join('\n')
          : '  None provided.';
        // Cap description at 800 chars to keep prompt size manageable
        const desc = c.description
          ? (c.description.length > 800 ? c.description.slice(0, 800) + '...' : c.description)
          : 'None.';
        // Cap to 1 most recent comment per child story
        const commentLines = (c.comments || []).slice(0, 1)
          .map(cm => `  [${cm.author}]: ${cm.body.slice(0, 300)}`)
          .join('\n');
        return `### ${c.key}: ${c.summary}\nDescription:\n${desc}\nAcceptance Criteria:\n${acLines}${commentLines ? `\nLatest comment:\n${commentLines}` : ''}`;
      }).join('\n\n')
    : 'None.';

  // Existing TCs: ID + title only — Claude uses these as a coverage reference, not full content
  const existingTests = jira.linkedIssues
    .filter(l => l.linkType === 'Tests' && l.direction === 'inward')
    .map(l => `- ${l.key}: ${l.summary}`)
    .join('\n') || 'None.';

  const comments = jira.comments
    .filter(c => DECISION_KEYWORDS.some(k => c.body.toLowerCase().includes(k)))
    .map(c => `[${c.author}]: ${c.body.slice(0, 500)}`)
    .join('\n\n') || 'None.';

  const attachments = jira.attachments.length
    ? jira.attachments.map(a => `- ${a.filename} (${a.url})`).join('\n')
    : 'None.';

  return { ac, childStoriesDetail, existingTests, comments, attachments };
}

function buildPrompt(issueId, jira, extraInstructions, tcMode, wikiContext) {
  const { ac, childStoriesDetail, existingTests, comments, attachments } = formatForPrompt(jira);
  const promptName = tcMode === 'concise' ? 'tc-generate-concise' : 'tc-generate';
  let prompt = extractPrompt(promptName)
    .replace(/\{\{issueId\}\}/g,             issueId)
    .replace(/\{\{summary\}\}/g,             jira.summary)
    .replace(/\{\{description\}\}/g,         jira.description)
    .replace(/\{\{acceptanceCriteria\}\}/g,  ac)
    .replace(/\{\{childStoriesDetail\}\}/g,  childStoriesDetail)
    .replace(/\{\{comments\}\}/g,            comments)
    .replace(/\{\{attachments\}\}/g,         attachments)
    .replace(/\{\{existingTests\}\}/g,       existingTests);
  if (wikiContext && wikiContext.trim()) {
    prompt += `\n\n## Wiki / Confluence reference pages (use as additional context for test case generation)\n${wikiContext.trim()}`;
  }
  if (extraInstructions && extraInstructions.trim()) {
    prompt += `\n\n## Additional instructions from the user (apply these on top of all rules above)\n${extraInstructions.trim()}`;
  }
  return prompt;
}

function buildWikiOnlyPrompt(wikiContext, extraInstructions, tcMode) {
  if (!wikiContext || !wikiContext.trim()) {
    const promptName = tcMode === 'concise' ? 'tc-generate-custom-concise' : 'tc-generate-custom';
    return extractPrompt(promptName).replace(/\{\{customContext\}\}/g, (extraInstructions || '').trim());
  }
  const promptName = tcMode === 'concise' ? 'tc-generate-wiki-concise' : 'tc-generate-wiki';
  let prompt = extractPrompt(promptName).replace(/\{\{wikiContext\}\}/g, wikiContext);
  if (extraInstructions?.trim()) {
    prompt += `\n\n## Additional instructions from the user (apply these on top of all rules above)\n${extraInstructions.trim()}`;
  }
  return prompt;
}

function generateTestCases(issueId, jira, signal, extraInstructions, tcMode, wikiContext) {
  return runClaude(buildPrompt(issueId, jira, extraInstructions, tcMode, wikiContext), ['--model', CONFIG.claude.model, '--tools', ''], signal)
    .then(raw => {
      try { return safeParseJSON(extractJSON(raw)); }
      catch (e) { throw new Error(`TC response was not valid JSON: ${e.message}\n${raw.slice(0, 300)}`); }
    });
}

async function reviewAndRefineTestCases(issueId, jira, tcs, signal, wikiContext = '', extraInstructions = '') {
  const cap = CONFIG.claude?.reviewDescriptionCap || 0;
  const desc = jira.description
    ? (cap > 0 ? jira.description.slice(0, cap) : jira.description)
    : '';
  const requirements = [
    `Feature: ${issueId} — ${jira.summary}`,
    desc ? `Description: ${desc}` : '',
    jira.acceptanceCriteria?.length
      ? `Acceptance Criteria:\n${jira.acceptanceCriteria.map((a, i) => `${i + 1}. ${a}`).join('\n')}`
      : '',
    wikiContext?.trim()
      ? `## Wiki / Confluence reference pages\n${wikiContext.trim()}`
      : '',
    extraInstructions?.trim()
      ? `## Additional instructions\n${extraInstructions.trim()}`
      : '',
  ].filter(Boolean).join('\n\n');

  const slimTcs = tcs.map(({ id, type, desc: d, tc, steps, expected }) => ({ id, type, desc: d, tc, steps, expected }));

  const prompt = extractPrompt('tc-review-refine')
    .replace(/\{\{issueId\}\}/g, issueId)
    + `\n\n## Requirements\n${requirements}`
    + `\n\n## Test Cases\n${JSON.stringify(slimTcs, null, 2)}`;

  const raw = await runClaude(prompt, ['--model', CONFIG.claude.model, '--tools', ''], signal);

  if (CONFIG.claude?.dumpReview) {
    fs.writeFileSync(path.join(__dirname, '..', 'data', 'review_dump.txt'), raw);
  }

  try {
    const results = safeParseJSON(extractJSON(raw));
    const resultMap = Object.fromEntries(results.map(r => [r.id, r]));
    return tcs.map(t => {
      const r = resultMap[t.id];
      if (!r) return t;
      const reviewNote = r.review || '';
      return {
        ...t,
        tc:       r.tc       ?? t.tc,
        pre:      r.pre      ?? t.pre,
        data:     r.data     ?? t.data,
        steps:    r.steps    ?? t.steps,
        expected: r.expected ?? t.expected,
        desc:     r.desc     ?? t.desc,
        review:   reviewNote ? `Claude refined this TC — ${reviewNote}` : '',
      };
    });
  } catch {
    log('WARN', '[review-refine] Failed to parse response — TCs unchanged, Claude Review blank');
    return tcs.map(t => ({ ...t, review: '' }));
  }
}

async function reviewAndRefineWikiTestCases(wikiContext, tcs, signal, extraInstructions = '') {
  const cap = CONFIG.claude?.reviewDescriptionCap || 0;
  const ctx = cap > 0 ? (wikiContext || '').slice(0, cap) : (wikiContext || '');
  const requirements = [
    ctx,
    extraInstructions?.trim() ? `## Additional instructions\n${extraInstructions.trim()}` : '',
  ].filter(Boolean).join('\n\n');

  const slimTcs = tcs.map(({ id, type, desc, tc, steps, expected }) => ({ id, type, desc, tc, steps, expected }));

  const prompt = extractPrompt('tc-review-refine')
    .replace(/\{\{issueId\}\}/g, 'WIKI')
    + `\n\n## Requirements\n${requirements}`
    + `\n\n## Test Cases\n${JSON.stringify(slimTcs, null, 2)}`;

  const raw = await runClaude(prompt, ['--model', CONFIG.claude.model, '--tools', ''], signal);

  if (CONFIG.claude?.dumpReview) {
    fs.writeFileSync(path.join(__dirname, '..', 'data', 'review_dump.txt'), raw);
  }

  try {
    const results = safeParseJSON(extractJSON(raw));
    const resultMap = Object.fromEntries(results.map(r => [r.id, r]));
    return tcs.map(t => {
      const r = resultMap[t.id];
      if (!r) return t;
      const reviewNote = r.review || '';
      return {
        ...t,
        tc:       r.tc       ?? t.tc,
        pre:      r.pre      ?? t.pre,
        data:     r.data     ?? t.data,
        steps:    r.steps    ?? t.steps,
        expected: r.expected ?? t.expected,
        desc:     r.desc     ?? t.desc,
        review:   reviewNote ? `Claude refined this TC — ${reviewNote}` : '',
      };
    });
  } catch {
    log('WARN', '[review-refine] Failed to parse wiki response — TCs unchanged, Claude Review blank');
    return tcs.map(t => ({ ...t, review: '' }));
  }
}

function buildE2EPrompt(allJiras) {
  const featuresBlock = allJiras.map(jira => {
    const { ac, childStoriesDetail } = formatForPrompt(jira);
    return `## Feature: ${jira.issueId}
Summary: ${jira.summary}

Description:
${jira.description}

Acceptance Criteria:
${ac}

Child Stories:
${childStoriesDetail}`;
  }).join('\n\n---\n\n');

  return extractPrompt('e2e-generate')
    .replace(/\{\{featuresBlock\}\}/g, featuresBlock);
}

function generateE2ETCs(allJiras, signal) {
  return runClaude(buildE2EPrompt(allJiras), ['--model', CONFIG.claude.model, '--tools', ''], signal)
    .then(raw => {
      try { return safeParseJSON(extractJSON(raw)); }
      catch (e) { throw new Error(`E2E TC response was not valid JSON: ${e.message}\n${raw.slice(0, 300)}`); }
    });
}

// ── Excel helpers ─────────────────────────────────────────────────────────────

function buildDVXml(sqrefs) {
  const formula = '&quot;Valid,Invalid,Not Required&quot;';
  const items = sqrefs.map(sqref =>
    `<dataValidation type="list" allowBlank="1" showDropDown="0" sqref="${sqref}">` +
    `<formula1>${formula}</formula1></dataValidation>`
  );
  return `<dataValidations count="${items.length}">${items.join('')}</dataValidations>`;
}

function buildCFXml(qaCol, devCol, dxfOffset = 0) {
  const rules = [
    { val: 'Valid',        fill: '92D050' },
    { val: 'Invalid',      fill: 'FFC7CE' },
    { val: 'Not Required', fill: 'FFF2CC' },
  ];
  // DXF fills use bgColor (not fgColor+patternType) to set the cell background in CF rules
  const dxfs = rules.map(({ fill }) =>
    `<dxf><fill><patternFill><bgColor rgb="FF${fill}"/></patternFill></fill></dxf>`
  );
  const cfBlocks = [qaCol, devCol].map((col, colIdx) =>
    `<conditionalFormatting sqref="${col}2:${col}1000">` +
    rules.map(({ val }, i) =>
      `<cfRule type="expression" priority="${colIdx * rules.length + i + 1}" dxfId="${dxfOffset + i}">` +
      `<formula>EXACT(${col}2,"${val}")</formula></cfRule>`
    ).join('') +
    `</conditionalFormatting>`
  );
  return { dxfs, cfBlocks };
}

async function patchXlsxBuffer(buf, sheetDVMap, sheetCFMap = {}) {
  const zip = await JSZip.loadAsync(buf);

  // Inject conditional formatting dxf styles into xl/styles.xml once if any CF sheets exist
  let dxfOffset = 0;
  if (Object.keys(sheetCFMap).length > 0) {
    const stylesXml = await zip.file('xl/styles.xml').async('text');
    const firstCF = Object.values(sheetCFMap)[0];
    const { dxfs } = buildCFXml(firstCF.qaCol, firstCF.devCol);
    const dxfXml = dxfs.join('');
    let patchedStyles;
    const emptyDxfs = /<dxfs count="0"\s*\/>/;
    const filledDxfs = /<dxfs count="(\d+)">/;
    if (emptyDxfs.test(stylesXml)) {
      dxfOffset = 0;
      patchedStyles = stylesXml.replace(emptyDxfs, `<dxfs count="${dxfs.length}">${dxfXml}</dxfs>`);
    } else if (filledDxfs.test(stylesXml)) {
      dxfOffset = parseInt(stylesXml.match(filledDxfs)[1], 10);
      patchedStyles = stylesXml
        .replace(filledDxfs, `<dxfs count="${dxfOffset + dxfs.length}">`)
        .replace('</dxfs>', dxfXml + '</dxfs>');
    } else {
      dxfOffset = 0;
      patchedStyles = stylesXml.replace('</styleSheet>', `<dxfs count="${dxfs.length}">${dxfXml}</dxfs></styleSheet>`);
    }
    zip.file('xl/styles.xml', patchedStyles);
  }

  for (const [sheetNum, sqrefs] of Object.entries(sheetDVMap)) {
    const filePath = `xl/worksheets/sheet${sheetNum}.xml`;
    let xml = await zip.file(filePath).async('text');

    // ECMA-376 §18.3.1.99 order: ...sheetData → conditionalFormatting → dataValidations → ignoredErrors...
    // Build CF xml (may be empty string if sheet not in cfMap)
    let cfXml = '';
    if (sheetCFMap[sheetNum]) {
      const { qaCol, devCol } = sheetCFMap[sheetNum];
      cfXml = buildCFXml(qaCol, devCol, dxfOffset).cfBlocks.join('');
    }
    const dvXml = buildDVXml(sqrefs);
    // Insert CF+DV together before <ignoredErrors> if present, else before </worksheet>
    const anchor = xml.includes('<ignoredErrors>') ? '<ignoredErrors>' : '</worksheet>';
    xml = xml.replace(anchor, cfXml + dvXml + anchor);

    zip.file(filePath, xml);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function buildSheet(tcs, isE2E = false) {
  const headers = isE2E
    ? ['Test Case ID', 'Type', 'Description', 'Test Case', 'Pre-Conditions', 'Test Data', 'Test Steps', 'Expected Results', 'Features Under Test', 'Claude Review', 'QA Review', 'Functional/Dev Lead Review']
    : ['Test Case ID', 'Type', 'Description', 'Test Case', 'Pre-Conditions', 'Test Data', 'Test Steps', 'Expected Results', 'Claude Review', 'QA Review', 'Functional/Dev Lead Review'];

  const rows = [
    headers,
    ...tcs.map(t => isE2E
      ? [t.id, t.type, t.desc, t.tc, t.pre, t.data, t.steps, t.expected, t.featuresUnderTest || '', t.review || '', '', '']
      : [t.id, t.type, t.desc, t.tc, t.pre, t.data, t.steps, t.expected, t.review || '', '', '']
    )
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);

  ws['!cols'] = isE2E
    ? [{ wch:18 },{ wch:14 },{ wch:40 },{ wch:52 },{ wch:45 },{ wch:38 },{ wch:58 },{ wch:50 },{ wch:30 },{ wch:40 },{ wch:20 },{ wch:20 }]
    : [{ wch:18 },{ wch:14 },{ wch:42 },{ wch:55 },{ wch:48 },{ wch:40 },{ wch:60 },{ wch:52 },{ wch:40 },{ wch:20 },{ wch:20 }];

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
  const E2E_HDR   = '1E3A5F';
  // Claude Review column index: 8 for non-E2E, 9 for E2E
  const REVIEW_COL = isE2E ? 9 : 8;

  const range = XLSX.utils.decode_range(ws['!ref']);
  for (let R = range.s.r; R <= range.e.r; R++) {
    const isHeader = R === 0;
    const rowFill  = R % 2 === 1 ? (isE2E ? 'EEF4FF' : 'F0F7FF') : 'FFFFFF';
    const typeRef  = XLSX.utils.encode_cell({ r: R, c: 1 });
    const typeVal  = ws[typeRef] ? String(ws[typeRef].v || '') : '';

    for (let C = range.s.c; C <= range.e.c; C++) {
      const ref = XLSX.utils.encode_cell({ r: R, c: C });
      if (!ws[ref]) ws[ref] = { t: 's', v: '' };
      if (isHeader) {
        ws[ref].s = {
          fill:      { patternType: 'solid', fgColor: { rgb: isE2E ? E2E_HDR : '0070F2' } },
          font:      { bold: true, color: { rgb: 'FFFFFF' }, sz: 10, name: 'Calibri' },
          alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
          border:    BORDER,
        };
      } else if (C === 0) {
        ws[ref].s = {
          fill:      { patternType: 'solid', fgColor: { rgb: rowFill } },
          font:      { bold: true, color: { rgb: isE2E ? '1E3A5F' : '0057C2' }, sz: 9, name: 'Courier New' },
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
      } else if (C === REVIEW_COL && !isHeader) {
        ws[ref].s = {
          fill:      { patternType: 'solid', fgColor: { rgb: 'F3E8FF' } },
          font:      { sz: 9, name: 'Calibri', color: { rgb: '6B21A8' } },
          alignment: { horizontal: 'left', vertical: 'center', wrapText: true },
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
  return ws;
}

function buildMasterSheet(sheetsData) {
  const BORDER = {
    top:    { style: 'thin', color: { rgb: 'D0D0D0' } },
    bottom: { style: 'thin', color: { rgb: 'D0D0D0' } },
    left:   { style: 'thin', color: { rgb: 'D0D0D0' } },
    right:  { style: 'thin', color: { rgb: 'D0D0D0' } },
  };
  const TYPE_HDR_FILL = { 2: 'DBEAFE', 3: 'EDE9FE', 4: 'FEF3C7', 5: 'FEE2E2' };
  const TYPE_HDR_FONT = { 2: '1D4ED8', 3: '6D28D9', 4: 'D97706', 5: 'B91C1C' };
  const QA_HDR_FILL  = 'D8F5D0';
  const QA_HDR_FONT  = '276221';
  const DEV_HDR_FILL = 'EDE9FE';
  const DEV_HDR_FONT = '6D28D9';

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
      cf(qaCol,  'Valid'),        cf(qaCol,  'Invalid'),        cf(qaCol,  'Not Required'),
      cf(devCol, 'Valid'),        cf(devCol, 'Invalid'),        cf(devCol, 'Not Required'),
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

  // aoa_to_sheet can't handle formula objects — extract them and patch after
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

  ws['!cols'] = [
    { wch: 28 }, { wch: 12 }, { wch: 14 }, { wch: 14 }, { wch: 12 }, { wch: 12 },
    { wch: 11 }, { wch: 11 }, { wch: 10 },
    { wch: 11 }, { wch: 11 }, { wch: 10 },
  ];
  ws['!rows'] = [{ hpt: 30 }];
  for (let r = 1; r < aoaRows.length; r++) ws['!rows'][r] = { hpt: 22 };
  ws['!freeze'] = { xSplit: 0, ySplit: 1, topLeftCell: 'A2', activeCell: 'A2', sqref: 'A2' };

  const totalRowIdx = aoaRows.length - 1;
  const range = XLSX.utils.decode_range(ws['!ref']);

  for (let R = range.s.r; R <= range.e.r; R++) {
    const isHeader = R === 0;
    const isTotals = R === totalRowIdx;
    const rowFill  = R % 2 === 1 ? 'F0F7FF' : 'FFFFFF';

    for (let C = range.s.c; C <= range.e.c; C++) {
      const ref = XLSX.utils.encode_cell({ r: R, c: C });
      if (!ws[ref]) ws[ref] = { t: 's', v: '' };

      if (isHeader) {
        let hFill, hFont;
        if (C <= 1)      { hFill = '0070F2'; hFont = 'FFFFFF'; }
        else if (C <= 5) { hFill = TYPE_HDR_FILL[C] || '0070F2'; hFont = TYPE_HDR_FONT[C] || 'FFFFFF'; }
        else if (C <= 8) { hFill = QA_HDR_FILL;  hFont = QA_HDR_FONT; }
        else             { hFill = DEV_HDR_FILL; hFont = DEV_HDR_FONT; }
        ws[ref].s = {
          fill:      { patternType: 'solid', fgColor: { rgb: hFill } },
          font:      { bold: true, color: { rgb: hFont }, sz: 10, name: 'Calibri' },
          alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
          border:    BORDER,
        };
      } else if (isTotals) {
        ws[ref].s = {
          fill:      { patternType: 'solid', fgColor: { rgb: 'E2EFDA' } },
          font:      { bold: true, color: { rgb: '375623' }, sz: 10, name: 'Calibri' },
          alignment: { horizontal: C === 0 ? 'left' : 'center', vertical: 'center' },
          border:    BORDER,
        };
      } else {
        ws[ref].s = {
          fill:      { patternType: 'solid', fgColor: { rgb: rowFill } },
          font:      { sz: 9, name: 'Calibri', color: { rgb: '1D2D3E' } },
          alignment: { horizontal: C === 0 ? 'left' : 'center', vertical: 'center' },
          border:    BORDER,
        };
      }
    }
  }
  return ws;
}

function buildLegendSheet() {
  const BORDER = {
    top:    { style: 'thin', color: { rgb: 'D0D0D0' } },
    bottom: { style: 'thin', color: { rgb: 'D0D0D0' } },
    left:   { style: 'thin', color: { rgb: 'D0D0D0' } },
    right:  { style: 'thin', color: { rgb: 'D0D0D0' } },
  };
  const SECTION_HDR = {
    fill:      { patternType: 'solid', fgColor: { rgb: '1D2D3E' } },
    font:      { bold: true, color: { rgb: 'FFFFFF' }, sz: 10, name: 'Calibri' },
    alignment: { horizontal: 'left', vertical: 'center' },
    border:    BORDER,
  };
  const COL_HDR = {
    fill:      { patternType: 'solid', fgColor: { rgb: '0070F2' } },
    font:      { bold: true, color: { rgb: 'FFFFFF' }, sz: 10, name: 'Calibri' },
    alignment: { horizontal: 'center', vertical: 'center' },
    border:    BORDER,
  };
  const REVIEW_ENTRIES = [
    { label: 'Valid',        fill: '92D050', font: '375623' },
    { label: 'Invalid',      fill: 'FFC7CE', font: '9C0006' },
    { label: 'Not Required', fill: 'FFF2CC', font: '7F6000' },
  ];
  const TYPE_ENTRIES = [
    { label: 'Functional', fill: 'DBEAFE', font: '1D4ED8' },
    { label: 'Regression', fill: 'EDE9FE', font: '6D28D9' },
    { label: 'Edge Case',  fill: 'FEF3C7', font: 'D97706' },
    { label: 'Negative',   fill: 'FEE2E2', font: 'B91C1C' },
  ];
  const aoa = [
    ['', '', ''],
    ['Review Status Colors', '', ''],
    ['Value', '', 'Color Sample'],
    ['Valid', '', 'Valid'],
    ['Invalid', '', 'Invalid'],
    ['Not Required', '', 'Not Required'],
    ['', '', ''],
    ['Test Type Colors', '', ''],
    ['Type', '', 'Color Sample'],
    ['Functional', '', 'Functional'],
    ['Regression', '', 'Regression'],
    ['Edge Case',  '', 'Edge Case'],
    ['Negative',   '', 'Negative'],
    ['', '', ''],
  ];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 20 }, { wch: 6 }, { wch: 20 }];
  ws['!rows'] = aoa.map((_, i) => ([0, 6, 13].includes(i) ? { hpt: 8 } : { hpt: 22 }));

  const styleCell = (r, c, style) => {
    const ref = XLSX.utils.encode_cell({ r, c });
    if (!ws[ref]) ws[ref] = { t: 's', v: '' };
    ws[ref].s = style;
  };
  const SPACER_S  = { fill: { patternType: 'solid', fgColor: { rgb: 'FFFFFF' } } };
  const DARK_BLANK = { fill: { patternType: 'solid', fgColor: { rgb: '1D2D3E' } }, border: BORDER };

  for (const R of [0, 6, 13]) for (let C = 0; C <= 2; C++) styleCell(R, C, SPACER_S);
  for (const R of [1, 7]) {
    styleCell(R, 0, SECTION_HDR);
    styleCell(R, 1, DARK_BLANK);
    styleCell(R, 2, DARK_BLANK);
  }
  for (const R of [2, 8]) for (let C = 0; C <= 2; C++) styleCell(R, C, COL_HDR);

  REVIEW_ENTRIES.forEach(({ fill, font }, i) => {
    const R = 3 + i;
    styleCell(R, 0, { fill: { patternType: 'solid', fgColor: { rgb: 'F8F8F8' } }, font: { sz: 9, name: 'Calibri', color: { rgb: '1D2D3E' } }, alignment: { horizontal: 'left', vertical: 'center' }, border: BORDER });
    styleCell(R, 1, { fill: { patternType: 'solid', fgColor: { rgb: 'FFFFFF' } }, border: BORDER });
    styleCell(R, 2, { fill: { patternType: 'solid', fgColor: { rgb: fill } }, font: { bold: true, color: { rgb: font }, sz: 9, name: 'Calibri' }, alignment: { horizontal: 'center', vertical: 'center' }, border: BORDER });
  });
  TYPE_ENTRIES.forEach(({ fill, font }, i) => {
    const R = 9 + i;
    styleCell(R, 0, { fill: { patternType: 'solid', fgColor: { rgb: 'F8F8F8' } }, font: { sz: 9, name: 'Calibri', color: { rgb: '1D2D3E' } }, alignment: { horizontal: 'left', vertical: 'center' }, border: BORDER });
    styleCell(R, 1, { fill: { patternType: 'solid', fgColor: { rgb: 'FFFFFF' } }, border: BORDER });
    styleCell(R, 2, { fill: { patternType: 'solid', fgColor: { rgb: fill } }, font: { bold: true, color: { rgb: font }, sz: 9, name: 'Calibri' }, alignment: { horizontal: 'center', vertical: 'center' }, border: BORDER });
  });
  return ws;
}

function buildExcelBuffer(issueId, tcs) {
  const wb = XLSX.utils.book_new();
  const masterData = [{ sheetName: issueId.substring(0, 31), tcs, isE2E: false }];
  XLSX.utils.book_append_sheet(wb, buildMasterSheet(masterData), 'Summary');
  XLSX.utils.book_append_sheet(wb, buildSheet(tcs, false), issueId.substring(0, 31));
  XLSX.utils.book_append_sheet(wb, buildLegendSheet(), 'Legend');
  const raw = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return patchXlsxBuffer(raw, { 2: ['J2:J1000', 'K2:K1000'] }, { 2: { qaCol: 'J', devCol: 'K' } });
}

function buildBothExcelBuffer(issueId, standardTcs, conciseTcs) {
  const wb = XLSX.utils.book_new();
  const masterData = [
    { sheetName: 'Standard', tcs: standardTcs, isE2E: false },
    { sheetName: 'Concise',  tcs: conciseTcs,  isE2E: false },
  ];
  XLSX.utils.book_append_sheet(wb, buildMasterSheet(masterData), 'Summary');
  XLSX.utils.book_append_sheet(wb, buildSheet(standardTcs, false), 'Standard');
  XLSX.utils.book_append_sheet(wb, buildSheet(conciseTcs,  false), 'Concise');
  XLSX.utils.book_append_sheet(wb, buildLegendSheet(), 'Legend');
  const raw = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return patchXlsxBuffer(raw,
    { 2: ['J2:J1000', 'K2:K1000'], 3: ['J2:J1000', 'K2:K1000'] },
    { 2: { qaCol: 'J', devCol: 'K' }, 3: { qaCol: 'J', devCol: 'K' } }
  );
}

function buildBothMultiExcelBuffer(perIssueTcs, e2eTcs) {
  // perIssueTcs: array of { issueId, standardTcs, conciseTcs }
  const wb = XLSX.utils.book_new();
  const masterData = [
    ...perIssueTcs.flatMap(({ issueId, standardTcs, conciseTcs }) => [
      { sheetName: `${issueId.substring(0, 24)}-Std`, tcs: standardTcs, isE2E: false },
      { sheetName: `${issueId.substring(0, 24)}-Con`, tcs: conciseTcs,  isE2E: false },
    ]),
    { sheetName: 'E2E', tcs: e2eTcs, isE2E: true },
  ];
  XLSX.utils.book_append_sheet(wb, buildMasterSheet(masterData), 'Summary');
  perIssueTcs.forEach(({ issueId, standardTcs, conciseTcs }) => {
    XLSX.utils.book_append_sheet(wb, buildSheet(standardTcs, false), `${issueId.substring(0, 24)}-Std`);
    XLSX.utils.book_append_sheet(wb, buildSheet(conciseTcs,  false), `${issueId.substring(0, 24)}-Con`);
  });
  XLSX.utils.book_append_sheet(wb, buildSheet(e2eTcs, true), 'E2E');
  XLSX.utils.book_append_sheet(wb, buildLegendSheet(), 'Legend');
  const raw = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const dvMap = {};
  const cfMap = {};
  const n = perIssueTcs.length;
  for (let i = 0; i < n * 2; i++) { dvMap[i + 2] = ['J2:J1000', 'K2:K1000']; cfMap[i + 2] = { qaCol: 'J', devCol: 'K' }; }
  dvMap[n * 2 + 2] = ['K2:K1000', 'L2:L1000'];
  cfMap[n * 2 + 2] = { qaCol: 'K', devCol: 'L' };
  return patchXlsxBuffer(raw, dvMap, cfMap);
}

function buildMultiExcelBuffer(perIssueTcs, e2eTcs) {
  // perIssueTcs: array of { issueId, tcs }
  const wb = XLSX.utils.book_new();
  const masterData = [
    ...perIssueTcs.map(({ issueId, tcs }) => ({ sheetName: issueId.substring(0, 31), tcs, isE2E: false })),
    { sheetName: 'E2E', tcs: e2eTcs, isE2E: true },
  ];
  XLSX.utils.book_append_sheet(wb, buildMasterSheet(masterData), 'Summary');
  perIssueTcs.forEach(({ issueId, tcs }) => {
    XLSX.utils.book_append_sheet(wb, buildSheet(tcs, false), issueId.substring(0, 31));
  });
  XLSX.utils.book_append_sheet(wb, buildSheet(e2eTcs, true), 'E2E');
  XLSX.utils.book_append_sheet(wb, buildLegendSheet(), 'Legend');
  const raw = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const dvMap = {};
  const cfMap = {};
  perIssueTcs.forEach((_, i) => { dvMap[i + 2] = ['J2:J1000', 'K2:K1000']; cfMap[i + 2] = { qaCol: 'J', devCol: 'K' }; });
  dvMap[perIssueTcs.length + 2] = ['K2:K1000', 'L2:L1000'];
  cfMap[perIssueTcs.length + 2] = { qaCol: 'K', devCol: 'L' };
  return patchXlsxBuffer(raw, dvMap, cfMap);
}

// ── CORS + JSON helpers ───────────────────────────────────────────────────────

function setCORS(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      try { resolve(JSON.parse(body)); }
      catch { resolve({}); }
    });
    req.on('error', reject);
  });
}

// ── In-memory TC store (issueId → tcs array) for the /save step ──────────────
const tcStore = {};

// ── HTTP Server ───────────────────────────────────────────────────────────────

const server = http.createServer(async (req, res) => {
  setCORS(res);

  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  log('INFO', `${req.method} ${req.url}`);

  // ── GET /history ────────────────────────────────────────────────────────────
  if (req.method === 'GET' && req.url === '/history') {
    const h = loadHistory();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(h));
    return;
  }

  // ── DELETE /history/:issueId ─────────────────────────────────────────────────
  if (req.method === 'DELETE' && req.url.startsWith('/history/')) {
    const issueId = decodeURIComponent(req.url.slice(9)).toUpperCase();
    const h = loadHistory();
    if (!h[issueId]) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Entry not found' }));
      return;
    }
    const savedPath = h[issueId].savedPath;
    delete h[issueId];
    saveHistory(h);
    // Try to delete the actual file if it exists and looks like an absolute path
    if (savedPath && path.isAbsolute(savedPath)) {
      try { fs.unlinkSync(savedPath); } catch { /* file may already be gone */ }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // ── GET /instructions-history ────────────────────────────────────────────────
  if (req.method === 'GET' && req.url === '/instructions-history') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(loadInstructions()));
    return;
  }

  // ── DELETE /instructions-history/:index ──────────────────────────────────────
  if (req.method === 'DELETE' && req.url.startsWith('/instructions-history/')) {
    const idx = parseInt(req.url.slice('/instructions-history/'.length), 10);
    const list = loadInstructions();
    if (isNaN(idx) || idx < 0 || idx >= list.length) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
      return;
    }
    list.splice(idx, 1);
    fs.writeFileSync(INSTRUCTIONS_FILE, JSON.stringify(list, null, 2));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // ── GET /wiki-history ────────────────────────────────────────────────────────
  if (req.method === 'GET' && req.url === '/wiki-history') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(loadWikiHistory()));
    return;
  }

  // ── DELETE /wiki-history/:index ──────────────────────────────────────────────
  if (req.method === 'DELETE' && req.url.startsWith('/wiki-history/')) {
    const idx = parseInt(req.url.slice('/wiki-history/'.length), 10);
    const list = loadWikiHistory();
    if (isNaN(idx) || idx < 0 || idx >= list.length) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
      return;
    }
    list.splice(idx, 1);
    fs.writeFileSync(WIKI_HISTORY_FILE, JSON.stringify(list, null, 2));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // ── GET /serve-html ─────────────────────────────────────────────────────────
  if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
    try {
      const html = fs.readFileSync(path.join(__dirname, '..', 'ui', 'index.html'));
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
      res.end(html);
    } catch {
      res.writeHead(404); res.end('index.html not found');
    }
    return;
  }

  // ── POST /generate  (SSE stream) ─────────────────────────────────────────
  if (req.method === 'POST' && req.url === '/generate') {
    const body      = await readBody(req);
    const issueIds         = Array.isArray(body.issueIds) ? body.issueIds.map(s => s.trim().toUpperCase()).filter(Boolean) : [];
    const issueId          = (body.issueId || '').trim().toUpperCase();
    const ids              = issueIds.length ? issueIds : (issueId ? [issueId] : []);
    const isMulti          = ids.length > 1;
    const jobKey           = ids.join('+');
    const extraInstructions = (body.extraInstructions || '').trim();
    const tcMode            = ['standard','concise','both'].includes(body.tcMode) ? body.tcMode : 'standard';
    const enableReview      = body.enableReview !== false;
    const wikiUrls = Array.isArray(body.wikiUrls)
      ? body.wikiUrls.map(u => (u || '').trim()).filter(u => u.startsWith('https://wiki.one.int.sap/')).slice(0, 5)
      : [];
    log('INFO', `[/generate] Received — ids:[${ids.join(',')}] wikiUrls:[${(body.wikiUrls||[]).join(' | ')}] filtered:[${wikiUrls.join(' | ')}] hasCustom:${!!(body.extraInstructions||'').trim()}`);
    const hasJira   = ids.length > 0;
    const hasWiki   = wikiUrls.length > 0;
    const hasCustom = !!extraInstructions;

    if (extraInstructions) saveInstruction(extraInstructions, ids);
    if (wikiUrls.length)   saveWikiUrlHistory(wikiUrls);

    if (!hasJira && !hasWiki && !hasCustom) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'At least one input required: Feature ID, Wiki URL, or Custom Context' }));
      return;
    }

    res.writeHead(200, {
      'Content-Type':  'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection':    'keep-alive'
    });

    const ac = new AbortController();
    const { signal } = ac;

    activeJobs.set(jobKey, ac);

    req.on('close', () => {
      if (!signal.aborted) {
        ac.abort();
        log('WARN', `[${jobKey}] TCP connection closed — aborting subprocess`);
      }
    });

    const send = (type, payload) => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify({ type, ...payload })}\n\n`);
    };

    try {
      const generatedAt = new Date();
      const startMs = Date.now();

      // ── Wiki-only / Custom-context-only path (no Jira IDs) ───────────────────
      if (!hasJira) {
        const wikiJobKey = (hasWiki
          ? 'wiki-' + wikiUrls.map(u => extractConfluencePageId(u) || 'x').join('+')
          : 'custom-context').toUpperCase();
        activeJobs.set(wikiJobKey, ac);

        try {
          let wikiContext = '';
          let firstTitle  = hasWiki ? 'Wiki TC' : (extraInstructions.slice(0, 60) + (extraInstructions.length > 60 ? '…' : ''));

          if (hasWiki) {
            send('progress', { step: 1, msg: `Fetching Confluence page(s) and child pages (up to 5 levels)...` });
            const pages = await fetchConfluencePages(wikiUrls, signal);
            firstTitle  = pages[0]?.title || 'Wiki TC';
            wikiContext = pages.map(p => `${'#'.repeat(Math.min(p.depth + 3, 6))} ${p.title}\n${p.content}`).join('\n\n---\n\n');
            log('OK', `[${wikiJobKey}] Wiki pages fetched — ${pages.length} page(s) (incl. children)`);
            pages.forEach(p => log('INFO', `[${wikiJobKey}]   ${'  '.repeat(p.depth)}${p.depth === 0 ? '┌' : '└'} [depth ${p.depth}] ${p.title} (${p.content.length} chars)`));
          } else {
            send('progress', { step: 1, msg: 'Custom context provided — skipping fetch step' });
          }

          send('progress', { step: 2, msg: 'Generating test cases via Claude...' });
          const prompt = buildWikiOnlyPrompt(wikiContext, extraInstructions, tcMode === 'both' ? 'standard' : tcMode);
          const promptSize = prompt.length;
          log('INFO', `[${wikiJobKey}] Step 2 — Calling Claude (prompt: ${promptSize} chars / ~${Math.round(promptSize/4)} tokens, model: ${CONFIG.claude.model})`);
          const t2 = Date.now();
          const rawTcs = await runClaude(prompt, ['--model', CONFIG.claude.model, '--tools', ''], signal);
          let tcs      = safeParseJSON(extractJSON(rawTcs));
          if (!tcs || !Array.isArray(tcs)) throw new Error('Claude returned invalid TC JSON for wiki/context input');
          const tcBreakdown = ['Functional','Regression','Edge','Negative']
            .map(type => { const n = tcs.filter(t => t.type === type).length; return n ? `${type}: ${n}` : null; })
            .filter(Boolean).join(' / ');
          log('OK', `[${wikiJobKey}] Step 2 — ${tcs.length} TCs generated (${tcBreakdown}) in ${Math.round((Date.now()-t2)/1000)}s`);

          const tcIds = tcs.map(t => t.id).join(', ');
          if (enableReview) {
            send('progress', { step: 3, msg: `Claude is reviewing & refining ${tcs.length} TCs...` });
            log('INFO', `[${wikiJobKey}] Step 3 — Review+Refine: ${tcIds}`);
            const t3w = Date.now();
            tcs = await reviewAndRefineWikiTestCases(wikiContext, tcs, signal, extraInstructions);
            log('OK', `[${wikiJobKey}] Step 3 — Review+Refine complete in ${Math.round((Date.now()-t3w)/1000)}s`);
          } else {
            send('progress', { step: 3, msg: 'Skipped' });
            log('INFO', `[${wikiJobKey}] Step 3 — Skipped (enableReview=false)`);
          }

          send('progress', { step: 4, msg: 'Building Excel file...' });
          log('INFO', `[${wikiJobKey}] Step 4 — Building Excel...`);
          const sheetName = firstTitle.replace(/[\\/*?[\]:]/g, '').slice(0, 31) || 'Wiki TC';
          const wb = XLSX.utils.book_new();
          const masterData = [{ sheetName, tcs, isE2E: false }];
          XLSX.utils.book_append_sheet(wb, buildMasterSheet(masterData), 'Summary');
          XLSX.utils.book_append_sheet(wb, buildSheet(tcs, false), sheetName);
          XLSX.utils.book_append_sheet(wb, buildLegendSheet(), 'Legend');
          const rawBuf  = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
          const buffer  = await patchXlsxBuffer(rawBuf, { 2: ['J2:J1000', 'K2:K1000'] }, { 2: { qaCol: 'J', devCol: 'K' } });
          const elapsedMs = Date.now() - startMs;
          tcStore[wikiJobKey] = { tcs, buffer, generatedAt: generatedAt.toISOString(), elapsedMs, tcMode, summary: firstTitle };
          log('OK', `[${wikiJobKey}] Done — ${tcs.length} TCs, Excel ready, total elapsed: ${Math.round(elapsedMs/1000)}s`);

          // Write to history file so it persists across sessions (no savedPath yet — written on explicit save)
          try {
            const h = loadHistory();
            h[wikiJobKey] = {
              issueId:     wikiJobKey,
              summary:     firstTitle,
              count:       tcs.length,
              savedPath:   '',
              generatedAt: generatedAt.toISOString(),
              elapsedMs,
              tcMode,
              wikiUrls
            };
            saveHistory(h);
          } catch (he) {
            log('WARN', `[${wikiJobKey}] Could not write history: ${he.message}`);
          }

          activeJobs.delete(wikiJobKey);
          const typeCounts = {};
          ['Functional','Regression','Edge','Negative'].forEach(type => {
            const n = tcs.filter(t => t.type === type).length;
            if (n) typeCounts[type] = n;
          });
          send('done', {
            issueId:  wikiJobKey,
            count:    tcs.length,
            summary:  firstTitle,
            elapsedMs: Date.now() - startMs,
            typeCounts,
            tcMode,
            preview:  tcs.map(t => ({ id: t.id, type: t.type, desc: t.desc, tc: t.tc }))
          });
        } catch (err) {
          activeJobs.delete(wikiJobKey);
          if (err.name === 'AbortError') { send('error', { msg: 'Cancelled' }); }
          else { send('error', { msg: err.message, authFailed: false }); }
          log('ERR', `[${wikiJobKey}] Wiki-only TC generation failed: ${err.message}`);
        } finally {
          if (!res.writableEnded) res.end();
        }
        return;
      }
      // ─────────────────────────────────────────────────────────────────────────

      if (isMulti) {
        // ── MULTI-ISSUE MODE ──────────────────────────────────────────────────

        // Step 1 — Fetch all issues + child stories in parallel
        const inputSummary = [
          `${ids.length} Jira feature(s)`,
          hasWiki   ? `${wikiUrls.length} Wiki URL(s)` : null,
          hasCustom ? 'Custom Context'                  : null,
        ].filter(Boolean).join(' + ');
        log('INFO', `[${jobKey}] Step 1 — Fetching: ${inputSummary}`);
        send('progress', { step: 1, msg: `Fetching ${inputSummary}...` });

        if (hasWiki) log('INFO', `[${jobKey}] Step 1 — Wiki URLs: ${wikiUrls.join(', ')}`);
        if (hasCustom) log('INFO', `[${jobKey}] Step 1 — Custom context: "${extraInstructions.slice(0, 80)}${extraInstructions.length > 80 ? '…' : ''}"`);

        const [allJirasRaw, wikiPagesMulti] = await Promise.all([
          Promise.all(ids.map(async id => {
            const jira = await fetchJiraViaMCP(id, signal);
            jira.issueId = id;
            const childLinks = jira.linkedIssues.filter(l => l.linkType === 'Parent-Child' && l.direction === 'outward');
            if (childLinks.length) {
              jira.childStoriesDetail = await fetchChildStoriesBatch(childLinks, signal);
            }
            return jira;
          })),
          hasWiki ? fetchConfluencePages(wikiUrls, signal) : Promise.resolve([])
        ]);
        const allJiras = allJirasRaw;
        const wikiContext = wikiPagesMulti.map(p => `${'#'.repeat(Math.min(p.depth + 3, 6))} ${p.title}\n${p.content}`).join('\n\n---\n\n');

        const totalChildren = allJiras.reduce((s, j) => s + j.childStoriesDetail.length, 0);
        if (hasWiki) {
          log('OK', `[${jobKey}] Step 1 — Wiki fetched: ${wikiPagesMulti.length} page(s) (incl. children) from ${wikiUrls.length} URL(s)`);
          wikiPagesMulti.forEach(p => log('INFO', `[${jobKey}]   ${'  '.repeat(p.depth)}${p.depth === 0 ? '┌' : '└'} [depth ${p.depth}] ${p.title} (${p.content.length} chars)`));
        }
        log('OK', `[${jobKey}] Step 1 — All ${ids.length} issues fetched, ${totalChildren} child stories total`);
        const progressParts = [
          `${ids.length} issues fetched — ${totalChildren} child stor${totalChildren === 1 ? 'y' : 'ies'} loaded`,
          hasWiki   ? `${wikiPagesMulti.length} wiki page(s) fetched` : null,
          hasCustom ? 'custom context included'                        : null,
        ].filter(Boolean).join(' · ');
        send('progress', { step: 1, msg: progressParts });

        // Send one jira-details event per issue so the UI can render individual cards
        send('jira-details-multi', { jobKey, count: allJiras.length });
        allJiras.forEach(jira => {
          const fc = jira.comments.filter(c => DECISION_KEYWORDS.some(k => c.body.toLowerCase().includes(k)));
          send('jira-details', {
            issueId:        jira.issueId,
            summary:        jira.summary,
            status:         jira.status,
            issuetype:      jira.issuetype,
            priority:       jira.priority,
            reporter:       jira.reporter,
            assignee:       jira.assignee,
            labels:         jira.labels,
            created:        jira.created,
            updated:        jira.updated,
            description:    jira.description,
            childCount:     jira.childStoriesDetail.length,
            childStoryIds:  jira.childStoriesDetail.map(c => c.key),
            existingTcCount:jira.linkedIssues.filter(l => l.linkType === 'Tests' && l.direction === 'inward').length,
            commentCount:   fc.length,
            isMultiCard:    true,
          });
        });

        // Step 2a — Generate per-issue TCs in parallel
        log('INFO', `[${jobKey}] Step 2a — Generating per-issue TCs for ${ids.length} issues in parallel...`);
        send('progress', { step: 2, msg: tcMode === 'both' ? `Generating Standard + Concise TCs for ${ids.length} issues...` : `Generating individual TCs for ${ids.length} issues...` });

        const perIssueTcs = await Promise.all(allJiras.map(async jira => {
          const t2i = Date.now();
          if (tcMode === 'both') {
            const [standardTcs, conciseTcs] = await Promise.all([
              generateTestCases(jira.issueId, jira, signal, extraInstructions, 'standard', wikiContext),
              generateTestCases(jira.issueId, jira, signal, extraInstructions, 'concise', wikiContext),
            ]);
            log('OK', `[${jobKey}]   ${jira.issueId} — Standard:${standardTcs.length} Concise:${conciseTcs.length} in ${Math.round((Date.now()-t2i)/1000)}s`);
            return { issueId: jira.issueId, tcs: standardTcs, standardTcs, conciseTcs };
          } else {
            const promptSize = buildPrompt(jira.issueId, jira, extraInstructions, tcMode, wikiContext).length;
            log('INFO', `[${jobKey}]   ${jira.issueId} — prompt ${promptSize} chars (~${Math.round(promptSize/4)} tokens)`);
            const tcs = await generateTestCases(jira.issueId, jira, signal, extraInstructions, tcMode, wikiContext);
            log('OK', `[${jobKey}]   ${jira.issueId} — ${tcs.length} TCs in ${Math.round((Date.now()-t2i)/1000)}s`);
            return { issueId: jira.issueId, tcs };
          }
        }));

        const perIssueTotal = perIssueTcs.reduce((s, p) => s + p.tcs.length, 0);
        send('progress', { step: 2, msg: `${perIssueTotal} individual TCs generated — now generating E2E TCs...` });

        // Step 2b — Generate E2E TCs
        log('INFO', `[${jobKey}] Step 2b — Generating E2E test cases...`);
        const e2eTcs = await generateE2ETCs(allJiras, signal);
        const breakdown = ['Functional','Regression','Edge','Negative']
          .map(type => { const n = e2eTcs.filter(t => t.type === type).length; return n ? `${type}: ${n}` : null; })
          .filter(Boolean).join(' / ');
        log('OK', `[${jobKey}] Step 2b — ${e2eTcs.length} E2E TCs (${breakdown})`);
        send('progress', { step: 2, msg: `${perIssueTotal} individual + ${e2eTcs.length} E2E TCs generated` });

        // Step 3 — Claude Review + Refine
        log('INFO', `[${jobKey}] Step 3 — Self-evaluating TCs via Claude...`);
        const t3m = Date.now();
        if (enableReview) {
          for (const item of perIssueTcs) {
            const jira = allJiras.find(j => j.issueId === item.issueId);
            const tcList = (tcMode === 'both' ? item.standardTcs : item.tcs) || [];
            const tcIds = tcList.map(t => t.id).join(', ');
            send('progress', { step: 3, msg: `Claude is reviewing & refining ${tcList.length} TCs for ${item.issueId}...` });
            log('INFO', `[${jobKey}] Step 3 — Review+Refine ${item.issueId}: ${tcIds}`);
            if (tcMode === 'both') {
              [item.standardTcs, item.conciseTcs] = await Promise.all([
                reviewAndRefineTestCases(item.issueId, jira, item.standardTcs, signal, wikiContext, extraInstructions),
                reviewAndRefineTestCases(item.issueId, jira, item.conciseTcs, signal, wikiContext, extraInstructions),
              ]);
              item.tcs = item.standardTcs;
            } else {
              item.tcs = await reviewAndRefineTestCases(item.issueId, jira, item.tcs, signal, wikiContext, extraInstructions);
            }
          }
          log('OK', `[${jobKey}] Step 3 — Review + Refine complete in ${Math.round((Date.now()-t3m)/1000)}s`);
        } else {
          send('progress', { step: 3, msg: 'Skipped' });
          log('INFO', `[${jobKey}] Step 3 — Skipped (enableReview=false)`);
        }

        // Step 4 — Build multi-sheet Excel
        log('INFO', `[${jobKey}] Step 4 — Building multi-sheet Excel workbook...`);
        send('progress', { step: 4, msg: 'Building multi-sheet Excel workbook...' });
        const buffer    = await (tcMode === 'both'
          ? buildBothMultiExcelBuffer(perIssueTcs, e2eTcs)
          : buildMultiExcelBuffer(perIssueTcs, e2eTcs));
        const elapsedMs = Date.now() - startMs;
        const totalTcs  = perIssueTotal + e2eTcs.length;
        tcStore[jobKey] = { tcs: [...perIssueTcs.flatMap(p => p.tcs), ...e2eTcs], buffer, generatedAt: generatedAt.toISOString(), elapsedMs, tcMode, summary: ids.join(', ') };
        log('OK', `[${jobKey}] Step 4 — Excel ready (${(buffer.length / 1024).toFixed(1)} KB)`);
        send('progress', { step: 4, msg: tcMode === 'both' ? 'Excel ready — Standard + Concise + E2E sheets' : 'Excel ready' });

        log('OK', `[${jobKey}] Done — ${totalTcs} TCs in ${Math.round(elapsedMs / 1000)}s`);
        const allPreviewTcs = [
          ...perIssueTcs.flatMap(p => p.tcs),
          ...e2eTcs
        ];
        const typeCounts = {};
        ['Functional','Regression','Edge','Negative'].forEach(type => {
          const n = allPreviewTcs.filter(t => t.type === type).length;
          if (n) typeCounts[type] = n;
        });
        send('done', {
          issueId:    jobKey,
          count:      totalTcs,
          e2eCount:   e2eTcs.length,
          summary:    ids.join(', '),
          elapsedMs,
          typeCounts,
          tcMode,
          preview:    allPreviewTcs.map(t => ({ id: t.id, type: t.type, desc: t.desc, tc: t.tc }))
        });

      } else {
        // ── SINGLE-ISSUE MODE (unchanged) ─────────────────────────────────────
        const id = ids[0];

        const singleInputSummary = [
          'Jira feature',
          hasWiki   ? `${wikiUrls.length} Wiki URL(s)` : null,
          hasCustom ? 'Custom Context'                  : null,
        ].filter(Boolean).join(' + ');
        log('INFO', `[${id}] Step 1 — Fetching: ${singleInputSummary}`);
        send('progress', { step: 1, msg: `Fetching ${singleInputSummary}...` });

        if (hasWiki)   log('INFO', `[${id}] Step 1 — Wiki URLs: ${wikiUrls.join(', ')}`);
        if (hasCustom) log('INFO', `[${id}] Step 1 — Custom context: "${extraInstructions.slice(0, 80)}${extraInstructions.length > 80 ? '…' : ''}"`);

        const jira = await fetchJiraViaMCP(id, signal);

        const childLinks = jira.linkedIssues.filter(l => l.linkType === 'Parent-Child' && l.direction === 'outward');
        if (childLinks.length) {
          const fetchCount = Math.min(childLinks.length, MAX_CHILD_FETCH);
          send('progress', { step: 1, msg: `Fetching ${fetchCount} child stor${fetchCount === 1 ? 'y' : 'ies'} (batched)...` });
          log('INFO', `[${id}] Step 1b — Batch-fetching ${fetchCount} child stories...`);
          const t1b = Date.now();
          jira.childStoriesDetail = await fetchChildStoriesBatch(childLinks, signal);
          log('OK', `[${id}] Step 1b — ${jira.childStoriesDetail.length} child stories ready in ${Math.round((Date.now()-t1b)/1000)}s`);
        }

        const filteredComments = jira.comments.filter(c => DECISION_KEYWORDS.some(k => c.body.toLowerCase().includes(k)));
        log('OK',   `[${id}] Step 1 — Jira fetched: "${jira.summary}"`);

        let wikiContext = '';
        if (hasWiki) {
          send('progress', { step: 1, msg: `Fetching Confluence page(s) and child pages (up to 5 levels)...` });
          log('INFO', `[${id}] Step 1c — Wiki URLs: ${wikiUrls.join(', ')}`);
          const wikiPages = await fetchConfluencePages(wikiUrls, signal);
          wikiContext = wikiPages.map(p => `${'#'.repeat(Math.min(p.depth + 3, 6))} ${p.title}\n${p.content}`).join('\n\n---\n\n');
          log('OK', `[${id}] Step 1c — Wiki fetched: ${wikiPages.length} page(s) (incl. children) from ${wikiUrls.length} URL(s)`);
          wikiPages.forEach(p => log('INFO', `[${id}]   ${'  '.repeat(p.depth)}${p.depth === 0 ? '┌' : '└'} [depth ${p.depth}] ${p.title} (${p.content.length} chars)`));
        }
        const step1Done = [
          `Jira fetched — ${jira.childStoriesDetail.length} child stor${jira.childStoriesDetail.length === 1 ? 'y' : 'ies'} loaded`,
          hasWiki   ? `${wikiContext ? wikiContext.split('---').length : 0} wiki page(s) fetched` : null,
          hasCustom ? 'custom context included' : null,
        ].filter(Boolean).join(' · ');
        if (hasCustom) log('INFO', `[${id}] Step 1 — Custom context included (${extraInstructions.length} chars)`);
        send('progress', { step: 1, msg: step1Done });

        send('jira-details', {
          issueId:        id,
          summary:        jira.summary,
          status:         jira.status,
          issuetype:      jira.issuetype,
          priority:       jira.priority,
          reporter:       jira.reporter,
          assignee:       jira.assignee,
          labels:         jira.labels,
          created:        jira.created,
          updated:        jira.updated,
          description:    jira.description,
          childCount:     jira.childStoriesDetail.length,
          childStoryIds:  jira.childStoriesDetail.map(c => c.key),
          existingTcCount:jira.linkedIssues.filter(l => l.linkType === 'Tests' && l.direction === 'inward').length,
          commentCount:   filteredComments.length,
        });

        log('INFO', `[${id}] Step 2 — Generating test cases via Claude...`);
        send('progress', { step: 2, msg: tcMode === 'both' ? 'Generating Standard + Concise TCs in parallel...' : 'Generating test cases via Claude...' });
        const t2 = Date.now();

        let tcs, buffer;
        if (tcMode === 'both') {
          const [standardTcs, conciseTcs] = await Promise.all([
            generateTestCases(id, jira, signal, extraInstructions, 'standard', wikiContext),
            generateTestCases(id, jira, signal, extraInstructions, 'concise', wikiContext),
          ]);
          const stdBreakdown = ['Functional','Regression','Edge','Negative']
            .map(type => { const n = standardTcs.filter(t => t.type === type).length; return n ? `${type[0]}:${n}` : null; })
            .filter(Boolean).join('/');
          const conBreakdown = ['Functional','Regression','Edge','Negative']
            .map(type => { const n = conciseTcs.filter(t => t.type === type).length; return n ? `${type[0]}:${n}` : null; })
            .filter(Boolean).join('/');
          log('OK', `[${id}] Step 2 — Both: Standard ${standardTcs.length} TCs (${stdBreakdown}), Concise ${conciseTcs.length} TCs (${conBreakdown}) in ${Math.round((Date.now()-t2)/1000)}s`);
          send('progress', { step: 2, msg: `Both generated — Standard: ${standardTcs.length} TCs, Concise: ${conciseTcs.length} TCs` });

          log('INFO', `[${id}] Step 3 — Self-evaluating TCs via Claude...`);
          const tcIdsStd = standardTcs.map(t => t.id).join(', ');
          let refinedStd, refinedCon;
          if (enableReview) {
            send('progress', { step: 3, msg: `Claude is reviewing & refining ${standardTcs.length} Standard + ${conciseTcs.length} Concise TCs...` });
            log('INFO', `[${id}] Step 3 — Review+Refine: ${tcIdsStd}`);
            const t3b = Date.now();
            [refinedStd, refinedCon] = await Promise.all([
              reviewAndRefineTestCases(id, jira, standardTcs, signal, wikiContext, extraInstructions),
              reviewAndRefineTestCases(id, jira, conciseTcs, signal, wikiContext, extraInstructions),
            ]);
            log('OK', `[${id}] Step 3 — Review+Refine complete in ${Math.round((Date.now()-t3b)/1000)}s`);
          } else {
            send('progress', { step: 3, msg: 'Skipped' });
            log('INFO', `[${id}] Step 3 — Skipped (enableReview=false)`);
            refinedStd = standardTcs;
            refinedCon = conciseTcs;
          }

          tcs    = [...refinedStd, ...refinedCon];
          buffer = await buildBothExcelBuffer(id, refinedStd, refinedCon);
          const elapsedMs = Date.now() - startMs;
          tcStore[id] = { tcs, standardTcs: refinedStd, conciseTcs: refinedCon, buffer, generatedAt: generatedAt.toISOString(), elapsedMs, tcMode, summary: jira.summary || '' };
          log('OK', `[${id}] Step 4 — Excel ready (${(buffer.length / 1024).toFixed(1)} KB)`);
          send('progress', { step: 4, msg: 'Excel ready — 2 sheets: Standard + Concise' });
          log('OK', `[${id}] Done — ${tcs.length} TCs total in ${Math.round(elapsedMs / 1000)}s`);
          const typeCounts = {};
          ['Functional','Regression','Edge','Negative'].forEach(type => {
            const n = standardTcs.filter(t => t.type === type).length;
            if (n) typeCounts[type] = n;
          });
          const typeCountsConcise = {};
          ['Functional','Regression','Edge','Negative'].forEach(type => {
            const n = conciseTcs.filter(t => t.type === type).length;
            if (n) typeCountsConcise[type] = n;
          });
          send('done', {
            issueId:            id,
            count:              standardTcs.length,
            countConcise:       conciseTcs.length,
            summary:            jira.summary,
            elapsedMs,
            typeCounts,
            typeCountsConcise,
            tcMode,
            preview:            standardTcs.map(t => ({ id: t.id, type: t.type, desc: t.desc, tc: t.tc }))
          });
        } else {
          const promptSize = buildPrompt(id, jira, extraInstructions, tcMode, wikiContext).length;
          log('INFO', `[${id}] Step 2 — Prompt size: ${promptSize} chars (~${Math.round(promptSize/4)} tokens)`);
          tcs = await generateTestCases(id, jira, signal, extraInstructions, tcMode, wikiContext);
          const tcBreakdown = ['Functional','Regression','Edge','Negative']
            .map(type => { const n = tcs.filter(t => t.type === type).length; return n ? `${type}: ${n}` : null; })
            .filter(Boolean).join(' / ');
          log('OK',   `[${id}] Step 2 — ${tcs.length} TCs (${tcBreakdown}) in ${Math.round((Date.now()-t2)/1000)}s`);
          send('progress', { step: 2, msg: `${tcs.length} TCs generated — ${tcBreakdown}` });

          log('INFO', `[${id}] Step 3 — Self-evaluating TCs via Claude...`);
          const tcIds = tcs.map(t => t.id).join(', ');
          if (enableReview) {
            send('progress', { step: 3, msg: `Claude is reviewing & refining ${tcs.length} TCs...` });
            log('INFO', `[${id}] Step 3 — Review+Refine: ${tcIds}`);
            const t3s = Date.now();
            tcs = await reviewAndRefineTestCases(id, jira, tcs, signal, wikiContext, extraInstructions);
            log('OK', `[${id}] Step 3 — Review+Refine complete in ${Math.round((Date.now()-t3s)/1000)}s`);
          } else {
            send('progress', { step: 3, msg: 'Skipped' });
            log('INFO', `[${id}] Step 3 — Skipped (enableReview=false)`);
          }

          log('INFO', `[${id}] Step 4 — Building Excel workbook...`);
          send('progress', { step: 4, msg: 'Building Excel workbook...' });
          buffer = await buildExcelBuffer(id, tcs);
          const elapsedMs = Date.now() - startMs;
          tcStore[id] = { tcs, buffer, generatedAt: generatedAt.toISOString(), elapsedMs, tcMode, summary: jira.summary || '' };
          log('OK',   `[${id}] Step 4 — Excel ready (${(buffer.length / 1024).toFixed(1)} KB)`);
          send('progress', { step: 4, msg: 'Excel ready' });

          log('OK',   `[${id}] Done — ${tcs.length} TCs in ${Math.round(elapsedMs / 1000)}s`);
          const typeCounts = {};
          ['Functional','Regression','Edge','Negative'].forEach(type => {
            const n = tcs.filter(t => t.type === type).length;
            if (n) typeCounts[type] = n;
          });
          send('done', {
            issueId:    id,
            count:      tcs.length,
            summary:    jira.summary,
            elapsedMs,
            typeCounts,
            tcMode,
            preview:    tcs.map(t => ({ id: t.id, type: t.type, desc: t.desc, tc: t.tc }))
          });
        }
      }

    } catch (err) {
      if (err.name === 'AbortError') {
        log('WARN', `[${jobKey}] Execution aborted by user`);
      } else {
        log('ERR', `[${jobKey}] ${err.message}`);
        send('error', { msg: err.message, authFailed: err.authFailed || false });
      }
    } finally {
      activeJobs.delete(jobKey);
    }

    res.end();
    return;
  }

  // ── POST /abort  (cancel an in-flight generation) ────────────────────────
  if (req.method === 'POST' && req.url === '/abort') {
    const body    = await readBody(req);
    const issueId = (body.issueId || '').trim().toUpperCase();
    const job     = issueId ? activeJobs.get(issueId) : null;
    if (job) {
      job.abort();
      log('WARN', `[${issueId}] Abort requested via /abort endpoint`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } else {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'No active job for that issueId' }));
    }
    return;
  }

  // ── POST /download  (streams Excel binary to browser) ────────────────────
  if (req.method === 'POST' && req.url === '/download') {
    const body    = await readBody(req);
    const issueId = (body.issueId || '').trim().toUpperCase();

    if (!issueId) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'issueId required' }));
      return;
    }

    const entry = tcStore[issueId];
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'No generated data found. Please generate first.' }));
      return;
    }

    const dlSuffix   = entry.tcMode === 'concise' ? '_Concise' : entry.tcMode === 'both' ? '_Dual' : '';
    const filename = `${issueId}_TestCases${dlSuffix}.xlsx`;
    res.writeHead(200, {
      'Content-Type':        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length':      entry.buffer.length
    });
    res.end(entry.buffer);
    return;
  }

  // ── POST /save-dialog  (native Save As picker → write file → return abs path) ─
  if (req.method === 'POST' && req.url === '/save-dialog') {
    const body    = await readBody(req);
    const issueId = (body.issueId || '').trim().toUpperCase();
    if (!issueId) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'issueId required' }));
      return;
    }
    const entry = tcStore[issueId];
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'No generated data found. Please generate first.' }));
      return;
    }

    const modeSuffix = entry.tcMode === 'concise' ? '_Concise' : entry.tcMode === 'both' ? '_Dual' : '';
    const suggested = `${issueId}_TestCases${modeSuffix}.xlsx`;
    let chosenPath;

    try {
      if (process.platform === 'win32') {
        // PowerShell SaveFileDialog — use async execFile so the event loop stays free
        const ps = `
Add-Type -AssemblyName System.Windows.Forms
$d = New-Object System.Windows.Forms.SaveFileDialog
$d.Title = 'Save Test Cases'
$d.FileName = '${suggested}'
$d.Filter = 'Excel Workbook (*.xlsx)|*.xlsx'
$d.InitialDirectory = [Environment]::GetFolderPath('Desktop')
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$owner.WindowState = 'Minimized'
$owner.Show()
$owner.Hide()
if ($d.ShowDialog($owner) -eq 'OK') { $d.FileName } else { '' }
$owner.Dispose()
`.trim();
        const { execFile } = require('child_process');
        const out = await new Promise((resolve, reject) => {
          execFile('powershell', ['-NoProfile', '-sta', '-Command', ps], {
            encoding: 'utf8', timeout: 120000, windowsHide: true
          }, (err, stdout) => {
            if (err) return reject(err);
            resolve(stdout.trim());
          });
        });
        if (!out) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ cancelled: true }));
          return;
        }
        chosenPath = out;
      } else {
        // macOS / Linux fallback: save next to the script
        chosenPath = path.join(__dirname, '..', suggested);
      }

      fs.writeFileSync(chosenPath, entry.buffer);
      const absPath = path.resolve(chosenPath);

      const h = loadHistory();
      h[issueId] = {
        issueId,
        summary:     entry.summary      || '',
        count:       entry.tcs.length,
        savedPath:   absPath,
        generatedAt: entry.generatedAt || new Date().toISOString(),
        elapsedMs:   entry.elapsedMs   || 0,
        tcMode:      entry.tcMode      || 'standard',
        savedAt:     new Date().toISOString()
      };
      saveHistory(h);
      log('OK', `[${issueId}] File saved → ${absPath}`);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, savedPath: absPath, count: entry.tcs.length }));
    } catch (err) {
      log('ERR', `[${issueId}] Save dialog failed: ${err.message}`);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // ── POST /save  (legacy: just record a path in history, no file write) ────────
  if (req.method === 'POST' && req.url === '/save') {
    const body     = await readBody(req);
    const issueId  = (body.issueId || '').trim().toUpperCase();
    const savePath = (body.savePath || '').trim();

    if (!issueId) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'issueId required' }));
      return;
    }

    try {
      const entry = tcStore[issueId];
      const count = entry ? entry.tcs.length : 0;
      const h = loadHistory();
      h[issueId] = {
        issueId,
        summary:   entry?.summary    || '',
        count,
        savedPath: savePath,
        savedAt:   new Date().toISOString()
      };
      saveHistory(h);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, savedPath: savePath, count }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // ── POST /open  (open file with OS default app) ──────────────────────────
  if (req.method === 'POST' && req.url === '/open') {
    const body     = await readBody(req);
    const filePath = (body.filePath || '').trim();
    if (!filePath) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'filePath required' }));
      return;
    }
    if (!fs.existsSync(filePath)) {
      log('WARN', `Open failed — file not found: ${filePath}`);
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'File not found: ' + filePath }));
      return;
    }
    const cmd = process.platform === 'win32'  ? `start "" "${filePath}"` :
                process.platform === 'darwin' ? `open "${filePath}"` :
                                                `xdg-open "${filePath}"`;
    require('child_process').exec(cmd, { windowsHide: true }, err => {
      if (err) {
        log('ERR', `Open failed: ${err.message}`);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      } else {
        log('OK', `Opened file: ${filePath}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      }
    });
    return;
  }

  // ── GET /config  (safe config subset for the browser) ───────────────────
  if (req.method === 'GET' && req.url === '/config') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      port:         CONFIG.server.port,
      model:        CONFIG.claude.model,
      mcpTool:      MCP_TOOL,
      maxIssues:    CONFIG.jira.maxIssuesPerRun,
      maxChildFetch: CONFIG.jira.maxChildFetch,
      jiraBaseUrl:  CONFIG.jira.baseUrl || '',
    }));
    return;
  }

  // ── GET /health  (liveness probe) ────────────────────────────────────────
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, uptime: Math.floor((Date.now() - SERVER_START) / 1000) }));
    return;
  }

  // ── GET /shutdown  (clean exit for restart via /start-nexqahive) ─────────
  if (req.method === 'GET' && req.url === '/shutdown') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    log('INFO', 'Shutdown requested via /shutdown endpoint.');
    setTimeout(() => process.exit(0), 200);
    return;
  }

  // ── GET /check-claude  (is claude CLI installed & working?) ─────────────
  if (req.method === 'GET' && req.url === '/check-claude') {
    const claudeEnv = { ...process.env };
    if (CONFIG.claude.apiKey && CONFIG.claude.apiKey.trim()) {
      claudeEnv.ANTHROPIC_API_KEY = CONFIG.claude.apiKey.trim();
    }
    const authMethod = (CONFIG.claude.apiKey && CONFIG.claude.apiKey.trim()) ? 'apikey' : 'oauth';
    const proc = spawn('claude', ['--version'], { stdio: ['ignore', 'pipe', 'pipe'], env: claudeEnv, windowsHide: true });
    let out = '', err = '';
    proc.stdout.on('data', d => { out += d; });
    proc.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => { proc.kill(); }, 8000);
    proc.on('close', code => {
      clearTimeout(timer);
      if (code === 0) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, version: out.trim() || 'unknown', authMethod }));
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.trim() || `exit code ${code}`, authMethod }));
      }
    });
    proc.on('error', e => {
      clearTimeout(timer);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      // ENOENT = not installed; other errors = installed but broken
      const notInstalled = e.code === 'ENOENT';
      res.end(JSON.stringify({
        ok: false,
        notInstalled,
        error: notInstalled ? 'Claude CLI not installed — run: npm install -g @anthropic-ai/claude-code' : e.message,
        authMethod
      }));
    });
    return;
  }

  // ── GET /check-jira  (validate token directly — no claude subprocess) ─────
  if (req.method === 'GET' && req.url === '/check-jira') {
    checkJiraToken().then(result => {
      log('INFO', `/check-jira → ok:${result.ok} authMethod:${result.authMethod || 'unknown'} authFailed:${result.authFailed || false} reason:${result.reason || ''}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (result.ok) {
        res.end(JSON.stringify({ ok: true, authMethod: result.authMethod }));
      } else if (result.authFailed) {
        const isPat = result.authMethod === 'pat';
        res.end(JSON.stringify({
          ok: false,
          authFailed: true,
          authMethod: result.authMethod,
          error: isPat
            ? 'Jira PAT is invalid or expired — update jira.personalAccessToken in config.json'
            : 'Jira OAuth token expired — click Re-authenticate Jira'
        }));
      } else {
        res.end(JSON.stringify({ ok: false, authMethod: result.authMethod, error: result.reason || 'Jira MCP unreachable — check VPN' }));
      }
    });
    return;
  }

  // ── GET /check-confluence  (validate Confluence PAT) ─────────────────────
  if (req.method === 'GET' && req.url === '/check-confluence') {
    checkConfluence().then(result => {
      log('INFO', `/check-confluence → ok:${result.ok} authFailed:${result.authFailed || false} reason:${result.reason || ''}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    }).catch(e => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, authFailed: false, reason: e.message }));
    });
    return;
  }

  // ── POST /reauth-jira  (launch claude mcp in a visible terminal for OAuth) ──
  if (req.method === 'POST' && req.url === '/reauth-jira') {
    // claude mcp handles the full OAuth flow — opens browser with correct auth URL.
    // We open a new visible cmd window so the user can see it and interact if needed.
    const { exec } = require('child_process');
    const cmd = process.platform === 'win32'
      ? `start "Jira Re-authentication" cmd /k "claude mcp && echo. && echo Done — you can close this window. && pause"`
      : process.platform === 'darwin'
        ? `osascript -e 'tell app "Terminal" to do script "claude mcp"'`
        : `x-terminal-emulator -e 'claude mcp'`;
    exec(cmd, e => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (e) {
        log('ERR', `reauth-jira: could not open terminal: ${e.message}`);
        res.end(JSON.stringify({ ok: false, error: e.message }));
      } else {
        log('INFO', 'Opened terminal with claude mcp for Jira re-authentication');
        res.end(JSON.stringify({ ok: true }));
      }
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

server.listen(PORT, () => {
  console.log('\n  ╔══════════════════════════════════════════╗');
  console.log('  ║      NexQA HIVE — TC Generator           ║');
  console.log('  ╚══════════════════════════════════════════╝\n');
  log('OK',   `Server running → http://localhost:${PORT}`);
  log('INFO', `Model:      ${CONFIG.claude.model}`);
  log('INFO', `MCP tool:   ${MCP_TOOL}`);
  log('INFO', `Timeout:    ${CONFIG.claude.timeoutSeconds}s  |  Max child fetch: ${CONFIG.jira.maxChildFetch}  |  Max issues/run: ${CONFIG.jira.maxIssuesPerRun}`);
  log('INFO', `Claude auth: ${CONFIG.claude.apiKey && CONFIG.claude.apiKey.trim() ? 'API Key (config.json)' : 'OAuth (~/.claude credentials)'}`);
  log('INFO', `Jira auth:   ${CONFIG.jira.personalAccessToken && CONFIG.jira.personalAccessToken.trim() ? 'PAT (config.json)' : 'OAuth (~/.claude credentials)'}`);
  log('INFO', `Wiki MCP:    ${WIKI_MCP_SERVER}`);
  log('INFO', `Prompts loaded from prompts.md`);
  log('INFO', `History file: ${HISTORY_FILE}\n`);

  // ── Startup Jira connectivity check ─────────────────────────────────────────
  checkJiraToken().then(result => {
    if (result.ok) {
      log('OK', `Jira MCP reachable — authentication OK (${result.authMethod || 'oauth'})\n`);
    } else if (result.authFailed) {
      const isPat = result.authMethod === 'pat';
      log('WARN', '┌─────────────────────────────────────────────────────────────┐');
      log('WARN', '│  JIRA AUTH FAILED                                           │');
      if (isPat) {
        log('WARN', '│  PAT in config.json is invalid or expired.                  │');
        log('WARN', '│  Fix: update jira.personalAccessToken in config.json        │');
        log('WARN', '│       then restart this server.                             │');
      } else {
        log('WARN', '│  OAuth token missing or expired.                            │');
        log('WARN', '│  Fix A (OAuth):  run claude mcp → re-authenticate           │');
        log('WARN', '│  Fix B (PAT):    set jira.personalAccessToken in config.json│');
        log('WARN', '│  See docs/DEBUG_GUIDE.md for full instructions.             │');
      }
      log('WARN', '│  The Jira pill in the UI will show RED until fixed.         │');
      log('WARN', '└─────────────────────────────────────────────────────────────┘\n');
    } else {
      log('WARN', `Jira MCP unreachable at startup: ${result.reason}`);
      log('WARN', 'Check VPN / SAP network connection. See docs/DEBUG_GUIDE.md\n');
    }
  });
});
