'use strict';
/* ELO Community Viewer — a static page over a GitHub repository of Markdown.
   Everything is read through the GitHub API with the token you type: the content never comes from anywhere else,
   and the token stays in this tab (sessionStorage), never on the page or in a URL. */
const GH = 'https://api.github.com';
const DEFAULT_REPO = 'patchamama/ELO-Community';
const $ = (id) => document.getElementById(id);
const view = $('view');
const V = window.CommunityViewer;
const enc = encodeURIComponent;
const LIMIT = 80;                                              // threads shown at once in a section

const state = { repo: DEFAULT_REPO, branch: 'main', token: '', searchApi: { url: '', token: '' }, sections: null, threads: new Map(), repoMeta: null };
const LS = 'elo-viewer';

const loadPrefs = () => {
  try { const s = JSON.parse(localStorage.getItem(LS) ?? '{}'); if (s.repo) state.repo = s.repo; if (s.branch) state.branch = s.branch; if (s.searchApi) state.searchApi = s.searchApi; } catch { /* storage blocked */ }
  try { state.token = sessionStorage.getItem(`${LS}-token`) ?? ''; } catch { /* blocked */ }            // the token lives for this tab only
};
const savePrefs = () => {
  try { localStorage.setItem(LS, JSON.stringify({ repo: state.repo, branch: state.branch, searchApi: state.searchApi })); } catch { /* blocked */ }
  try { if (state.token) sessionStorage.setItem(`${LS}-token`, state.token); else sessionStorage.removeItem(`${LS}-token`); } catch { /* blocked */ }
};

// ── GitHub ────────────────────────────────────────────────────────────────────
const headers = (raw) => ({ accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...(state.token ? { authorization: `Bearer ${state.token}` } : {}) });
async function gh(path, { raw = false } = {}) {
  let res;
  try { res = await fetch(`${GH}${path}`, { headers: headers(raw) }); } catch (e) { throw new Error(`GitHub could not be reached: ${e.message}`); }
  if (res.ok) return raw ? res.text() : res.json();
  const left = res.headers.get('x-ratelimit-remaining');
  if (res.status === 401) throw new Error('The token was refused (401). Check it, and that it may read the repository.');
  if (res.status === 403) throw new Error(left === '0' ? 'GitHub rate limit reached: wait a minute and try again.' : 'GitHub refused the request (403). Does the token have the repo scope?');
  if (res.status === 404) throw new Error('Not found (404): the repository, the branch or the file does not exist, or the token cannot read it.');
  throw new Error(`GitHub answered HTTP ${res.status}.`);
}
const api = () => `/repos/${state.repo}`;
/** Is the repository private? GitHub code search only indexes public ones, so the page has to know. */
async function repoMeta() {
  if (state.repoMeta) return state.repoMeta;
  try { const j = await gh(api()); state.repoMeta = { private: Boolean(j.private), branch: j.default_branch || state.branch }; if (j.default_branch) state.branch = j.default_branch; }
  catch { state.repoMeta = { private: true, branch: state.branch }; }
  return state.repoMeta;
}
const contents = (path) => `${api()}/contents/${path.split('/').map(enc).join('/')}`;

async function sections() {
  if (state.sections) return state.sections;
  const j = await gh(`${api()}/git/trees/${enc(state.branch)}`);
  state.sections = j.tree.filter((e) => e.type === 'tree').map((e) => ({ folder: e.path, sha: e.sha }));
  return state.sections;
}
async function threads(folder) {
  if (state.threads.has(folder)) return state.threads.get(folder);
  const sec = (await sections()).find((s) => s.folder === folder);
  if (!sec) throw new Error(`There is no section “${folder}” in ${state.repo}.`);
  const j = await gh(`${api()}/git/trees/${sec.sha}`);
  const list = j.tree.filter((e) => e.type === 'tree').map((e) => ({ sectionFolder: folder, dir: e.path, title: titleOf(e.path) }));
  state.threads.set(folder, list);
  return list;
}
/** The directory name carries the id and a slug of the title: good enough to list and to search by name. */
const titleOf = (dir) => dir.replace(/^\d+-/, '').replace(/-/g, ' ').replace(/\s+/g, ' ').trim();

const frontMatter = (md) => {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(md); const meta = {};
  for (const line of (m?.[1] ?? '').split('\n')) { const i = line.indexOf(':'); if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^"|"$/g, ''); }
  return { meta, body: md.slice(m?.[0].length ?? 0) };
};
const threadMd = (folder, dir) => gh(`${contents(`${folder}/${dir}/thread.md`)}`, { raw: true });

// ── Markdown ──────────────────────────────────────────────────────────────────
DOMPurify.addHook('afterSanitizeAttributes', (node) => { if (node.tagName === 'A') { node.setAttribute('target', '_blank'); node.setAttribute('rel', 'noopener noreferrer'); } });
function mdBox(text) {
  let s = V?.convertComments ? V.convertComments(String(text)) : String(text);
  if (V?.fixTables) s = V.fixTables(s);
  if (V?.fenceQuotedCode) s = V.fenceQuotedCode(s);                 // code pasted without a fence still gets a block
  if (V?.fixLinkTargets) s = V.fixLinkTargets(s);                   // [x](a b) renders as a link
  if (V?.closeFences) s = V.closeFences(s);                         // a fence left open does not swallow the page
  if (V?.wrapCodeTokens) s = V.wrapCodeTokens(s);
  const box = document.createElement('div');
  box.className = 'md';
  box.innerHTML = DOMPurify.sanitize(marked.parse(s, { gfm: true, breaks: false }), { USE_PROFILES: { html: true } });
  for (const bq of box.querySelectorAll('blockquote')) { const p = bq.querySelector('p'); if (p && /^\s*💬/.test(p.textContent)) bq.classList.add('comment'); }
  for (const pre of box.querySelectorAll('pre')) {
    const code = pre.querySelector('code'); if (!code) continue;
    const t = code.textContent;
    const lang = (/language-([\w+#-]+)/.exec(code.className)?.[1] || V?.guessLanguage?.(t) || '').toLowerCase();
    if (!lang) continue;
    pre.dataset.lang = lang;
    if (V?.highlight) code.innerHTML = V.highlight(t, lang);
  }
  return box;
}

// a private repository needs a token for its images too: they are fetched once and shown from a blob
const blobs = new Map();
async function blobUrl(path) {
  if (blobs.has(path)) return blobs.get(path);
  const res = await fetch(`${GH}${contents(path)}`, { headers: headers(true) });
  if (!res.ok) { blobs.set(path, null); return null; }
  const url = URL.createObjectURL(await res.blob());
  blobs.set(path, url);
  return url;
}
async function resolveImages(box, basePath) {
  await Promise.all([...box.querySelectorAll('img')].map(async (img) => {
    const src = img.getAttribute('src') ?? '';
    if (!src || /^(?:https?:|data:|blob:)/.test(src)) return;
    const url = await blobUrl(`${basePath}/${src.replace(/^\.\//, '')}`);
    if (url) img.src = url; else { img.remove(); }
  }));
}

// ── Small UI helpers ──────────────────────────────────────────────────────────
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else if (k === 'onclick') e.addEventListener('click', waiting(v)); else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v); }
  for (const kid of kids.flat()) if (kid != null) e.append(kid);
  return e;
};
/** A button that waits for the network turns until the promise settles. */
function waiting(fn) {
  return function (e) {
    const btn = e.currentTarget;
    if (btn.dataset.busy) return undefined;
    const r = fn.call(this, e);
    if (!r || typeof r.then !== 'function') return r;
    btn.dataset.busy = '1'; btn.classList.add('busy'); btn.disabled = true;
    const stop = () => { delete btn.dataset.busy; btn.classList.remove('busy'); btn.disabled = false; };
    r.then(stop, stop);
    return r;
  };
}
const loading = (label = 'Loading…') => el('div', { class: 'loading', role: 'status', 'aria-live': 'polite' }, el('span', { class: 'spin', 'aria-hidden': 'true' }), el('span', { text: label }));
const notice = (text, bad = false) => el('div', { class: bad ? 'notice bad' : 'notice', text });
const say = (text) => { $('state').textContent = text; };

async function attempt(where, run) {
  where.replaceChildren(loading());
  try { await run(); } catch (e) { where.replaceChildren(notice(e.message, true)); }
}

// ── Views ─────────────────────────────────────────────────────────────────────
async function home() {
  view.replaceChildren(el('h1', { text: 'All sections' }));
  const box = el('div');
  view.append(box);
  await attempt(box, async () => {
    const list = await sections();
    if (!list.length) { box.replaceChildren(notice(`No folders in ${state.repo}.`)); return; }
    box.replaceChildren(el('div', { class: 'grid' }, list.map((s) => el('a', { class: 'card', href: `#/s/${enc(s.folder)}` }, el('h3', { text: s.folder }), el('div', { class: 'muted', text: 'archive of threads' })))));
    say(`${state.repo} · ${list.length} sections`);
  });
}

async function section(folder) {
  view.replaceChildren(el('div', { class: 'crumbs' }, el('a', { href: '#/', text: 'All sections' }), ` › ${folder}`), el('h1', { text: folder }));
  const box = el('div'); view.append(box);
  await attempt(box, async () => {
    const all = await threads(folder);
    const filter = el('input', { type: 'search', placeholder: 'Filter by title', 'aria-label': 'Filter' });
    const list = el('div', { class: 'card', style: 'padding:0' });
    const paint = () => {
      const q = filter.value.trim().toLowerCase();
      const rows = (q ? all.filter((t) => t.title.toLowerCase().includes(q)) : all).slice(0, LIMIT);
      list.replaceChildren(...(rows.length ? rows.map((t) => el('div', { class: 'row-thread' },
        el('div', {}, el('a', { href: `#/t/${enc(t.sectionFolder)}/${enc(t.dir)}`, text: t.title })),
        el('div', { class: 'row-tags' }, el('span', { class: 'badge', text: t.dir.split('-')[0] })))) : [notice('Nothing matches.')]));
    };
    filter.addEventListener('input', paint);
    paint();
    box.replaceChildren(el('div', { class: 'tools' }, filter, el('span', { class: 'muted', text: `${all.length} threads${all.length > LIMIT ? ` — the first ${LIMIT} are listed` : ''}` })), list);
    say(`${folder} · ${all.length} threads`);
  });
}

async function thread(sectionFolder, dir) {
  view.replaceChildren(loading('Loading the article…'));
  try {
    const raw = await threadMd(sectionFolder, dir);
    const { meta, body } = frontMatter(raw);
    const box = mdBox(body.replace(/^## Replies \(\d+\)\s*$/m, ''));
    await resolveImages(box, `${sectionFolder}/${dir}`);
    const tags = (meta.tags ?? '').split('¶').filter(Boolean);
    view.replaceChildren(
      el('div', { class: 'crumbs' }, el('a', { href: '#/', text: 'All sections' }), ' › ', el('a', { href: `#/s/${enc(sectionFolder)}`, text: sectionFolder }), ' › thread'),
      el('h1', { text: meta.title || titleOf(dir) }),
      el('div', { class: 'muted', text: [meta.type, meta.author, meta.date, meta.replies ? `${meta.replies} replies` : '', meta.reference].filter(Boolean).join(' · ') }),
      tags.length ? el('div', { style: 'margin:6px 0' }, tags.map((t) => el('span', { class: 'tag', text: t }))) : null,
      meta.url ? el('div', { class: 'tools' }, el('a', { href: meta.url, text: 'Open the original in community.elo.com ↗' })) : null,
      box,
      el('div', { class: 'tools' }, el('a', { href: `#/s/${enc(sectionFolder)}`, text: '← back to the section' }), el('a', { href: `#/faq?section=${enc(sectionFolder)}`, text: 'FAQs of this section →' })));
    say(meta.title || dir);
  } catch (e) { view.replaceChildren(notice(e.message, true)); }
}

// ── Full text: a search server of your own ───────────────────────────────────
async function fullText(q) {
  const a = state.searchApi;
  if (!a.url) throw new Error('No search API is set.');
  const h = { 'content-type': 'application/json', ...(a.token ? { authorization: `Bearer ${a.token}` } : {}) };
  let found = null;
  try { const r = await fetch(`${a.url}/api/retrieve`, { method: 'POST', headers: h, body: JSON.stringify({ queries: [q], k: 20, source: 'community' }) }); if (r.ok) { const j = await r.json(); found = Array.isArray(j.results) ? j.results : null; } } catch { /* try Elasticsearch below */ }
  if (!found) {
    const r = await fetch(`${a.url}/_search`, { method: 'POST', headers: h, body: JSON.stringify({ size: 20, query: { query_string: { query: q } } }) }).catch((e) => { throw new Error(`The search API could not be reached: ${e.message}`); });
    if (!r.ok) throw new Error(`The search API answered HTTP ${r.status}.`);
    const j = await r.json();
    found = (j.hits?.hits ?? []).map((x) => { const s = x._source ?? {}; return { path: s.path ?? s.file ?? s.metadata?.path ?? x._id, content: s.content ?? s.text ?? '' }; });
  }
  const seen = new Set(); const out = [];
  for (const r of found) {
    const segs = String(r.path ?? '').replace(/\\/g, '/').split('/');
    const i = segs.lastIndexOf('thread.md'); if (i < 2) continue;
    const dir = segs[i - 1], folder = segs[i - 2], key = `${folder}/${dir}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ sectionFolder: folder, dir, title: titleOf(dir), excerpt: String(r.content ?? '').replace(/\s+/g, ' ').slice(0, 220) });
  }
  return out;
}

/** GitHub code search: it only indexes public repositories, so it is offered for those. */
async function codeSearch(q) {
  const res = await fetch(`${GH}/search/code?q=${enc(`${q} repo:${state.repo}`)}&per_page=30`, { headers: { ...headers(false), accept: 'application/vnd.github.text-match+json' } });
  if (res.status === 403) throw new Error('GitHub refused the code search (403): wait a minute, the limit is 10 requests a minute.');
  if (!res.ok) throw new Error(`GitHub code search answered HTTP ${res.status}.`);
  const j = await res.json();
  const seen = new Set(); const out = [];
  for (const it of j.items ?? []) {
    const segs = String(it.path ?? '').split('/');
    const i = segs.lastIndexOf('thread.md'); if (i < 2) continue;
    const dir = segs[i - 1], folder = segs[i - 2], key = `${folder}/${dir}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ sectionFolder: folder, dir, title: titleOf(dir), excerpt: String(it.text_matches?.[0]?.fragment ?? '').replace(/\s+/g, ' ').slice(0, 220) });
  }
  return out;
}

async function search(q) {
  view.replaceChildren(el('h1', { text: `Search “${q}”` }));
  const byName = el('div'); const byText = el('div');
  view.append(el('h2', { text: 'By title' }), byName, el('h2', { text: 'Full text' }), byText);
  const card = (hits) => (hits.length ? el('div', { class: 'card', style: 'padding:0' }, hits.map((h) => el('div', { class: 'row-thread' },
    el('div', {}, el('a', { href: `#/t/${enc(h.sectionFolder)}/${enc(h.dir)}`, text: h.title }), h.excerpt ? el('div', { class: 'muted', text: h.excerpt }) : null),
    el('div', { class: 'row-tags' }, el('span', { class: 'badge', text: h.sectionFolder }))))) : notice('Nothing found.'));
  await attempt(byName, async () => {
    const all = [];
    for (const s of await sections()) { try { all.push(...(await threads(s.folder))); } catch { /* a folder that cannot be listed is skipped */ } }
    say(`${all.length} threads listed for the title search`);
    const needle = q.toLowerCase();
    byName.replaceChildren(card(all.filter((t) => t.title.toLowerCase().includes(needle)).slice(0, LIMIT)));
  });
  await attempt(byText, async () => {
    const { private: isPrivate } = await repoMeta();
    if (state.searchApi.url) { byText.replaceChildren(card(await fullText(q))); return; }
    if (!isPrivate) {                                   // a public repository can be searched by GitHub itself
      byText.replaceChildren(el('p', { class: 'muted', text: 'Searched by GitHub code search in this public repository.' }), card(await codeSearch(q)));
      return;
    }
    byText.replaceChildren(notice('This repository is private: GitHub code search answers 0 for every query on a private repository, so it cannot be used here. Set a search server with “Search API” in the header, or make the repository public and the search falls back to GitHub code search on its own.'));
  });
}

/** The folder the repository keeps the FAQs or the quiz in: `faq`/`quiz` in the published layout, `.faq`/`.quiz` in the local one. */
async function dataDir(names) {
  const tree = await gh(`${api()}/git/trees/${enc(state.branch)}`);
  return tree.tree.find((e) => e.type === 'tree' && names.includes(e.path)) ?? null;
}

/** The Markdown files of every section folder inside `dir`, or only of the one asked for. */
async function listMarkdown(base, dir, sectionFolder) {
  const sub = await gh(`${api()}/git/trees/${dir.sha}`);
  const wanted = sectionFolder ? sub.tree.filter((e) => e.path === sectionFolder) : sub.tree.filter((e) => e.type === 'tree');
  const items = [];
  for (const folder of wanted) {
    const inner = await gh(`${api()}/git/trees/${folder.sha}`);
    for (const f of inner.tree.filter((e) => e.type === 'blob' && e.path.endsWith('.md'))) items.push({ folder: folder.path, file: f.path, path: `${base}/${folder.path}/${f.path}` });
  }
  return items;
}

const listCard = (items, hrefOf, badgeOf) => el('div', { class: 'card', style: 'padding:0' }, items.map((x) => el('div', { class: 'row-thread' },
  el('div', {}, el('a', { href: hrefOf(x), text: x.file.replace(/\.md$/, '').replace(/-/g, ' ') })),
  el('div', { class: 'row-tags' }, el('span', { class: 'badge', text: badgeOf ? badgeOf(x) : x.folder })))));

const cleanDoc = (body) => body.replace(/^<!--\s*nav\s*-->[\s\S]*?<!--\s*\/nav\s*-->\s*/, '').replace(/^#\s+.*\n/, '');

async function learn(kind) {                                            // kind: 'faq' or 'quiz'
  const label = kind === 'faq' ? 'FAQs' : 'Quiz';
  view.replaceChildren(el('h1', { text: label }), loading(`Looking for the ${label} in the repository…`));
  try {
    const found = await dataDir([kind, `.${kind}`]);
    if (!found) {
      view.replaceChildren(el('h1', { text: label }), notice(`This repository has no ${kind}/ folder. The published data repository carries ${kind}/<section>/*.md; commit that folder to show it here.`),
        el('div', { class: 'tools' }, el('a', { href: '#/', text: '← All sections' })));
      return;
    }
    const items = await listMarkdown(found.path, found, '');
    view.replaceChildren(el('h1', { text: label }), el('p', { class: 'muted', text: `${items.length} files in ${found.path}/` }),
      listCard(items, (x) => `#/${kind}?file=${enc(x.path)}`));
    say(`${items.length} ${label}`);
  } catch (e) { view.replaceChildren(el('h1', { text: label }), notice(e.message, true)); }
}

async function learnFile(kind, path) {
  const label = kind === 'faq' ? 'FAQ' : 'Quiz';
  view.replaceChildren(loading(`Loading the ${label}…`));
  try {
    const raw = await gh(`${contents(path)}`, { raw: true });
    const { meta, body } = frontMatter(raw);
    view.replaceChildren(
      el('div', { class: 'crumbs' }, el('a', { href: '#/', text: 'All sections' }), ' › ', el('a', { href: `#/${kind}`, text: kind === 'faq' ? 'FAQs' : 'Quiz' })),
      el('h1', { text: meta.question || path.split('/').pop().replace(/\.md$/, '').replace(/-/g, ' ') }),
      meta.tags || meta.generated || meta.model ? el('div', { class: 'muted', text: [meta.tags, meta.generated, meta.model].filter(Boolean).join(' · ') }) : null,
      mdBox(cleanDoc(body)));
    say(meta.question || path.split('/').pop());
  } catch (e) { view.replaceChildren(notice(e.message, true)); }
}

// ── Router ────────────────────────────────────────────────────────────────────
async function route() {
  const [path, query = ''] = location.hash.slice(1).split('?');
  const params = new URLSearchParams(query);
  const seg = path.split('/').filter(Boolean).map(decodeURIComponent);
  if (!state.repo) { view.replaceChildren(notice('Type a repository and a token, then press Connect.', true)); return; }
  try {
    if (!seg.length) await home();
    else if (seg[0] === 's' && seg[1]) await section(seg[1]);
    else if (seg[0] === 't' && seg[1] && seg[2]) await thread(seg[1], seg[2]);
    else if (seg[0] === 'search') await search(params.get('q') ?? '');
    else if (seg[0] === 'faq' && params.get('file')) await learnFile('faq', params.get('file'));
    else if (seg[0] === 'faq') await learn('faq');
    else if (seg[0] === 'quiz' && params.get('file')) await learnFile('quiz', params.get('file'));
    else if (seg[0] === 'quiz') await learn('quiz');
    else await home();
  } catch (e) { view.replaceChildren(notice(e.message, true)); }
}

// ── Wiring ────────────────────────────────────────────────────────────────────
$('connect').addEventListener('submit', (e) => {
  e.preventDefault();
  const repo = $('repo').value.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/, '').replace(/\/+$/, '');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { say('Use owner/repository, for example patchamama/ELO-Community.'); return; }
  state.repo = repo; state.token = $('token').value.trim();
  state.sections = null; state.threads.clear(); blobs.clear(); state.repoMeta = null;
  savePrefs();
  repoMeta().then((m) => say(`${state.repo} · ${m.private ? 'private' : 'public'} · ${m.branch}`)).catch(() => {});
  route();
});
$('btn-theme').addEventListener('click', () => {
  const dark = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  const next = dark ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem(`${LS}-theme`, next); } catch { /* not remembered */ }
});
document.getElementById('btn-api').addEventListener('click', () => {
  $('api-url').value = state.searchApi.url; $('api-token').value = ''; $('api-token').placeholder = state.searchApi.token ? '(saved)' : '';
  $('api-msg').textContent = state.searchApi.url ? 'Set: full text search uses this server.' : 'Not set: only titles can be searched.';
  $('dlg-api').showModal();
});
$('api-close').addEventListener('click', () => $('dlg-api').close());
$('api-clear').addEventListener('click', () => { state.searchApi = { url: '', token: '' }; savePrefs(); $('api-url').value = ''; $('api-token').value = ''; $('api-msg').textContent = 'Removed.'; });
$('api-test').addEventListener('click', (e) => waiting(async () => {
  state.searchApi = { url: $('api-url').value.trim().replace(/\/+$/, ''), token: $('api-token').value.trim() || state.searchApi.token };
  $('api-msg').textContent = 'Asking the server…';
  try { const hits = await fullText('ELO'); $('api-msg').textContent = `Works: ${hits.length} thread${hits.length === 1 ? '' : 's'}${hits[0] ? ` — ${hits[0].title}` : ''}.`; }
  catch (err) { $('api-msg').textContent = `Failed: ${err.message}`; }
})(e));
$('api-form').addEventListener('submit', (e) => { e.preventDefault(); state.searchApi = { url: $('api-url').value.trim().replace(/\/+$/, ''), token: $('api-token').value.trim() || state.searchApi.token }; savePrefs(); $('dlg-api').close(); route(); });
window.addEventListener('hashchange', route);

loadPrefs();
$('repo').value = state.repo; $('token').value = state.token;
try { const t = localStorage.getItem(`${LS}-theme`); if (t) document.documentElement.dataset.theme = t; } catch { /* follow the system */ }
if (state.repo && state.token) { say(`Connected to ${state.repo}`); route(); } else { say('Type a repository and a token, then press Connect.'); }
