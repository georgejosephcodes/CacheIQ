import {
  AXIS_TICKS, IDLE_STAGES, LAYERS, cascade, formatMs, logPosition, parsePairs, readTrace,
} from './trace.js';
import { PLACES, STORIES } from './story.js';
import { DECISIONS, LIMITS, PROOFS } from './decisions.js';

const $ = (id) => document.getElementById(id);
const count = (n) => Number(n).toLocaleString('en-US');

/** Build an element. Text always goes in as text nodes, so API content cannot inject HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'style') for (const [name, v] of Object.entries(value)) el.style.setProperty(name, v);
    else if (value !== null && value !== undefined && value !== false) el.setAttribute(key, value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined));
  return el;
}

function load(store, key, fallback) {
  try {
    return JSON.parse(store.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function save(store, key, value) {
  try {
    store.setItem(key, JSON.stringify(value));
  } catch {
    // Storage is full or blocked. The page still works, it only forgets on reload.
  }
}

// ── Talking to the API ──────────────────────────────────────────────────

async function api(path, { method = 'GET', body, timeoutMs = 60_000 } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const slow = err.name === 'TimeoutError';
    return {
      ok: false,
      status: 0,
      data: {},
      header: () => null,
      message: slow
        ? `No reply after ${timeoutMs / 1000} seconds. Try again.`
        : 'The API is not answering. Check that the server is running, then try again.',
    };
  }

  const limit = res.headers.get('X-RateLimit-Limit');
  if (limit) $('status-limit').textContent = `${res.headers.get('X-RateLimit-Remaining')} of ${limit}`;

  const data = await res.json().catch(() => ({}));
  return {
    ok: res.ok,
    status: res.status,
    data,
    header: (name) => res.headers.get(name),
    message: res.ok ? '' : explain(res.status, data),
  };
}

function explain(status, data) {
  if (status === 502 || status === 504) return 'The API is not answering. Check that the backend is running, then try again.';
  if (status === 429) return `Too many requests this minute. Try again in ${data.retryAfterSeconds ?? 60} seconds.`;
  if (status === 413) return 'This is larger than the 10 MB the API accepts. Send a smaller file.';
  if (status === 422) {
    const fields = Object.values(data.details?.fieldErrors ?? {}).flat();
    return fields.length ? `The API refused this: ${fields.join('; ')}.` : 'The API refused this request.';
  }
  if (status === 503) return `Gemini did not answer. Wait a moment, then ask again. Reason given: ${data.detail ?? 'none'}`;
  return data.detail ? `${data.error} ${data.detail}` : data.error ?? `The API answered with status ${status}.`;
}

function setError(id, input, message) {
  $(id).textContent = message;
  $(id).hidden = !message;
  input.setAttribute('aria-invalid', String(Boolean(message)));
}

function setResult(id, message, bad = false) {
  $(id).textContent = message;
  $(id).classList.toggle('bad', bad);
}

/** Disable a button and swap its label while work runs. */
async function busy(button, label, work) {
  const idle = button.textContent;
  button.disabled = true;
  button.textContent = label;
  try {
    return await work();
  } finally {
    button.disabled = false;
    button.textContent = idle;
  }
}

/** A button that asks once more, in place, before it acts. */
function confirmButton(host, { label, small, question, confirm, onconfirm }) {
  const size = small ? ' small' : '';
  const reset = (focus) => {
    const first = h('button', { type: 'button', class: `btn${size}`, onclick: ask }, label);
    host.replaceChildren(first);
    if (focus) first.focus();
  };
  const ask = () => {
    const cancel = h('button', { type: 'button', class: `btn${size}`, onclick: () => reset(true) }, 'Cancel');
    const go = h('button', {
      type: 'button',
      class: `btn danger${size}`,
      onclick: async () => {
        cancel.disabled = true;
        await busy(go, 'Working…', onconfirm);
        if (host.isConnected) reset(true);
      },
    }, confirm);
    host.replaceChildren(h('div', {
      class: 'confirm',
      onkeydown: (e) => { if (e.key === 'Escape') reset(true); },
    }, question ? h('span', {}, question) : null, go, cancel));
    cancel.focus();
  };
  reset(false);
}

// ── Namespace, shared by Ask, Admin and Cache ───────────────────────

const namespaceInput = $('namespace');
namespaceInput.value = load(localStorage, 'cacheiq:namespace', 'default');

const namespace = () => namespaceInput.value.trim();

function namespaceOk() {
  const ok = /^[a-zA-Z0-9_-]{1,64}$/.test(namespace());
  $('namespace-error').hidden = ok;
  namespaceInput.setAttribute('aria-invalid', String(!ok));
  if (!ok) namespaceInput.focus();
  return ok;
}

namespaceInput.addEventListener('change', () => {
  if (namespaceOk()) save(localStorage, 'cacheiq:namespace', namespace());
  renderClear();
});

// ── Ask ─────────────────────────────────────────────────────────────────

const STAGE_NAMES = ['Exact match', 'Similar question', 'Documents', 'Gemini'];
const HISTORY_LIMIT = 30;

let history = load(sessionStorage, 'cacheiq:history', []);
let shown = history[0] ?? null;

function renderPath(stages, { layer = null, mode = '' } = {}) {
  $('path').className = `path ${mode}`;
  $('path').replaceChildren(...stages.map(({ state, note }, i) =>
    h('li', { 'data-state': state, 'data-layer': state === 'answered' ? layer : null, style: { '--i': i } },
      h('div', { class: 'gauge' }), h('strong', {}, STAGE_NAMES[i]), h('span', {}, note))));
}

const scale = (ms, layer) => h('div', { class: 'scale', 'data-layer': layer, 'aria-hidden': 'true' },
  AXIS_TICKS.map(([at]) => h('i', { style: { left: `${logPosition(at)}%` } })),
  h('b', { style: { left: `${logPosition(ms)}%` } }));

const ticks = () => h('div', { class: 'ticks', 'aria-hidden': 'true' },
  AXIS_TICKS.map(([at, label]) => h('span', { style: { left: `${logPosition(at)}%` } }, label)));

const VERDICTS = {
  exact: () => 'from an exact match. Gemini was not called.',
  similar: () => 'from a similar question. Gemini was not called.',
  gemini: (e) => `from Gemini, using ${count(e.tokens)} tokens. The answer is now saved.`,
};

function renderAnswer() {
  if (!shown) {
    $('answer').replaceChildren(h('div', { class: 'empty' },
      h('p', {}, 'Add a document if you like, then ask a question and ask it again. The second answer should come from the cache. Then reword it and see if the meaning still matches.'),
      h('button', {
        type: 'button', class: 'btn',
        onclick: () => { $('question').value = 'What is semantic caching?'; $('question').focus(); },
      }, 'Try an example')));
    return;
  }
  $('answer').replaceChildren(
    h('p', { class: 'verdict' }, h('b', {}, formatMs(shown.ms)), h('span', {}, VERDICTS[shown.layer](shown))),
    h('p', { class: 'asked' }, shown.question),
    h('div', { class: 'prose-answer' }, markdown(shown.answer)));
}

function renderHistory() {
  if (history.length === 0) {
    $('history').replaceChildren(h('p', { class: 'empty' }, 'Every question you ask lands here, so you can compare a cached answer with a new one.'));
    return;
  }
  $('history').replaceChildren(h('div', { class: 'history' },
    h('div', { class: 'axis-row' }, h('span'), ticks(), h('span')),
    h('ol', {}, history.map((entry) => h('li', {},
      h('button', {
        type: 'button',
        'aria-pressed': String(entry === shown),
        onclick: () => {
          shown = entry;
          renderPath(entry.stages, { layer: entry.layer });
          renderAnswer();
          for (const [i, b] of $('history').querySelectorAll('li button').entries()) {
            b.setAttribute('aria-pressed', String(history[i] === entry));
          }
        },
      },
      h('span', { class: 'q', title: entry.question }, entry.question),
      scale(entry.ms, entry.layer),
      h('span', { class: 't' }, formatMs(entry.ms), h('small', {}, LAYERS[entry.layer]))))))));
}

$('ask-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('ask-button').disabled) return;
  const question = $('question').value.trim();
  setError('question-error', $('question'), question ? '' : 'Type a question first.');
  if (!question) return $('question').focus();
  if (!namespaceOk()) return;

  await busy($('ask-button'), 'Asking…', async () => {
    renderPath(IDLE_STAGES.map((s) => ({ ...s, note: 'Checking' })), { mode: 'checking' });
    const res = await api('/api/chat', {
      method: 'POST',
      body: { namespace: namespace(), messages: [{ role: 'user', content: question }] },
    });
    const trace = readTrace(res.status, res.header);

    if (!res.ok) {
      shown = null;
      renderPath(trace.stages);
      renderHistory();
      $('answer').replaceChildren(h('p', { class: 'empty' }, 'No answer this time. Your question is still in the box, so you can ask it again.'));
      setError('question-error', $('question'), res.message);
      return;
    }

    shown = {
      ...trace,
      question,
      answer: res.data.choices?.[0]?.message?.content ?? '',
      tokens: res.data.usage?.total_tokens ?? 0,
    };
    history = [shown, ...history].slice(0, HISTORY_LIMIT);
    save(sessionStorage, 'cacheiq:history', history);
    renderPath(trace.stages, { layer: trace.layer, mode: 'fresh' });
    renderAnswer();
    renderHistory();
  });
});

$('question').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  $('ask-form').requestSubmit();
});
$('question').addEventListener('input', () => setError('question-error', $('question'), ''));

// shortcut: covers the Markdown Gemini usually returns (paragraphs, lists, headings, bold, code);
// use a real parser if tables or nested lists start to matter
function markdown(text) {
  const inline = (s) => s.split(/(\*\*[^*]+\*\*|`[^`]+`)/).filter(Boolean).map((part) => {
    if (/^\*\*.+\*\*$/.test(part)) return h('strong', {}, part.slice(2, -2));
    if (/^`.+`$/.test(part)) return h('code', {}, part.slice(1, -1));
    return part;
  });
  const blocks = [];
  let list = null;
  let paragraph = null;
  let code = null;

  for (const line of text.split('\n')) {
    if (line.trim().startsWith('```')) {
      if (code) code = null;
      else blocks.push(h('pre', {}, (code = h('code'))));
      list = paragraph = null;
      continue;
    }
    if (code) { code.append(`${line}\n`); continue; }

    const item = line.match(/^\s*(?:([*+-])|\d+[.)])\s+(.*)/);
    const heading = line.match(/^#{1,6}\s+(.*)/);
    if (item) {
      const tag = item[1] ? 'ul' : 'ol';
      if (list?.localName !== tag) blocks.push((list = h(tag)));
      list.append(h('li', {}, inline(item[2])));
      paragraph = null;
    } else if (heading) {
      blocks.push(h('h3', {}, inline(heading[1])));
      list = paragraph = null;
    } else if (!line.trim()) {
      paragraph = null; // a list may continue after a blank line
    } else if (paragraph) {
      paragraph.append(' ', ...inline(line));
    } else {
      blocks.push((paragraph = h('p', {}, inline(line))));
      list = null;
    }
  }
  return blocks;
}

// ── Performance ─────────────────────────────────────────────────────────

const LAYER_NOTES = { exact: 'Redis', similar: 'pgvector', gemini: 'New answer' };

const figure = (label, value, note) => h('div', {}, h('dt', {}, label), h('dd', {}, value), h('dd', {}, note));

function waitRow(label, ms, layer) {
  return h('div', { class: 'row' }, h('span', {}, label),
    ms === null ? h('span') : scale(ms, layer),
    h('span', {}, ms === null ? 'None yet' : formatMs(ms)));
}

function renderMetrics(m) {
  renderLiveCounts(m);
  if (m.totalRequests === 0) {
    $('metrics').replaceChildren(h('div', { class: 'empty' },
      h('p', {}, 'No questions have been counted yet. Ask one and this page fills in.'),
      h('a', { class: 'btn', href: '#/ask' }, 'Ask a question')));
    return;
  }

  const hitMs = m.cacheHits.total > 0 ? parseFloat(m.avgLatency.cacheHit) : null;
  const missMs = m.cacheMisses > 0 ? parseFloat(m.avgLatency.ragMiss) : null;

  $('metrics').replaceChildren(
    h('p', { class: 'headline' }, h('b', {}, m.hitRate),
      h('span', {}, `of ${count(m.totalRequests)} ${m.totalRequests === 1 ? 'question' : 'questions'} answered without Gemini`)),

    h('ol', { class: 'cascade', 'aria-label': 'Questions answered by each layer, in order' }, cascade(m).map((row) =>
      h('li', { 'data-layer': row.layer },
        h('div', {}, h('strong', {}, LAYERS[row.layer]), h('small', {}, LAYER_NOTES[row.layer])),
        h('div', { class: 'track', 'aria-hidden': 'true', style: { '--start': `${Math.min(row.start, 99.8)}%` } },
          row.answered > 0 ? h('div', { class: 'bar', style: { left: `min(${row.start}%, 100% - 3px)`, width: `${row.width}%` } }) : null),
        h('div', { class: 'n' }, h('strong', {}, `${count(row.answered)} answered`), h('small', {}, `of ${count(row.arrived)} that got here`))))),

    h('dl', { class: 'figures' },
      figure('Tokens saved', count(m.tokensSaved), 'Exact matches use the average per new answer'),
      figure('Cost saved', m.estimatedCostSaved, 'Estimate at $0.30 per million tokens'),
      figure('Document searches', count(m.ragRetrievals), 'One for each question sent to Gemini'),
      figure('Passages per search', String(m.avgChunksRetrieved), 'Average added to the prompt')),

    h('div', { class: 'pair' },
      h('div', {},
        h('h2', {}, 'Average wait'),
        h('p', { class: 'help' }, 'Each step on the scale is ten times slower.'),
        h('div', { class: 'waits' },
          waitRow('From cache', hitMs, 'exact'),
          waitRow('From Gemini', missMs, 'gemini'),
          h('div', { class: 'row' }, h('span'), ticks(), h('span')))),
      h('div', {},
        h('h2', {}, 'Most matched by meaning'),
        h('p', { class: 'help' }, 'Saved questions that answered a reworded one. Exact matches are not counted here.'),
        m.topQueriesByHit.length === 0
          ? h('p', { class: 'empty' }, 'No reworded question has matched yet.')
          : h('div', { class: 'table-wrap' }, h('table', {},
            h('thead', {}, h('tr', {}, ['Question', 'Namespace', 'Matches'].map((t) => h('th', { scope: 'col' }, t)))),
            h('tbody', {}, m.topQueriesByHit.map((q) => h('tr', {},
              h('th', { scope: 'row' }, q.query), h('td', {}, q.namespace), h('td', {}, count(q.hits))))))))));
}

let metricsReadAt = null;
let metricsStale = false;

async function refreshMetrics() {
  const res = await api('/api/metrics', { timeoutMs: 8000 });
  const status = $('status-metrics');
  metricsStale = !res.ok;
  if (res.ok) {
    metricsReadAt = new Date().toLocaleTimeString('en-GB');
    status.textContent = `Read at ${metricsReadAt}`;
    status.dataset.state = 'ok';
    renderMetrics(res.data);
  } else {
    status.textContent = res.status === 429 ? 'Waiting, rate limited' : 'Not available';
    status.dataset.state = res.status === 429 ? 'wait' : 'bad';
    if (!metricsReadAt) {
      $('metrics').replaceChildren(h('p', { class: 'empty' }, `Metrics could not be read. ${res.message} This page tries again every 10 seconds.`));
    }
  }
  renderLead();
}

async function refreshHealth() {
  const res = await api('/health', { timeoutMs: 8000 });
  $('status-api').textContent = res.ok ? 'Answering' : 'No answer';
  $('status-api').dataset.state = res.ok ? 'ok' : 'bad';
  const text = res.ok ? '' : 'The API is not answering. This page keeps trying.';
  if ($('banner').textContent !== text) $('banner').textContent = text;
  $('banner').hidden = res.ok;
}

// The API allows 60 requests a minute per address by default, so metrics are
// polled only on the pages that show them. /health is not limited.
const POLL_MS = 10_000;
function poll() {
  if (document.hidden) return;
  refreshHealth();
  if (page === 'performance' || page === 'architecture') refreshMetrics();
}
setInterval(poll, POLL_MS);
document.addEventListener('visibilitychange', poll);

// ── Admin ───────────────────────────────────────────────────────────────

const MAX_FILE_BYTES = 7 * 1024 * 1024; // the API takes 10 MB of JSON, and base64 adds a third
let pdf = null;
let docType = 'text/plain';

function setPdf(file) {
  pdf = file;
  $('doc-content').hidden = Boolean(pdf);
  $('doc-attached').hidden = !pdf;
  $('doc-attached').firstElementChild.textContent = pdf ? `${pdf.name}, ${Math.max(1, Math.round(pdf.size / 1024))} KB` : '';
}

function fileProblem(file) {
  if (!/\.(txt|md|pdf)$/i.test(file.name)) return `${file.name} is not a text, Markdown or PDF file.`;
  if (file.size > MAX_FILE_BYTES) return `${file.name} is larger than 7 MB. Choose a smaller file.`;
  return '';
}

const typeOf = (file) => (/\.pdf$/i.test(file.name) ? 'application/pdf'
  : /\.md$/i.test(file.name) ? 'text/markdown' : 'text/plain');

const sendDocument = (body) => api('/api/documents', { method: 'POST', body });

function readBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

$('doc-open').addEventListener('click', () => $('doc-file').click());
$('doc-attached').lastElementChild.addEventListener('click', () => { setPdf(null); $('doc-open').focus(); });
$('doc-content').addEventListener('input', () => setError('doc-error', $('doc-content'), ''));

$('doc-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const problem = fileProblem(file);
  setError('doc-error', $('doc-content'), problem);
  if (problem) return;
  $('doc-source').value = file.name;
  docType = typeOf(file);
  if (docType === 'application/pdf') return setPdf(file);
  setPdf(null);
  $('doc-content').value = await file.text();
});

$('doc-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  setResult('doc-result', '');
  const text = $('doc-content').value.trim();
  const missing = !pdf && !text;
  setError('doc-error', $('doc-content'), missing ? 'Paste some text or open a file.' : '');
  if (missing) return $('doc-content').focus();
  if (!namespaceOk()) return;

  await busy($('doc-button'), 'Adding…', async () => {
    let content = text;
    try {
      if (pdf) content = await readBase64(pdf);
    } catch {
      return setError('doc-error', $('doc-content'), 'The file could not be read. Open it again.');
    }
    const res = await sendDocument({
      namespace: namespace(),
      source: $('doc-source').value.trim() || 'untitled',
      content,
      contentType: pdf ? 'application/pdf' : docType === 'application/pdf' ? 'text/plain' : docType,
    });
    if (!res.ok) return setError('doc-error', $('doc-content'), res.message);

    $('doc-source').value = '';
    $('doc-content').value = '';
    docType = 'text/plain';
    setPdf(null);
    setResult('doc-result', `${res.data.source} was added. It can be used once the list says Ready.`);
    refreshDocs();
  });
});

// Adding documents from the Ask page: upload, then follow each one until it can be used.

const UPLOAD_POLL_MS = 3000;
const UPLOAD_POLLS = 100; // five minutes

async function addFromAsk(file, ns) {
  const row = h('li');
  const show = (color, text) => {
    row.dataset.job = color;
    row.replaceChildren(h('i', { class: 'key', 'aria-hidden': 'true' }), h('span', {}, text));
  };
  $('ask-uploads').append(row);

  const problem = fileProblem(file);
  if (problem) return show('failed', problem);

  show('active', `${file.name}: adding`);
  const contentType = typeOf(file);
  let content;
  try {
    content = contentType === 'application/pdf' ? await readBase64(file) : await file.text();
  } catch {
    return show('failed', `${file.name} could not be read. Choose it again.`);
  }
  const res = await sendDocument({ namespace: ns, source: file.name, content, contentType });
  if (!res.ok) return show('failed', `${file.name}: ${res.message}`);

  show('active', `${file.name}: being read. Wait for this before you ask about it.`);
  followUpload(file.name, ns, res.data.documentId, show); // not awaited, so more files can be added
}

async function followUpload(name, ns, id, show) {
  for (let i = 0; i < UPLOAD_POLLS; i++) {
    await new Promise((resolve) => setTimeout(resolve, UPLOAD_POLL_MS));
    const list = await api('/api/documents', { timeoutMs: 8000 });
    if (!list.ok) continue; // a short outage: keep waiting
    const doc = list.data.documents.find((d) => d.id === id);
    if (doc?.status === 'ready') return show('completed', `${name}: ready in ${ns}. Ask about it.`);
    if (doc?.status === 'failed') return show('failed', `${name} could not be read. Reason: ${doc.error}`);
    if (!doc) return show('failed', `${name} is no longer in the list. It may have been deleted.`);
  }
  show('failed', `${name} is taking longer than usual. Check the Jobs page.`);
}

$('ask-add').addEventListener('click', () => { if (namespaceOk()) $('ask-file').click(); });
$('ask-file').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (files.length === 0) return;
  for (const row of $('ask-uploads').querySelectorAll('[data-job=failed]')) row.remove();
  const ns = namespace();
  await busy($('ask-add'), 'Adding…', () => Promise.all(files.map((file) => addFromAsk(file, ns))));
});

const DOC_LIST_LIMIT = 200; // same as DOCUMENT_LIST_LIMIT in the backend
const DOC_STATUS = { ready: ['completed', 'Ready'], reading: ['active', 'Being read'], failed: ['failed', 'Failed'] };
let docsShown = '';

async function refreshDocs() {
  const res = await api('/api/documents', { timeoutMs: 8000 });
  if (!res.ok) {
    if (!docsShown) {
      $('doc-count').textContent = '';
      $('doc-list').replaceChildren(h('p', { class: 'empty' }, `Documents could not be read. ${res.message}`));
    }
    return;
  }
  // Redraw only on a real change, and never under someone who is confirming a delete.
  const next = JSON.stringify(res.data.documents);
  if (next === docsShown || $('doc-list').querySelector('.confirm')) return;
  docsShown = next;
  renderDocs(res.data.documents);
}

function docRow(doc) {
  const [color, label] = DOC_STATUS[doc.status];
  const added = new Date(doc.addedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const action = h('div');
  confirmButton(action, {
    label: 'Delete',
    small: true,
    confirm: 'Yes, delete',
    onconfirm: async () => {
      const res = await api(`/api/documents/${encodeURIComponent(doc.id)}`, { method: 'DELETE' });
      if (res.ok) {
        setResult('doc-list-result', `${doc.source} was deleted.${res.data.deletedChunks > 0 ? ` Saved answers in ${doc.namespace} are being cleared.` : ''}`);
      } else {
        setResult('doc-list-result', res.status === 404 ? `${doc.source} was already deleted.` : res.message, res.status !== 404);
      }
      if (res.ok || res.status === 404) {
        action.replaceChildren(); // closes the question, so the list may redraw
        await refreshDocs();
        $('doc-source').focus();
      }
    },
  });
  return h('li', { 'data-job': color },
    h('i', { class: 'key', 'aria-hidden': 'true' }),
    h('div', {}, h('strong', {}, doc.source),
      h('small', {}, `${label}, ${count(doc.passages)} ${doc.passages === 1 ? 'passage' : 'passages'} in ${doc.namespace}, added ${added}`),
      doc.error ? h('small', { class: 'why' }, `Reason: ${doc.error}. `, h('a', { href: '#/jobs' }, 'Try again on the Jobs page')) : null),
    action);
}

function renderDocs(docs) {
  const n = docs.length;
  $('doc-count').textContent = n >= DOC_LIST_LIMIT
    ? `The newest ${DOC_LIST_LIMIT} documents, from every namespace.`
    : `${count(n)} ${n === 1 ? 'document' : 'documents'}, from every namespace.`;
  $('doc-list').replaceChildren(n === 0
    ? h('p', { class: 'empty' }, 'Nothing yet. Without documents, Gemini answers from its own training.')
    : h('ul', { class: 'doc-list' }, docs.map(docRow)));
}

// ── Cache ───────────────────────────────────────────────────────────────

const SEED_EXAMPLE = [
  { query: 'What is your refund policy?', response: 'You can return any item within 30 days.' },
  { query: 'Do you ship abroad?', response: 'Yes, to most countries. Delivery takes 5 to 10 days.' },
];

function checkSeed() {
  const { pairs, error } = parsePairs($('seed-text').value);
  setError('seed-error', $('seed-text'), error ?? '');
  $('seed-help').textContent = pairs
    ? `${count(pairs.length)} ${pairs.length === 1 ? 'pair' : 'pairs'} ready.`
    : 'Up to 5,000 pairs at a time.';
  return pairs;
}

$('seed-example').addEventListener('click', () => {
  $('seed-text').value = JSON.stringify(SEED_EXAMPLE, null, 2);
  checkSeed();
});
$('seed-open').addEventListener('click', () => $('seed-file').click());
$('seed-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  $('seed-text').value = await file.text();
  checkSeed();
});
$('seed-text').addEventListener('change', () => { if ($('seed-text').value.trim()) checkSeed(); });
$('seed-text').addEventListener('input', () => { if (!$('seed-error').hidden) checkSeed(); });

$('seed-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  setResult('seed-result', '');
  const pairs = checkSeed();
  if (!pairs) return $('seed-text').focus();
  if (!namespaceOk()) return;

  await busy($('seed-button'), 'Seeding…', async () => {
    const res = await api('/admin/batch-import', { method: 'POST', body: { namespace: namespace(), pairs } });
    if (!res.ok) return setResult('seed-result', res.message, true);
    const n = res.data.pairCount;
    setResult('seed-result', `${count(n)} ${n === 1 ? 'pair is' : 'pairs are'} in the queue for ${res.data.namespace}. They answer questions once the worker has saved them.`);
  });
});

function renderClear() {
  const target = namespace() || 'this namespace';
  $('clear-name').textContent = target;
  confirmButton($('clear-action'), {
    label: 'Clear saved answers',
    question: `Clear every answer in ${target}?`,
    confirm: 'Clear answers',
    onconfirm: async () => {
      if (!namespaceOk()) return;
      const res = await api('/admin/invalidate', { method: 'PUT', body: { namespace: target } });
      const n = res.data.deletedEntries;
      setResult('clear-result', res.ok
        ? `${res.data.namespace} is clear. ${count(n)} ${n === 1 ? 'answer was' : 'answers were'} removed from pgvector, along with the copies in Redis.`
        : res.message, !res.ok);
    },
  });
}

// ── Architecture ────────────────────────────────────────────────────────

const STAGES = [
  {
    name: 'Request checks', short: 'Limits and valid input',
    what: 'Counts requests from each address, then checks that the body has a question and a valid namespace.',
    why: 'Bad or excess requests stop here, before they cost anything.',
    fails: 'If Redis is down, the limit is skipped and the question goes on.',
    files: ['backend/src/middleware/rateLimiter.js', 'backend/src/middleware/requestValidator.js'],
  },
  {
    name: 'Exact match', short: 'Same words, in Redis', layer: 'exact', exit: 'Can answer here',
    what: 'Looks for the same question, ignoring capitals and extra spaces. The key also holds the model, namespace and document version.',
    why: 'It runs before embedding, so a repeated question skips all the slower work.',
    fails: 'If Redis is down, the cache is skipped for 5 seconds at a time and questions go on.',
    files: ['backend/src/services/redisCache.js', 'backend/src/utils/hashQuery.js'],
  },
  {
    name: 'One at a time', short: 'A short lock on each question',
    what: 'When several people ask the same new question at once, one request does the work and the rest wait for its answer.',
    why: 'A burst of the same question leads to one Gemini call, not one for each person.',
    fails: 'Waiting ends after 15 seconds. The lock expires after 30, so a crash cannot block a question for good.',
    files: ['backend/src/services/redisCache.js'],
  },
  {
    name: 'Embedding', short: 'Meaning as 384 numbers',
    what: 'Turns the question into a vector with all-MiniLM-L6-v2, running inside the API process.',
    why: 'Questions with a similar meaning get similar vectors. Running it locally has no API cost.',
    fails: 'If embedding fails, the similar question search is skipped.',
    files: ['backend/src/services/embeddings.js'],
  },
  {
    name: 'Similar question', short: 'Same meaning, in pgvector', layer: 'similar', exit: 'Can answer here',
    what: 'Finds the closest saved question in the namespace. It counts as a match at a similarity of 0.85 or more, unless you change the setting.',
    why: 'People ask the same thing in different words. A match is also copied to Redis, so the next repeat is an exact match.',
    fails: 'If PostgreSQL is down, the question goes on to Gemini.',
    files: ['backend/src/middleware/semanticCache.js', 'backend/src/services/vectorStore.js'],
  },
  {
    name: 'Documents', short: 'The closest passages',
    what: 'Picks up to three passages from your documents that are closest to the question. The limit can be changed.',
    why: 'Gemini is told to answer only from these passages, not from its training.',
    fails: 'If no passage fits or the search fails, Gemini answers without documents.',
    files: ['backend/src/services/ragService.js'],
  },
  {
    name: 'Gemini', short: 'Writes a new answer', layer: 'gemini', exit: 'Always answers here',
    what: 'Sends the question and passages to the model.',
    why: 'This is the slow, paid step that every layer above tries to avoid.',
    fails: 'Tries up to three times with a growing pause, then the API answers with status 503.',
    files: ['backend/src/services/llmClient.js', 'backend/src/routes/chat.js'],
  },
  {
    name: 'Save', short: 'Ready for next time',
    what: 'Writes the answer to Redis and pgvector as it is sent back. Saved answers last an hour unless you change the setting.',
    why: 'The next person to ask gets it from the cache.',
    fails: 'If saving fails, the person still gets the answer.',
    files: ['backend/src/middleware/semanticCache.js'],
  },
];

let route = 0; // which of STORIES is playing
let selected = 1; // which of STAGES is open on the Engineering page

$('route-picker').append(...STORIES.map(({ label }, i) =>
  h('button', { type: 'button', onclick: () => startStory(i) }, label)));

$('spine').append(...STAGES.map((s, i) => h('li', { 'data-layer': s.layer },
  h('button', { type: 'button', onclick: () => {
    selected = i;
    renderStage();
    $('stage-detail').scrollIntoView({ block: 'nearest' }); // stacked below the list on phones
  } },
    h('span', {}, h('strong', {}, s.name), h('small', {}, s.short)), h('em', {}, s.exit ?? '')))));

function renderStage() {
  [...$('spine').children].forEach((li, i) =>
    li.firstElementChild.setAttribute('aria-pressed', String(i === selected)));
  const s = STAGES[selected];
  $('stage-detail').replaceChildren(
    h('h3', {}, s.name), h('p', {}, s.what),
    h('dl', {},
      h('div', {}, h('dt', {}, 'Why it exists'), h('dd', {}, s.why)),
      h('div', {}, h('dt', {}, 'When something fails'), h('dd', {}, s.fails)),
      h('div', {}, h('dt', {}, 'Source'), h('dd', {}, s.files.map((f) => h('code', {}, f))))));
}

// ── Engineering decisions ───────────────────────────────────────────────

const proofTag = (proof) => h('span', { class: 'proof', 'data-proof': proof }, h('i', { class: 'key' }), PROOFS[proof][0]);

$('proof-legend').append(...Object.entries(PROOFS).map(([proof, [label, means]]) =>
  h('li', { 'data-proof': proof }, h('i', { class: 'key' }), `${label}: ${means}`)));

$('decisions').append(...DECISIONS.map((d, i) => h('details', { open: i === 0 ? '' : null },
  h('summary', {},
    h('span', { class: 'what' }, h('strong', {}, d.title), h('span', {}, d.choice)), proofTag(d.proof)),
  h('dl', {},
    h('div', {}, h('dt', {}, 'The problem'), h('dd', {}, d.problem)),
    h('div', {}, h('dt', {}, 'What it costs'), h('dd', {}, d.cost)),
    h('div', {}, h('dt', {}, 'How sure we are'), h('dd', {}, d.evidence)),
    h('div', {}, h('dt', {}, 'Source'), h('dd', {}, d.files.map((f) => h('code', {}, f))))))));

$('limits').append(...LIMITS.map(([name, text]) => h('div', {}, h('dt', {}, name), h('dd', {}, text))));

// ── Animated story ──────────────────────────────────────────────────────

const STEP_MS = 4200;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let step = 0;
let timer = null;

const dots = [h('i', { class: 'dot' }), h('i', { class: 'dot copy' }), h('i', { class: 'dot copy' })];

$('places').append(...PLACES.map((p) => h('li', {},
  h('span', { class: 'stop', 'aria-hidden': 'true' }),
  h('div', { class: 'place' },
    h('strong', {}, p.name), h('span', {}, p.does), h('small', {}, p.tech), h('small', { class: 'live' })))));
$('story').prepend(...dots);

function moveDot(dot, place) {
  const from = $('story').getBoundingClientRect();
  const to = $('places').children[place].querySelector('.stop').getBoundingClientRect();
  dot.style.transform = `translate(${to.left - from.left + to.width / 2}px, ${to.top - from.top + to.height / 2}px)`;
}

function placeDots() {
  const s = STORIES[route].steps[step];
  moveDot(dots[0], s.at);
  // Copies wait, hidden, at Gemini. Saving sends one to each memory.
  moveDot(dots[1], s.save ? 2 : 5);
  moveDot(dots[2], s.save ? 3 : 5);
}

function renderStory() {
  const { steps, layer, label } = STORIES[route];
  const s = steps[step];
  const last = step === steps.length - 1;
  const seen = steps.slice(0, step + 1);
  const furthest = Math.max(...seen.map((x) => x.at));
  const answered = seen.some((x) => x.found);

  $('story').dataset.layer = layer;
  $('story').classList.toggle('answered', answered);
  $('story').classList.toggle('saving', Boolean(s.save));
  [...$('places').children].forEach((li, i) => {
    const end = answered && i === furthest;
    li.dataset.state = end ? 'answered' : i <= furthest ? 'passed' : answered ? 'unused' : 'idle';
    li.classList.toggle('now', i === s.at);
    li.classList.toggle('lit', i < furthest);
  });
  placeDots();

  $('caption').setAttribute('aria-live', timer ? 'off' : 'polite');
  $('caption').replaceChildren(
    h('p', { class: 'help' }, `${label}: step ${step + 1} of ${steps.length}`),
    h('h3', {}, s.title), h('p', {}, s.text));
  $('story-back').disabled = step === 0;
  $('story-next').disabled = last;
  $('story-play').textContent = timer ? 'Pause'
    : !last ? 'Play'
    : route < STORIES.length - 1 ? `Next: ${STORIES[route + 1].label.toLowerCase()}` : 'Start over';
}

function pauseStory() {
  clearInterval(timer);
  timer = null;
}

function playStory() {
  pauseStory();
  timer = setInterval(() => {
    if (document.hidden) return;
    step += 1;
    if (step === STORIES[route].steps.length - 1) pauseStory();
    renderStory();
  }, STEP_MS);
  renderStory();
}

function startStory(i) {
  route = i;
  step = 0;
  [...$('route-picker').children].forEach((b, n) => b.setAttribute('aria-pressed', String(n === i)));
  if (calm.matches) {
    pauseStory();
    renderStory();
  } else {
    playStory();
  }
}

function goToStep(next) {
  pauseStory();
  step = next;
  renderStory();
}

$('story-back').addEventListener('click', () => goToStep(step - 1));
$('story-next').addEventListener('click', () => goToStep(step + 1));
$('story-play').addEventListener('click', () => {
  if (timer) {
    pauseStory();
    renderStory();
  } else if (step < STORIES[route].steps.length - 1) {
    playStory();
  } else {
    startStory((route + 1) % STORIES.length);
  }
});

// Follow a resize at once, without gliding.
let storyWidth = 0;
new ResizeObserver(([{ contentRect }]) => {
  if (contentRect.width === storyWidth) return;
  storyWidth = contentRect.width;
  $('story').classList.add('still');
  placeDots();
  $('story').getBoundingClientRect(); // apply the jump before transitions come back
  $('story').classList.remove('still');
}).observe($('story'));

function renderLiveCounts(m) {
  const counts = [
    '',
    '',
    `${count(m.cacheHits.exactMatch)} answered`,
    `${count(m.cacheHits.semanticMatch)} answered`,
    `${count(m.ragRetrievals)} searches`,
    `${count(m.cacheMisses)} answered`,
  ];
  [...$('places').children].forEach((li, i) => {
    li.querySelector('.live').textContent = counts[i] && `So far: ${counts[i]}`;
  });
}

const slowest = parseFloat(STORIES.at(-1).time);
$('race').append(...STORIES.map(({ label, layer, time }) => h('div', { class: 'row', 'data-layer': layer },
  h('span', {}, label),
  h('div', { class: 'track', 'aria-hidden': 'true' },
    h('div', { class: 'bar', style: { width: `${(parseFloat(time) / slowest) * 100}%` } })),
  h('strong', {}, time))));

// ── Jobs ────────────────────────────────────────────────────────────────

const QUEUES = {
  'embed-document': ['Read new documents', 'Turns a document into passages Gemini can use'],
  'batch-embed': ['Save seeded answers', 'Stores the answers you add on the Cache page'],
  'invalidate-namespace': ['Clear old answers', 'Runs after a document is deleted'],
  'cache-warm': ['Prepare common answers', 'Ready to use, but nothing in this app starts it yet'],
};
const JOB_STATES = [
  ['waiting', 'Waiting', 'in line, or waiting for another try'],
  ['active', 'Running', 'being worked on now'],
  ['completed', 'Done', 'finished'],
  ['failed', 'Failed', 'stopped after 3 tries'],
];

function jobSubject({ source, namespace: ns, pairCount }) {
  const where = ns ? ` in ${ns}` : '';
  if (source) return `${source}${where}`;
  if (pairCount !== null) return `${count(pairCount)} ${pairCount === 1 ? 'answer' : 'answers'}${where}`;
  return ns ? `Namespace ${ns}` : '';
}

function ago(at) {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function jobRow(job) {
  const state = job.state === 'delayed' ? 'waiting' : job.state;
  const label = JOB_STATES.find(([s]) => s === state)[1];
  const took = job.tookMs === null ? '' : `took ${formatMs(job.tookMs)}, `;
  return h('li', { 'data-job': state },
    h('i', { class: 'key', 'aria-hidden': 'true' }),
    h('div', {},
      h('strong', {}, QUEUES[job.queue]?.[0] ?? job.queue),
      h('small', {}, jobSubject(job)),
      job.error ? h('small', { class: 'why' }, `Reason: ${job.error}`) : null),
    h('span', {}, label, h('small', {}, `${took}added ${ago(job.addedAt)}`)),
    state === 'failed'
      ? h('button', { type: 'button', class: 'btn small', 'data-id': job.id, onclick: (e) => retry(job, e.currentTarget) }, 'Try again')
      : null);
}

function renderJobs({ queues, jobs }) {
  const total = ({ counts }, state) => (counts[state] ?? 0) + (state === 'waiting' ? counts.delayed ?? 0 : 0);

  $('jobs').replaceChildren(
    h('ul', { class: 'legend', 'aria-label': 'What the colors mean' }, JOB_STATES.map(([state, label, means]) =>
      h('li', { 'data-job': state }, h('i', { class: 'key' }), `${label}: ${means}`))),

    h('div', { class: 'table-wrap', tabindex: 0, role: 'region', 'aria-label': 'Jobs by type' }, h('table', { class: 'queues' },
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Type of work'),
        JOB_STATES.map(([, label]) => h('th', { scope: 'col' }, label)))),
      h('tbody', {}, queues.map((q) => {
        const [name, does] = QUEUES[q.name] ?? [q.name, ''];
        return h('tr', {}, h('th', { scope: 'row' }, name, h('small', {}, does)), JOB_STATES.map(([state]) => {
          const n = total(q, state);
          return n > 0 ? h('td', { 'data-job': state }, h('i', { class: 'key' }), count(n)) : h('td', {}, '0');
        }));
      })))),
    h('p', { class: 'help' }, 'Counts cover the last 200 finished and 500 failed jobs of each type.'),

    h('h2', {}, 'Latest jobs'),
    jobs.length === 0
      ? h('div', { class: 'empty' },
        h('p', {}, 'No jobs yet. Add a document and it shows up here while the worker reads it.'),
        h('a', { class: 'btn', href: '#/admin' }, 'Add a document'))
      : h('ul', { class: 'job-list' }, jobs.map(jobRow)));
}

async function retry(job, button) {
  await busy(button, 'Starting…', async () => {
    const path = `/admin/jobs/${encodeURIComponent(job.queue)}/${encodeURIComponent(job.id)}/retry`;
    const res = await api(path, { method: 'POST' });
    setResult('jobs-result', res.ok ? 'The job is back in line.' : res.message, !res.ok);
  });
  refreshJobs();
}

let jobsShown = false;

async function refreshJobs() {
  const res = await api('/admin/jobs', { timeoutMs: 8000 });
  if (res.ok) {
    const focused = $('jobs').contains(document.activeElement) ? document.activeElement.dataset.id : null;
    renderJobs(res.data);
    jobsShown = true;
    if (focused) $('jobs').querySelector(`[data-id="${CSS.escape(focused)}"]`)?.focus();
  } else if (!jobsShown) {
    $('jobs').replaceChildren(h('p', { class: 'empty' }, `Jobs could not be read. ${res.message}`));
  }
}

// 15 reads a minute, inside the default limit of 60.
setInterval(() => {
  if (document.hidden) return;
  if (page === 'jobs') refreshJobs();
  if (page === 'admin') refreshDocs();
}, 4000);

// ── Pages ───────────────────────────────────────────────────────────────

const PAGES = {
  ask: ['Ask', () => 'See which layer answers your question, and how long it takes.'],
  performance: ['Performance', () => (metricsReadAt
    ? `Every question since counting began, in all namespaces. ${metricsStale ? 'Out of date, last read' : 'Read'} at ${metricsReadAt}.`
    : 'Every question since counting began, in all namespaces.')],
  cache: ['Cache', () => 'Fill the cache ahead of time, or clear it.'],
  jobs: ['Jobs', () => 'Slow work that runs in the background, so nobody has to wait for it. Updates every 4 seconds.'],
  engineering: ['Engineering', () => 'Why CacheIQ is built this way. Each decision says whether it is measured, tested or reasoned.'],
  admin: ['Admin', () => 'Add or delete the documents Gemini reads before it answers.'],
  architecture: ['Architecture', () => 'Watch a question travel through CacheIQ. It stops at the first place that has the answer.'],
};
let page = null;

function renderLead() {
  $('lead').textContent = PAGES[page][1]();
}

function showPage() {
  const first = page === null;
  const asked = location.hash.replace('#/', '');
  if (location.hash === '#main') return; // skip link
  page = Object.hasOwn(PAGES, asked) ? asked : 'ask';

  for (const section of document.querySelectorAll('[data-page]')) section.hidden = section.dataset.page !== page;
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === `#/${page}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  $('namespace-field').hidden = !['ask', 'admin', 'cache'].includes(page);
  $('title').textContent = PAGES[page][0];
  document.title = `${PAGES[page][0]} · CacheIQ`;
  renderLead();
  if (first || page === 'performance' || page === 'architecture') refreshMetrics(); // the first read also fills the footer status
  setResult('jobs-result', '');
  if (page === 'jobs') refreshJobs();
  if (page === 'admin') refreshDocs();
  if (page === 'architecture') startStory(route);
  else pauseStory();
  if (!first) {
    window.scrollTo(0, 0);
    $('title').focus({ preventScroll: true });
  }
}

renderPath(shown?.stages ?? IDLE_STAGES, { layer: shown?.layer });
renderAnswer();
renderHistory();
renderClear();
renderStage();
$('jobs').append(h('p', { class: 'empty' }, 'Reading jobs…'));
$('metrics').append(h('p', { class: 'empty' }, 'Reading metrics…'));
addEventListener('hashchange', showPage);
showPage();
refreshHealth();
