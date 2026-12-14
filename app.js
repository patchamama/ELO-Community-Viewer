'use strict';
/* ELO Community Viewer v0.1 — a static page over a GitHub repository of Markdown.
   Everything is read through the GitHub API with your token. The token is kept only in this browser, in
   localStorage, encrypted with a passphrase when you give one. */
const VERSION = 'v0.1';
const GH = 'https://api.github.com';
const DEFAULT_REPO = 'patchamama/ELO-Community';
const SPECIAL = new Set(['faq', 'quiz']);                      // folders that are not article sections
const $ = (id) => document.getElementById(id);
const view = $('view');
const V = window.CommunityViewer;
const enc = encodeURIComponent;
const LIMIT = 100;

const state = { repo: DEFAULT_REPO, branch: 'main', token: '', searchApi: { url: '', token: '' }, sections: null, threads: new Map(), repoMeta: null, locked: null };
const LS = 'elo-viewer';

// ── storage: plain, or encrypted with AES-GCM when a passphrase is given ─────────────────────────
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const keyOf = async (pass, salt) => {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 200000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
};
async function seal(text, pass) {
  const salt = crypto.getRandomValues(new Uint8Array(16)); const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await keyOf(pass, salt), new TextEncoder().encode(text));
  return { salt: b64(salt), iv: b64(iv), ct: b64(ct) };
}
async function unseal(sealed, pass) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(sealed.iv) }, await keyOf(pass, unb64(sealed.salt)), unb64(sealed.ct));
  return new TextDecoder().decode(pt);
}

async function loadPrefs() {
  try {
    const s = JSON.parse(localStorage.getItem(LS) ?? '{}');
    if (s.repo) state.repo = s.repo;
    if (s.branch) state.branch = s.branch;
    if (s.searchApi?.url) state.searchApi.url = s.searchApi.url;
    if (s.token?.plain) state.token = s.token.plain;
    else if (s.token?.sealed) state.locked = s.token.sealed;
    if (s.apiToken?.plain) state.searchApi.token = s.apiToken.plain;
  } catch { /* nothing stored yet */ }
}

// ── GitHub ────────────────────────────────────────────────────────────────────
const headers = (raw, accept) => ({ accept: accept ?? (raw ? 'application/vnd.github.raw' : 'application/vnd.github+json'), 'x-github-api-version': '2022-11-28', ...(state.token ? { authorization: `Bearer ${state.token}` } : {}) });
async function gh(path, { raw = false, accept = '' } = {}) {
  let res;
  try { res = await fetch(`${GH}${path}`, { headers: headers(raw, accept || undefined) }); } catch (e) { throw new Error(`GitHub could not be reached: ${e.message}`); }
  if (res.ok) return raw ? res.text() : res.json();
  const left = res.headers.get('x-ratelimit-remaining');
  if (res.status === 401) throw new Error('The token was refused (401). Check it, and that it may read the repository.');
  if (res.status === 403) throw new Error(left === '0' ? 'GitHub rate limit reached: wait a minute and try again.' : 'GitHub refused the request (403). Does the token have the repo scope?');
  if (res.status === 404) throw new Error('Not found (404): the repository, the branch or the file does not exist, or the token cannot read it.');
  throw new Error(`GitHub answered HTTP ${res.status}.`);
}
const api = () => `/repos/${state.repo}`;
const contents = (path) => `${api()}/contents/${path.split('/').map(enc).join('/')}`;
const ghUrl = (path, kind = 'blob') => `https://github.com/${state.repo}/${kind}/${encodeURI(state.branch)}/${path.split('/').map(enc).join('/')}`;
/** A link to the same place in GitHub: the repository itself, a folder or a file. */
const ghLink = (path, kind = 'blob') => el('a', { class: 'gh', href: path === null ? `https://github.com/${state.repo}` : ghUrl(path, kind), target: '_blank', rel: 'noopener noreferrer', title: path === null ? `Open ${state.repo} in GitHub` : `Open ${path} in GitHub`, text: 'GH' });

async function repoMeta() {
  if (state.repoMeta) return state.repoMeta;
  try { const j = await gh(api()); state.repoMeta = { private: Boolean(j.private), branch: j.default_branch || state.branch }; if (j.default_branch) state.branch = j.default_branch; }
  catch { state.repoMeta = { private: true, branch: state.branch }; }
  return state.repoMeta;
}

// ── Repository browsing ──────────────────────────────────────────────────────
async function rootTree() {
  return (await gh(`${api()}/git/trees/${enc(state.branch)}`)).tree;
}
async function sections() {
  if (state.sections) return state.sections;
  state.sections = (await rootTree()).filter((e) => e.type === 'tree' && !SPECIAL.has(e.path)).map((e) => ({ folder: e.path, sha: e.sha }));
  return state.sections;
}
async function subTree(sha) { return (await gh(`${api()}/git/trees/${sha}`)).tree; }
async function threads(folder) {
  if (state.threads.has(folder)) return state.threads.get(folder);
  const sec = (await sections()).find((s) => s.folder === folder);
  if (!sec) throw new Error(`There is no section “${folder}” in ${state.repo}.`);
  const list = (await subTree(sec.sha)).filter((e) => e.type === 'tree').map((e) => ({ sectionFolder: folder, dir: e.path, title: titleOf(e.path) }));
  state.threads.set(folder, list);
  return list;
}
const titleOf = (dir) => dir.replace(/^\d+-/, '').replace(/-/g, ' ').replace(/\s+/g, ' ').trim();

const frontMatter = (md) => {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(md); const meta = {};
  for (const line of (m?.[1] ?? '').split('\n')) { const i = line.indexOf(':'); if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^"|"$/g, ''); }
  return { meta, body: md.slice(m?.[0].length ?? 0) };
};
const threadMd = (folder, dir) => gh(`${contents(`${folder}/${dir}/thread.md`)}`, { raw: true });

// ── Markdown ──────────────────────────────────────────────────────────────────
DOMPurify.addHook('afterSanitizeAttributes', (node) => { if (node.tagName === 'A') { node.setAttribute('target', '_blank'); node.setAttribute('rel', 'noopener noreferrer'); } });
/** A path inside the repository from a relative link, or '' when it leaves it. */
function resolvePath(base, href) {
  const out = base ? base.split('/').filter(Boolean) : [];
  for (const s of href.split('#')[0].split('?')[0].split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') { if (!out.length) return ''; out.pop(); } else out.push(decodeURIComponent(s));
  }
  return out.join('/');
}
/** Where a repository path should open inside this page. */
function routeFor(path) {
  if (!path) return '';
  const low = path.toLowerCase();
  if (low === 'index.md' || low.endsWith('/index.md')) return '#/';
  const readme = (/^(.*)\/readme\.md$/i.exec(path) ?? (/^readme\.md$/i.test(path) ? ['', ''] : null));
  if (readme) {
    const dir = readme[1] ?? '';
    if (dir === 'faq' || dir === 'quiz') return `#/${dir}`;
    if (dir.startsWith('faq/')) return `#/faq?section=${enc(dir.slice(4))}`;
    if (dir.startsWith('quiz/')) return `#/quiz?section=${enc(dir.slice(5))}`;
    if (dir === '') return '#/';
    return `#/s/${enc(dir)}`;
  }
  if (path.startsWith('faq/') && path.endsWith('.md')) return `#/faq?file=${enc(path)}`;
  if (path.startsWith('quiz/') && path.endsWith('.md')) return `#/quiz?file=${enc(path)}`;
  const thread = /^([^/]+)\/([^/]+)\/thread\.md$/.exec(path);
  if (thread) return `#/t/${enc(thread[1])}/${enc(thread[2])}`;
  if (!/\./.test(path)) return `#/s/${enc(path)}`;
  return '';
}
/** Relative links of the published files (<a href="../../INDEX.md">) open inside the viewer instead of 404. */
function rewriteLinks(box, basePath) {
  for (const a of box.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href') ?? '';
    if (/^(?:[a-z][a-z0-9+.-]*:|#|\/)/i.test(href)) continue;                 // absolute, anchor or site-absolute
    const target = resolvePath(basePath, href);
    const route = routeFor(target);
    if (route) { a.setAttribute('href', route); a.removeAttribute('target'); a.removeAttribute('rel'); }
  }
}
function mdBox(text, basePath = '') {
  let s = V?.convertComments ? V.convertComments(String(text)) : String(text);
  if (V?.fixTables) s = V.fixTables(s);
  if (V?.fenceQuotedCode) s = V.fenceQuotedCode(s);
  if (V?.fixLinkTargets) s = V.fixLinkTargets(s);
  if (V?.closeFences) s = V.closeFences(s);
  if (V?.wrapCodeTokens) s = V.wrapCodeTokens(s);
  const box = document.createElement('div');
  box.className = 'md';
  box.innerHTML = DOMPurify.sanitize(marked.parse(s, { gfm: true, breaks: false }), { USE_PROFILES: { html: true } });
  rewriteLinks(box, basePath);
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
    if (url) img.src = url; else img.remove();
  }));
}

// ── Small UI helpers ──────────────────────────────────────────────────────────
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else if (k === 'onclick') e.addEventListener('click', waiting(v)); else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v); }
  for (const kid of kids.flat()) if (kid != null) e.append(kid);
  return e;
};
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
async function attempt(where, run) { where.replaceChildren(loading()); try { await run(); } catch (e) { where.replaceChildren(notice(e.message, true)); } }

// ── Views ─────────────────────────────────────────────────────────────────────
async function home() {
  view.replaceChildren(el('h1', { text: 'All sections' }));
  const box = el('div'); view.append(box);
  await attempt(box, async () => {
    const list = await sections();
    const cards = [
      el('a', { class: 'card', href: '#/faq' }, el('h3', { text: '📚 FAQs' }), el('div', { class: 'muted', text: 'questions and answers written from the threads' }), ghLink('faq', 'tree')),
      el('a', { class: 'card', href: '#/quiz' }, el('h3', { text: '🎓 Quiz' }), el('div', { class: 'muted', text: 'quizzes written from the FAQs' }), ghLink('quiz', 'tree')),
      el('a', { class: 'card', href: '#/' }, el('h3', { text: 'GH' }), el('div', { class: 'muted', text: state.repo }), ghLink(null)),
    ];
    box.replaceChildren(
      el('div', { class: 'grid' }, cards.slice(0, 2)),
      el('h2', { text: `${list.length} sections` }),
      el('div', { class: 'grid' }, list.map((s) => el('a', { class: 'card', href: `#/s/${enc(s.folder)}` },
        el('h3', { text: s.folder }), el('div', { class: 'muted', text: 'archive of threads' }), ghLink(s.folder, 'tree')))));
    say(`${state.repo} · ${list.length} sections`);
  });
}

async function section(folder) {
  if (SPECIAL.has(folder)) { location.hash = `#/${folder}`; return; }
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
        el('div', { class: 'row-tags' }, ghLink(`${t.sectionFolder}/${t.dir}/thread.md`, 'blob'), el('span', { class: 'badge', text: t.dir.split('-')[0] })))) : [notice('Nothing matches.')]));
    };
    filter.addEventListener('input', paint);
    paint();
    box.replaceChildren(
      el('div', { class: 'tools' }, filter, el('span', { class: 'muted', text: `${all.length} threads` }), el('a', { href: `#/faq?section=${enc(folder)}`, text: 'FAQs of this section →' }), el('a', { href: `#/quiz?section=${enc(folder)}`, text: 'Quiz of this section →' })),
      list);
    say(`${folder} · ${all.length} threads`);
  });
}

async function thread(sectionFolder, dir) {
  view.replaceChildren(loading('Loading the article…'));
  try {
    const raw = await threadMd(sectionFolder, dir);
    const { meta, body } = frontMatter(raw);
    const box = mdBox(body.replace(/^## Replies \(\d+\)\s*$/m, ''), `${sectionFolder}/${dir}`);
    await resolveImages(box, `${sectionFolder}/${dir}`);
    const tags = (meta.tags ?? '').split('¶').filter(Boolean);
    view.replaceChildren(
      el('div', { class: 'crumbs' }, el('a', { href: '#/', text: 'All sections' }), ' › ', el('a', { href: `#/s/${enc(sectionFolder)}`, text: sectionFolder }), ' › thread'),
      el('h1', {}, meta.title || titleOf(dir), ghLink(`${sectionFolder}/${dir}/thread.md`)),
      el('div', { class: 'muted', text: [meta.type, meta.author, meta.date, meta.replies ? `${meta.replies} replies` : '', meta.reference].filter(Boolean).join(' · ') }),
      tags.length ? el('div', { style: 'margin:6px 0' }, tags.map((t) => el('span', { class: 'tag', text: t }))) : null,
      meta.url ? el('div', { class: 'tools' }, el('a', { href: meta.url, target: '_blank', rel: 'noopener noreferrer', text: 'Open the original in community.elo.com ↗' })) : null,
      box,
      el('div', { class: 'tools' }, el('a', { href: `#/s/${enc(sectionFolder)}`, text: '← back to the section' }), el('a', { href: `#/faq?section=${enc(sectionFolder)}`, text: 'FAQs of this section →' })));
    say(meta.title || dir);
  } catch (e) {
    view.replaceChildren(notice(e.message, true));
  }
}

// ── FAQs and Quiz: the same folder shape (faq/<section>/*.md, quiz/<section>/*.md) ────────────
async function dataDir(names) {
  const tree = await rootTree();
  return tree.find((e) => e.type === 'tree' && names.includes(e.path)) ?? null;
}
async function learn(kind, sectionFolder) {
  const label = kind === 'faq' ? 'FAQs' : 'Quiz';
  view.replaceChildren(el('h1', { text: label }), loading(`Looking for the ${label} in the repository…`));
  try {
    const found = await dataDir([kind, `.${kind}`]);
    if (!found) { view.replaceChildren(el('h1', { text: label }), notice(`This repository has no ${kind}/ folder.`), el('div', { class: 'tools' }, el('a', { href: '#/', text: '← All sections' }))); return; }
    const sub = await subTree(found.sha);
    const dirs = sub.filter((e) => e.type === 'tree');
    if (!sectionFolder) {
      const cards = [];
      for (const d of dirs) {
        const files = (await subTree(d.sha)).filter((e) => e.type === 'blob' && e.path.endsWith('.md')).length;
        cards.push(el('a', { class: 'card', href: `#/${kind}?section=${enc(d.path)}` }, el('h3', { text: d.path }), el('div', { class: 'muted', text: `${files} files` }), ghLink(`${found.path}/${d.path}`, 'tree')));
      }
      view.replaceChildren(el('h1', {}, label, ghLink(found.path, 'tree')), el('p', { class: 'muted', text: `${dirs.length} sections in ${found.path}/` }), el('div', { class: 'grid' }, cards));
      say(`${label} · ${dirs.length} sections`);
      return;
    }
    const dir = dirs.find((d) => d.path === sectionFolder);
    if (!dir) { view.replaceChildren(el('h1', { text: label }), notice(`There is no ${kind} for “${sectionFolder}”.`), el('div', { class: 'tools' }, el('a', { href: `#/${kind}`, text: `← ${label}` }))); return; }
    const files = (await subTree(dir.sha)).filter((e) => e.type === 'blob' && e.path.endsWith('.md'));
    view.replaceChildren(
      el('div', { class: 'crumbs' }, el('a', { href: `#/${kind}`, text: label }), ` › ${sectionFolder}`),
      el('h1', {}, `${label} of ${sectionFolder}`, ghLink(`${found.path}/${dir.path}`, 'tree')),
      el('div', { class: 'card', style: 'padding:0' }, files.map((f) => el('div', { class: 'row-thread' },
        el('div', {}, el('a', { href: `#/${kind}?file=${enc(`${found.path}/${dir.path}/${f.path}`)}`, text: displayName(f.path) })),
        el('div', { class: 'row-tags' }, ghLink(`${found.path}/${dir.path}/${f.path}`, 'blob'))))),
      el('div', { class: 'tools' }, el('a', { href: `#/s/${enc(sectionFolder)}`, text: '← threads of this section' })));
    say(`${label} · ${sectionFolder} · ${files.length}`);
  } catch (e) { view.replaceChildren(el('h1', { text: label }), notice(e.message, true)); }
}

const displayName = (file) => file.replace(/\.md$/, '').replace(/^\d+-(\d+-)?/, '').replace(/-/g, ' ').trim();
const cleanDoc = (body) => body.replace(/^\s*<!--\s*nav\s*-->[\s\S]*?<!--\s*\/nav\s*-->\s*/, '').replace(/^\s*#\s+.*\n/, '');

async function learnFile(kind, path) {
  const label = kind === 'faq' ? 'FAQ' : 'Quiz';
  view.replaceChildren(loading(`Loading the ${label}…`));
  try {
    const raw = await gh(`${contents(path)}`, { raw: true });
    const { meta, body } = frontMatter(raw);
    const heading = /^#\s+(.+)$/m.exec(body.replace(/^\s*<!--\s*nav\s*-->[\s\S]*?<!--\s*\/nav\s*-->\s*/, ''))?.[1] ?? '';
    const title = meta.question || heading.replace(/^Quiz\s+[—-]\s+/i, '').trim() || displayName(path);
    const base = path.split('/').slice(0, -1).join('/');
    const box = mdBox(cleanDoc(body), base);
    await resolveImages(box, base);
    const sectionFolder = path.split('/')[1];
    view.replaceChildren(
      el('div', { class: 'crumbs' }, el('a', { href: '#/', text: 'All sections' }), ' › ', el('a', { href: `#/${kind}?section=${enc(sectionFolder)}`, text: `${kind === 'faq' ? 'FAQs' : 'Quiz'} · ${sectionFolder}` })),
      el('h1', {}, title, ghLink(path)),
      meta.tags || meta.generated || meta.model ? el('div', { class: 'muted', text: [meta.tags, meta.generated, meta.model].filter(Boolean).join(' · ') }) : null,
      box,
      el('div', { class: 'tools' }, el('a', { href: `#/${kind}?section=${enc(sectionFolder)}`, text: '← back to the list' }),
        sectionFolder ? el('a', { href: `#/s/${enc(sectionFolder)}`, text: 'threads of this section →' }) : null));
    say(title);
  } catch (e) { view.replaceChildren(notice(e.message, true)); }
}

// ── Search ────────────────────────────────────────────────────────────────────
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
    if (seen.has(key)) continue; seen.add(key);
    out.push({ sectionFolder: folder, dir, title: titleOf(dir), excerpt: String(r.content ?? '').replace(/\s+/g, ' ').slice(0, 220) });
  }
  return out;
}

async function codeSearch(q) {
  const res = await fetch(`${GH}/search/code?q=${enc(`${q} repo:${state.repo}`)}&per_page=30`, { headers: headers(false, 'application/vnd.github.text-match+json') });
  if (res.status === 403) throw new Error('GitHub refused the code search (403): wait a minute, the limit is 10 requests a minute.');
  if (!res.ok) throw new Error(`GitHub code search answered HTTP ${res.status}.`);
  const j = await res.json();
  const seen = new Set(); const out = [];
  for (const it of j.items ?? []) {
    const segs = String(it.path ?? '').split('/');
    const i = segs.lastIndexOf('thread.md'); if (i < 2) continue;
    const dir = segs[i - 1], folder = segs[i - 2], key = `${folder}/${dir}`;
    if (seen.has(key)) continue; seen.add(key);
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
    el('div', { class: 'row-tags' }, ghLink(`${h.sectionFolder}/${h.dir}/thread.md`, 'blob'), el('span', { class: 'badge', text: h.sectionFolder }))))) : notice('Nothing found.'));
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
    if (!isPrivate) { byText.replaceChildren(el('p', { class: 'muted', text: 'Searched by GitHub code search in this public repository.' }), card(await codeSearch(q))); return; }
    byText.replaceChildren(notice('This repository is private: GitHub code search answers 0 for every query on a private repository. Set a search server with “Search API” in ⚙ Settings, or make the repository public and the search falls back to GitHub code search.'));
  });
}

// ── Router ────────────────────────────────────────────────────────────────────
async function route() {
  const [path, query = ''] = location.hash.slice(1).split('?');
  const params = new URLSearchParams(query);
  const seg = path.split('/').filter(Boolean).map(decodeURIComponent);
  if (!state.repo) { view.replaceChildren(notice('Open ⚙ Settings, type the repository and your token.', true)); return; }
  try {
    if (!seg.length) await home();
    else if (seg[0] === 't' && (seg[1] === 'faq' || seg[1] === 'quiz')) location.hash = `#/${seg[1]}${seg[2] ? `?section=${enc(seg[2])}` : ''}`;   // an old link to a FAQ/quiz folder
    else if (seg[0] === 't' && seg[1] && seg[2]) await thread(seg[1], seg[2]);
    else if (seg[0] === 's' && seg[1]) await section(seg[1]);
    else if ((seg[0] === 'faq' || seg[0] === 'quiz') && params.get('file')) await learnFile(seg[0], params.get('file'));
    else if (seg[0] === 'faq' || seg[0] === 'quiz') await learn(seg[0], params.get('section') ?? '');
    else if (seg[0] === 'search') await search(params.get('q') ?? '');
    else await home();
  } catch (e) { view.replaceChildren(notice(e.message, true)); }
}

// ── Settings dialog ───────────────────────────────────────────────────────────
function openSettings(msg = '') {
  $('set-repo').value = state.repo; $('set-branch').value = state.branch;
  $('set-token').value = state.token; $('set-token').placeholder = state.locked ? '(an encrypted token is stored: type the passphrase and Save)' : 'ghp_…';
  $('set-pass').value = ''; $('set-remember').checked = true;
  $('set-api').value = state.searchApi.url; $('set-apitoken').value = '';
  $('set-msg').textContent = msg;
  $('dlg-set').showModal();
}
$('btn-settings').addEventListener('click', () => openSettings(state.locked ? 'Type the passphrase to unlock the stored token.' : ''));
$('set-close').addEventListener('click', () => $('dlg-set').close());
$('set-clear').addEventListener('click', () => {
  try { localStorage.removeItem(LS); } catch { /* nothing */ }
  state.token = ''; state.locked = null; state.searchApi = { url: '', token: '' }; state.sections = null; state.threads.clear(); state.repoMeta = null;
  $('set-msg').textContent = 'Stored settings forgotten.';
});
$('set-form').addEventListener('submit', waiting(async (e) => {
  e.preventDefault();
  const repo = $('set-repo').value.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/, '').replace(/\/+$/, '');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { $('set-msg').textContent = 'Use owner/repository, for example patchamama/ELO-Community.'; return; }
  const pass = $('set-pass').value;
  const remember = $('set-remember').checked;
  let token = $('set-token').value.trim();
  if (!token && state.locked) {
    if (!pass) { $('set-msg').textContent = 'The stored token is encrypted: type the passphrase.'; return; }
    try { token = await unseal(state.locked, pass); } catch { $('set-msg').textContent = 'The passphrase does not open the stored token.'; return; }
  }
  state.repo = repo; state.branch = $('set-branch').value.trim() || 'main'; state.token = token;
  state.searchApi = { url: $('set-api').value.trim().replace(/\/+$/, ''), token: $('set-apitoken').value.trim() && $('set-apitoken').value.trim() !== '' ? $('set-apitoken').value.trim() : state.searchApi.token };
  state.sections = null; state.threads.clear(); state.repoMeta = null; blobs.clear(); state.locked = null;
  if (remember) {
    const out = { repo: state.repo, branch: state.branch, searchApi: { url: state.searchApi.url } };
    try {
      if (token) out.token = pass ? { sealed: await seal(token, pass) } : { plain: token };
      if (state.searchApi.token) out.apiToken = pass ? { sealed: await seal(state.searchApi.token, pass) } : { plain: state.searchApi.token };
      localStorage.setItem(LS, JSON.stringify(out));
    } catch (err) { $('set-msg').textContent = `Could not store the settings: ${err.message}`; }
  }
  $('dlg-set').close();
  repoMeta().then((m) => say(`${state.repo} · ${m.private ? 'private' : 'public'} · ${m.branch}`)).catch(() => {});
  route();
}));

// ── Wiring ────────────────────────────────────────────────────────────────────
$('searchform').addEventListener('submit', (e) => { e.preventDefault(); const q = $('q').value.trim(); if (q) location.hash = `#/search?q=${enc(q)}`; });
$('btn-theme').addEventListener('click', () => {
  const dark = document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  const next = dark ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem(`${LS}-theme`, next); } catch { /* not remembered */ }
});
window.addEventListener('hashchange', route);

(async () => {
  $('ver').textContent = VERSION;
  await loadPrefs();
  try { const t = localStorage.getItem(`${LS}-theme`); if (t) document.documentElement.dataset.theme = t; } catch { /* follow the system */ }
  if (state.locked) { say(`${state.repo} · token locked — open ⚙ Settings`); view.replaceChildren(notice('The stored token is encrypted. Open ⚙ Settings, type the passphrase and press Save and connect.', true)); openSettings('Type the passphrase to unlock the stored token.'); return; }
  if (state.token) { repoMeta().then((m) => say(`${state.repo} · ${m.private ? 'private' : 'public'} · ${m.branch}`)).catch(() => {}); route(); }
  else { say(`${state.repo} · not connected`); }
})();
