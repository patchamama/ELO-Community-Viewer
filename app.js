'use strict';
/* ELO Community Viewer v0.1 — a static page over a GitHub repository of Markdown.
   Everything is read through the GitHub API with your token. The token is kept only in this browser, in
   localStorage, encrypted with a passphrase when you give one. */
const VERSION = 'v0.2';
const GH = 'https://api.github.com';
const DEFAULT_REPO = 'patchamama/ELO-Community';
const SPECIAL = new Set(['faq', 'quiz']);                      // folders that are not article sections
const $ = (id) => document.getElementById(id);
const view = $('view');
const V = window.CommunityViewer;
const enc = encodeURIComponent;
const LIMIT = 100;

const state = { repo: DEFAULT_REPO, branch: 'main', token: '', searchApi: { url: '', token: '' }, sections: null, sectionCounts: new Map(), threads: new Map(), repoMeta: null, locked: null, lockedApi: null, openMode: 'inline', lang: 'de', docCache: new Map() };
const LS = 'elo-viewer';
const OPEN_KEY = `${LS}-open`;
const OPEN_MODES = ['inline', 'modal', 'full'];
const readOpenMode = () => { try { const v = localStorage.getItem(OPEN_KEY); if (OPEN_MODES.includes(v)) return v; } catch { /* storage blocked */ } return 'inline'; };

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

const readStored = () => { try { return JSON.parse(localStorage.getItem(LS) ?? '{}'); } catch { return {}; } };
async function loadPrefs() {
  const s = readStored();
  if (s.repo) state.repo = s.repo;
  if (s.branch) state.branch = s.branch;
  if (s.searchApi?.url) state.searchApi.url = s.searchApi.url;
  if (s.token?.plain) state.token = s.token.plain;
  else if (s.token?.sealed) state.locked = s.token.sealed;
  if (s.apiToken?.plain) state.searchApi.token = s.apiToken.plain;
  else if (s.apiToken?.sealed) state.lockedApi = s.apiToken.sealed;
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
/** Number of threads (folders) of a section, cached after the first look. */
async function sectionThreadCount(sec) {
  if (state.sectionCounts.has(sec.folder)) return state.sectionCounts.get(sec.folder);
  const count = (await subTree(sec.sha)).filter((e) => e.type === 'tree').length;
  state.sectionCounts.set(sec.folder, count);
  return count;
}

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
    if (lang) {
      pre.dataset.lang = lang;
      if (V?.highlight) code.innerHTML = V.highlight(t, lang);
    }
    addCopyButton(pre, t);
  }
  return box;
}

/** Wraps a code block and adds a button that copies its text to the clipboard. */
function addCopyButton(pre, text) {
  const wrap = document.createElement('div');
  wrap.className = 'codewrap';
  pre.before(wrap);
  wrap.append(pre);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'copycode';
  btn.textContent = 'Copy';
  btn.title = 'Copy the code to the clipboard';
  btn.setAttribute('aria-label', 'Copy code to the clipboard');
  btn.addEventListener('click', async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; }
    catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.append(ta); ta.select(); ok = document.execCommand('copy'); ta.remove();
      } catch { ok = false; }
    }
    btn.textContent = ok ? 'Copied' : 'Copy failed';
    btn.classList.toggle('copied', ok);
    clearTimeout(btn._copyTimer);
    btn._copyTimer = setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('copied'); }, 1500);
  });
  wrap.append(btn);
}

/** Rendered / Markdown tabs for a file: the rendered box and its raw source. */
function sourceTabs(renderedBox, raw) {
  const tabs = el('div', { class: 'tabs', role: 'tablist' });
  const source = el('pre', { class: 'source', hidden: true }, el('code', { text: raw }));
  const mk = (label, target, active) => {
    const b = el('button', { type: 'button', role: 'tab', 'aria-selected': String(active), text: label });
    b.addEventListener('click', () => {
      for (const x of tabs.querySelectorAll('button')) x.setAttribute('aria-selected', String(x === b));
      renderedBox.hidden = target !== renderedBox;
      source.hidden = target !== source;
    });
    return b;
  };
  tabs.append(mk('Rendered', renderedBox, true), mk('Markdown', source, false));
  return el('div', { class: 'sourcebox' }, tabs, el('div', { class: 'tabpanel' }, renderedBox, source));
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
      el('div', { class: 'grid' }, list.map((s) => {
        const count = el('div', { class: 'muted', text: '… threads' });
        sectionThreadCount(s).then((n) => { count.textContent = `${n} thread${n === 1 ? '' : 's'}`; }, () => { count.textContent = 'threads unavailable'; });
        return el('a', { class: 'card', href: `#/s/${enc(s.folder)}` }, el('h3', { text: s.folder }), count, ghLink(s.folder, 'tree'));
      })));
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
      list.replaceChildren(...(rows.length ? rows.map((t) => {
        const row = el('div', { class: 'row-thread' });
        const title = itemTitleControl(threadItem(t), () => {
          const wrap = el('div', { class: 'thread-expand' });
          const body = el('div', { class: 'expandbody' });
          wrap.append(body);
          row.after(wrap);
          return { wrap, body };
        });
        row.append(
          el('div', {}, title),
          el('div', { class: 'row-tags' }, ghLink(`${t.sectionFolder}/${t.dir}/thread.md`, 'blob'), el('span', { class: 'badge', text: t.dir.split('-')[0] })));
        return row;
      }) : [notice('Nothing matches.')]));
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
      sourceTabs(box, raw),
      el('div', { class: 'tools' }, el('a', { href: `#/s/${enc(sectionFolder)}`, text: '← back to the section' }), el('a', { href: `#/faq?section=${enc(sectionFolder)}`, text: 'FAQs of this section →' })));
    say(meta.title || dir);
  } catch (e) {
    view.replaceChildren(notice(e.message, true));
  }
}

// ── FAQs and Quiz: the same folder shape (faq/<section>/*.md, quiz/<section>/*.md) ────────────
const LANGS = { de: 'Deutsch', en: 'English', es: 'Español', fr: 'Français', it: 'Italiano', pt: 'Português', nl: 'Nederlands', pl: 'Polski', cs: 'Čeština', tr: 'Türkçe' };
const LANG_KEY = `${LS}-lang`;
const readLang = () => { try { const v = localStorage.getItem(LANG_KEY); if (v && Object.prototype.hasOwnProperty.call(LANGS, v)) return v; } catch { /* storage blocked */ } return 'de'; };
const mdUnescape = (t) => String(t).replace(/\\([\\`*_{}\[\]()#+!|<>~.-])/g, '$1');
async function ghRaw(path) { return gh(`${contents(path)}`, { raw: true }); }
async function cached(key, run) { if (state.docCache.has(key)) return state.docCache.get(key); const v = await run(); state.docCache.set(key, v); return v; }
const dirBlobs = async (sha) => (await subTree(sha)).filter((e) => e.type === 'blob');
const isLearnFile = (name) => /\.md$/i.test(name) && !/^README\.md$/i.test(name) && !/^lang-[a-z]{2}\.md$/i.test(name);

/** Rows of the published `lang-<code>.md` list of a FAQ section: [{ file, title }]. */
async function faqLangRows(sectionFolder, lang) {
  const text = await ghRaw(`faq/${sectionFolder}/lang-${lang}.md`);
  const rows = [];
  for (const line of text.split('\n')) {
    const m = /^\|\s*\[((?:[^\]\\]|\\.)+)\]\(([^)]+\.md)\)/.exec(line);
    if (!m) continue;
    const file = decodeURIComponent(m[2]);
    if (!/^[^/]+\.md$/.test(file)) continue;
    rows.push({ file, title: mdUnescape(m[1]) });
  }
  return rows;
}

/** FAQs of a section in the chosen language: the published per-language list, or the files as a fallback. */
async function faqEntries(sectionFolder, lang, dir) {
  return cached(`faq:${sectionFolder}:${lang}`, async () => {
    try { return { items: await faqLangRows(sectionFolder, lang), fallback: false }; } catch { /* no per-language list: read the tree */ }
    const files = (await dirBlobs(dir.sha)).filter((e) => isLearnFile(e.path));
    const items = [];
    for (const f of files) {
      const lm = /\.([a-z]{2})\.md$/.exec(f.path);
      const fileLang = lm ? lm[1] : (lang === 'de' ? 'de' : null);
      if (fileLang !== lang) continue;
      items.push({ file: f.path, title: displayName(f.path) });
    }
    return { items, fallback: true };
  });
}

/** Quiz files of a section in the chosen language: a translation, or the original when it is in that language. */
async function quizEntries(sectionFolder, lang, dir) {
  return cached(`quiz:${sectionFolder}:${lang}`, async () => {
    const files = (await dirBlobs(dir.sha)).filter((e) => isLearnFile(e.path)).map((e) => e.path);
    const present = new Set(files);
    const bases = files.filter((f) => !/\.[a-z]{2}\.md$/.test(f)).map((f) => f.replace(/\.md$/, ''));
    let faqLangSet = null;
    try { faqLangSet = new Set((await faqLangRows(sectionFolder, lang)).map((x) => x.file)); } catch { /* no FAQ list: the original counts as German */ }
    const items = [];
    for (const base of bases) {
      const translated = `${base}.${lang}.md`;
      if (present.has(translated)) { items.push({ file: translated, title: displayName(`${base}.md`) }); continue; }
      const original = `${base}.md`;
      const isLang = faqLangSet ? faqLangSet.has(original) : lang === 'de';
      if (isLang && present.has(original)) items.push({ file: original, title: displayName(original) });
    }
    return { items };
  });
}

async function dataDir(names) {
  const tree = await rootTree();
  return tree.find((e) => e.type === 'tree' && names.includes(e.path)) ?? null;
}
async function learn(kind, sectionFolder) {
  const label = kind === 'faq' ? 'FAQs' : 'Quiz';
  const lang = state.lang; const langName = LANGS[lang] ?? lang;
  const entriesOf = kind === 'faq' ? faqEntries : quizEntries;
  view.replaceChildren(el('h1', { text: label }), loading(`Looking for the ${label} in the repository…`));
  try {
    const found = await dataDir([kind, `.${kind}`]);
    if (!found) { view.replaceChildren(el('h1', { text: label }), notice(`This repository has no ${kind}/ folder.`), el('div', { class: 'tools' }, el('a', { href: '#/', text: '← All sections' }))); return; }
    const sub = await subTree(found.sha);
    const dirs = sub.filter((e) => e.type === 'tree');
    if (!sectionFolder) {
      const cards = dirs.map((d) => {
        const count = el('div', { class: 'muted', text: '… files' });
        entriesOf(d.path, lang, { path: d.path, sha: d.sha }).then((r) => {
          const n = r.items.length;
          count.textContent = n ? `${n} in ${langName}` : `none in ${langName}`;
        }, () => { count.textContent = 'files unavailable'; });
        return el('a', { class: 'card', href: `#/${kind}?section=${enc(d.path)}` }, el('h3', { text: d.path }), count, ghLink(`${found.path}/${d.path}`, 'tree'));
      });
      view.replaceChildren(el('h1', {}, label, ghLink(found.path, 'tree')),
        el('p', { class: 'muted', text: `${dirs.length} sections in ${found.path}/ · showing ${langName} (${lang})` }),
        el('div', { class: 'grid' }, cards));
      say(`${label} · ${dirs.length} sections · ${lang}`);
      return;
    }
    const dir = dirs.find((d) => d.path === sectionFolder);
    if (!dir) { view.replaceChildren(el('h1', { text: label }), notice(`There is no ${kind} for “${sectionFolder}”.`), el('div', { class: 'tools' }, el('a', { href: `#/${kind}`, text: `← ${label}` }))); return; }
    const { items } = await entriesOf(sectionFolder, lang, dir);
    const list = el('div', { class: 'card', style: 'padding:0' });
    if (!items.length) list.append(notice(`No ${label} in ${langName} for “${sectionFolder}”. Change the language in ⚙ Settings.`));
    for (const it of items) {
      const path = `${kind}/${sectionFolder}/${it.file}`;
      const row = el('div', { class: 'row-thread' });
      const item = docItem(kind, path, it.title);
      const title = itemTitleControl(item, () => {
        const wrap = el('div', { class: 'thread-expand' });
        const body = el('div', { class: 'expandbody' });
        wrap.append(body);
        row.after(wrap);
        return { wrap, body };
      });
      row.append(el('div', {}, title), el('div', { class: 'row-tags' }, el('span', { class: 'badge', text: lang }), ghLink(path, 'blob')));
      list.append(row);
    }
    view.replaceChildren(
      el('div', { class: 'crumbs' }, el('a', { href: `#/${kind}`, text: label }), ` › ${sectionFolder}`),
      el('h1', {}, `${label} of ${sectionFolder}`, ghLink(`${found.path}/${dir.path}`, 'tree')),
      el('p', { class: 'muted', text: `${items.length} in ${langName} (${lang})` }),
      list,
      el('div', { class: 'tools' }, el('a', { href: `#/s/${enc(sectionFolder)}`, text: '← threads of this section' })));
    say(`${label} · ${sectionFolder} · ${items.length} · ${lang}`);
  } catch (e) { view.replaceChildren(el('h1', { text: label }), notice(e.message, true)); }
}

const displayName = (file) => file.replace(/\.md$/, '').replace(/^\d+-(\d+-)?/, '').replace(/-/g, ' ').trim();
const cleanDoc = (body) => body.replace(/^\s*<!--\s*nav\s*-->[\s\S]*?<!--\s*\/nav\s*-->\s*/, '').replace(/^\s*#\s+.*\n/, '');

/** A FAQ or quiz file as an openable item (inline, modal or full page). */
const docItem = (kind, path, title) => {
  const item = {
    kind, path, title,
    href: `#/${kind}?file=${enc(path)}`,
    fill: (target, withActions) => fillDoc(target, item, withActions),
    modal: () => openDocModal(item),
  };
  return item;
};

/** Renders a FAQ or quiz file into a target element; returns its title, or null when it failed. */
async function fillDoc(target, item, withActions = false) {
  target.replaceChildren(loading(`Loading the ${item.kind === 'faq' ? 'FAQ' : 'quiz'}…`));
  try {
    const raw = await ghRaw(item.path);
    const { meta, body } = frontMatter(raw);
    const heading = /^#\s+(.+)$/m.exec(body.replace(/^\s*<!--\s*nav\s*-->[\s\S]*?<!--\s*\/nav\s*-->\s*/, ''))?.[1] ?? '';
    const title = meta.question || heading.replace(/^Quiz\s+[—-]\s+/i, '').trim() || item.title || displayName(item.path);
    const base = item.path.split('/').slice(0, -1).join('/');
    const box = mdBox(cleanDoc(body), base);
    await resolveImages(box, base);
    target.replaceChildren(...(withActions ? [itemActions(item), box] : [box]));
    return title;
  } catch (e) { target.replaceChildren(notice(e.message, true)); return null; }
}

/** Opens a FAQ or quiz file in the maximizable window. */
async function openDocModal(item) {
  return openWindow({
    title: item.title,
    ghPath: item.path,
    load: async (body) => {
      const title = await fillDoc(body, item, false);
      if (title) $('dlg-thread-title').textContent = title;
    },
  });
}

async function learnFile(kind, path) {
  const label = kind === 'faq' ? 'FAQ' : 'Quiz';
  view.replaceChildren(loading(`Loading the ${label}…`));
  try {
    const raw = await ghRaw(path);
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
      meta.language || meta.tags || meta.generated || meta.model ? el('div', { class: 'muted', text: [meta.language, meta.tags, meta.generated, meta.model].filter(Boolean).join(' · ') }) : null,
      sourceTabs(box, raw),
      el('div', { class: 'tools' }, el('a', { href: `#/${kind}?section=${enc(sectionFolder)}`, text: '← back to the list' }),
        sectionFolder ? el('a', { href: `#/s/${enc(sectionFolder)}`, text: 'threads of this section →' }) : null));
    say(title);
  } catch (e) { view.replaceChildren(notice(e.message, true)); }
}

// ── Search ────────────────────────────────────────────────────────────────────
async function searchApiSearch(a, q, k = 20) {
  if (!a.url) throw new Error('No search API is set.');
  const h = { 'content-type': 'application/json', ...(a.token ? { authorization: `Bearer ${a.token}` } : {}) };
  let found = null;
  try { const r = await fetch(`${a.url}/api/retrieve`, { method: 'POST', headers: h, body: JSON.stringify({ queries: [q], k, source: 'community' }) }); if (r.ok) { const j = await r.json(); found = Array.isArray(j.results) ? j.results : null; } } catch { /* try Elasticsearch below */ }
  if (!found) {
    const r = await fetch(`${a.url}/_search`, { method: 'POST', headers: h, body: JSON.stringify({ size: k, query: { query_string: { query: q } } }) }).catch((e) => { throw new Error(`The search API could not be reached: ${e.message}`); });
    if (!r.ok) throw new Error(`The search API answered HTTP ${r.status}.`);
    const j = await r.json();
    found = (j.hits?.hits ?? []).map((x) => { const s = x._source ?? {}; return { path: s.path ?? s.file ?? s.metadata?.path ?? x._id, content: s.content ?? s.text ?? '' }; });
  }
  return found;
}

async function fullText(q) {
  const found = await searchApiSearch(state.searchApi, q, 20);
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

/** Toolbar above content opened below its title: new tab (full article) and the maximizable window. */
function itemActions(item) {
  return el('div', { class: 'thread-actions' },
    el('a', { href: item.href, target: '_blank', rel: 'noopener noreferrer', text: 'Open in new tab ↘', title: 'Open in a new tab as the full article' }),
    el('button', { type: 'button', class: 'openmodal', text: 'Open in window', title: 'Open in a window you can maximize', onclick: () => item.modal() }));
}

const threadItem = (h) => ({
  title: h.title,
  href: `#/t/${enc(h.sectionFolder)}/${enc(h.dir)}`,
  ghPath: `${h.sectionFolder}/${h.dir}/thread.md`,
  fill: (target, withActions) => fillThread(target, h, withActions),
  modal: () => openThreadModal(h),
});

/** Renders a thread's markdown into a target element; true when it worked. withActions adds the open-in-tab/window bar. */
async function fillThread(target, h, withActions = false) {
  target.replaceChildren(loading('Loading the thread…'));
  try {
    const raw = await threadMd(h.sectionFolder, h.dir);
    const { body } = frontMatter(raw);
    const path = `${h.sectionFolder}/${h.dir}`;
    const box = mdBox(body.replace(/^## Replies \(\d+\)\s*$/m, ''), path);
    await resolveImages(box, path);
    target.replaceChildren(...(withActions ? [itemActions(threadItem(h)), box] : [box]));
    return true;
  } catch (e) { target.replaceChildren(notice(e.message, true)); return false; }
}

/** Opens the article window; the dialog can be maximized and restored. */
function openWindow({ title, ghPath, load }) {
  const dlg = $('dlg-thread');
  $('dlg-thread-title').textContent = title;
  $('dlg-thread-gh').href = ghUrl(ghPath, 'blob');
  dlg.classList.remove('maximized'); $('dlg-thread-max').textContent = 'Maximize';
  if (!dlg.open) dlg.showModal();
  return load($('dlg-thread-body'));
}

/** Opens a thread in the maximizable window. */
async function openThreadModal(h) {
  return openWindow({ title: h.title, ghPath: `${h.sectionFolder}/${h.dir}/thread.md`, load: (body) => fillThread(body, h, false) });
}

/** Title button that expands the item below the row; makePanel returns { wrap, body } and inserts wrap. */
function inlineTitleControl(item, makePanel) {
  const btn = el('button', { type: 'button', class: 'titlelink', 'aria-expanded': 'false', text: item.title });
  let panel = null; let body = null; let loaded = false; let busy = false;
  btn.addEventListener('click', async () => {
    if (panel && !panel.hidden) { panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); return; }
    if (!panel) { const made = makePanel(); panel = made.wrap; body = made.body; }
    panel.hidden = false; btn.setAttribute('aria-expanded', 'true');
    if (loaded || busy) return;
    busy = true;
    loaded = Boolean(await item.fill(body, true));
    busy = false;
  });
  return btn;
}

/** Title of a thread or FAQ/quiz file: inline toggle, modal opener or plain link, per the settings choice. */
function itemTitleControl(item, makePanel) {
  if (state.openMode === 'inline') return inlineTitleControl(item, makePanel);
  if (state.openMode === 'modal') return el('button', { type: 'button', class: 'titlelink', text: item.title, onclick: () => item.modal() });
  return el('a', { href: item.href, text: item.title });
}

/** Case- and accent-insensitive text of a title or query. */
const foldText = (text) => String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/** exact: the title contains the whole query as typed; words: every word appears, in any order. */
function titleMatches(title, q, mode) {
  const t = foldText(title);
  const needle = foldText(q).trim();
  if (!needle) return false;
  if (mode === 'words') return needle.split(/\s+/).every((w) => t.includes(w));
  return t.includes(needle);
}

/** One result row: title (inline toggle, modal opener or article link), GitHub link and section. */
function resultRow(h) {
  const titleCell = el('td', {});
  const row = el('tr', {});
  const title = itemTitleControl(threadItem(h), () => {
    const wrap = el('tr', { class: 'expandrow' });
    const body = el('td', { colspan: '3', class: 'expandcell' });
    wrap.append(body);
    row.after(wrap);
    return { wrap, body };
  });
  titleCell.append(title);
  if (h.excerpt) titleCell.append(el('div', { class: 'muted', text: h.excerpt }));
  row.append(
    titleCell,
    el('td', {}, ghLink(`${h.sectionFolder}/${h.dir}/thread.md`, 'blob')),
    el('td', {}, el('span', { class: 'badge', text: h.sectionFolder })));
  return row;
}

/** Results as a three-column table: Title, GitHub link and section. */
function resultsTable(hits) {
  if (!hits.length) return notice('Nothing found.');
  return el('table', { class: 'results' },
    el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: 'Title' }), el('th', { scope: 'col', text: 'GitHub' }), el('th', { scope: 'col', text: 'Section' }))),
    el('tbody', {}, ...hits.map(resultRow)));
}

async function search(q, mode = 'exact') {
  const m = mode === 'words' ? 'words' : 'exact';
  view.replaceChildren(el('h1', { text: `Search “${q}”` }));
  const input = el('input', { type: 'search', value: q, placeholder: 'Search by title…', 'aria-label': 'Search by title', autocomplete: 'off' });
  const select = el('select', { 'aria-label': 'Title search mode' },
    el('option', { value: 'exact', text: 'Exact phrase', selected: m === 'exact' }),
    el('option', { value: 'words', text: 'All words (any order)', selected: m === 'words' }));
  const form = el('form', { class: 'tools' }, input, select, el('button', { type: 'submit', class: 'primary', text: 'Search' }));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const nq = input.value.trim(); if (!nq) return;
    location.hash = `#/search?q=${enc(nq)}&mode=${enc(select.value)}`;
  });
  select.addEventListener('change', () => {
    const nq = input.value.trim(); if (!nq) return;
    location.hash = `#/search?q=${enc(nq)}&mode=${enc(select.value)}`;
  });
  view.append(form);
  const byName = el('div'); const byText = el('div');
  view.append(el('h2', { text: 'By title' }), byName, el('h2', { text: 'Full text' }), byText);
  await attempt(byName, async () => {
    const all = [];
    for (const s of await sections()) { try { all.push(...(await threads(s.folder))); } catch { /* a folder that cannot be listed is skipped */ } }
    say(`${all.length} threads listed for the title search`);
    byName.replaceChildren(resultsTable(all.filter((t) => titleMatches(t.title, q, m)).slice(0, LIMIT)));
  });
  await attempt(byText, async () => {
    const { private: isPrivate } = await repoMeta();
    if (state.searchApi.url) { byText.replaceChildren(resultsTable(await fullText(q))); return; }
    if (!isPrivate) { byText.replaceChildren(el('p', { class: 'muted', text: 'Searched by GitHub code search in this public repository.' }), resultsTable(await codeSearch(q))); return; }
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
    else if (seg[0] === 'search') await search(params.get('q') ?? '', params.get('mode') ?? 'exact');
    else await home();
  } catch (e) { view.replaceChildren(notice(e.message, true)); }
}

// ── Settings dialog ───────────────────────────────────────────────────────────
const normalizeRepo = (raw) => String(raw ?? '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/, '').replace(/\/+$/, '');
const hasLocked = () => Boolean(state.locked || state.lockedApi);
const showLocked = () => { $('set-locked').hidden = !hasLocked(); };

/** Decrypts the sealed credentials kept in localStorage, both the GitHub token and the search API token. */
async function unsealStored(pass) {
  if (!pass) throw new Error('Type the passphrase to decrypt the stored credentials.');
  const out = {};
  try {
    if (state.locked) out.token = await unseal(state.locked, pass);
    if (state.lockedApi) out.apiToken = await unseal(state.lockedApi, pass);
  } catch { throw new Error('The passphrase does not open the stored credentials.'); }
  return out;
}

/** Restores the GitHub token, the search API token and the stored repository settings into the form. */
async function decryptStored() {
  if (!hasLocked()) { $('set-msg').textContent = 'There are no encrypted credentials in this browser.'; return; }
  let opened;
  try { opened = await unsealStored($('set-pass').value); } catch (e) { $('set-msg').textContent = e.message; return; }
  const stored = readStored();
  const restored = [];
  if (stored.repo) { state.repo = stored.repo; $('set-repo').value = stored.repo; restored.push('repository'); }
  if (stored.branch) { state.branch = stored.branch; $('set-branch').value = stored.branch; restored.push('branch'); }
  if (stored.searchApi?.url) { state.searchApi.url = stored.searchApi.url; $('set-api').value = stored.searchApi.url; restored.push('search API address'); }
  if (opened.token) { state.token = opened.token; $('set-token').value = opened.token; restored.push('GitHub token'); }
  if (opened.apiToken) { state.searchApi.token = opened.apiToken; $('set-apitoken').value = opened.apiToken; restored.push('search API token'); }
  $('set-token').placeholder = 'ghp_…';
  $('set-msg').textContent = restored.length ? `Credentials decrypted from this browser: ${restored.join(', ')}. Press Save and connect to use them.` : 'The stored credentials held no parameters.';
}

function openSettings(msg = '') {
  $('set-repo').value = state.repo; $('set-branch').value = state.branch;
  $('set-token').value = state.token; $('set-token').placeholder = state.locked ? '(an encrypted token is stored: type the passphrase and decrypt)' : 'ghp_…';
  $('set-pass').value = ''; $('set-remember').checked = true;
  $('set-api').value = state.searchApi.url; $('set-apitoken').value = ''; $('set-apitoken').placeholder = state.lockedApi ? '(an encrypted token is stored)' : '';
  $('set-open-mode').value = state.openMode;
  $('set-lang').value = state.lang;
  showLocked();
  $('set-msg').textContent = msg;
  $('dlg-set').showModal();
}
$('btn-settings').addEventListener('click', () => openSettings(state.locked ? 'Type the passphrase to unlock the stored token.' : (state.lockedApi ? 'Type the passphrase to unlock the stored search API token.' : '')));
$('set-close').addEventListener('click', () => $('dlg-set').close());
$('set-open-mode').addEventListener('change', () => {
  const v = $('set-open-mode').value;
  state.openMode = OPEN_MODES.includes(v) ? v : 'inline';
  try { localStorage.setItem(OPEN_KEY, state.openMode); } catch { /* not remembered */ }
});
$('set-lang').addEventListener('change', () => {
  const v = $('set-lang').value;
  state.lang = Object.prototype.hasOwnProperty.call(LANGS, v) ? v : 'de';
  try { localStorage.setItem(LANG_KEY, state.lang); } catch { /* not remembered */ }
  const h = location.hash || '';
  if (h.startsWith('#/faq') || h.startsWith('#/quiz')) route();
});
$('dlg-thread-close').addEventListener('click', () => $('dlg-thread').close());
$('dlg-thread-max').addEventListener('click', () => {
  const on = $('dlg-thread').classList.toggle('maximized');
  $('dlg-thread-max').textContent = on ? 'Restore' : 'Maximize';
});
$('set-decrypt').addEventListener('click', waiting(decryptStored));
$('set-test-token').addEventListener('click', waiting(async () => {
  $('set-msg').textContent = 'Testing the GitHub token…';
  try {
    const repo = normalizeRepo($('set-repo').value);
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('Use owner/repository, for example patchamama/ELO-Community.');
    let token = $('set-token').value.trim();
    if (!token && state.locked) {
      const opened = await unsealStored($('set-pass').value);
      token = opened.token ?? '';
      if (token) { state.token = token; $('set-token').value = token; $('set-token').placeholder = 'ghp_…'; }
    }
    if (!token) throw new Error('Type the GitHub token first.');
    let res;
    try { res = await fetch(`${GH}/repos/${repo}`, { headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', authorization: `Bearer ${token}` } }); }
    catch (e) { throw new Error(`GitHub could not be reached: ${e.message}`); }
    if (res.status === 401) throw new Error('The token was refused (401). Check it, and that it may read the repository.');
    if (res.status === 403) throw new Error('GitHub refused the request (403). Does the token have the repo scope?');
    if (res.status === 404) throw new Error('Not found (404): the repository does not exist, or the token cannot read it.');
    if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status}.`);
    const j = await res.json();
    $('set-msg').textContent = `Token works: ${j.full_name ?? repo} (${j.private ? 'private' : 'public'}, branch ${j.default_branch ?? 'main'}).`;
  } catch (e) { $('set-msg').textContent = `Failed: ${e.message}`; }
}));
$('set-test-api').addEventListener('click', waiting(async () => {
  $('set-msg').textContent = 'Testing the search API…';
  try {
    const url = $('set-api').value.trim().replace(/\/+$/, '');
    if (!url) throw new Error('Type the search API address first.');
    let token = $('set-apitoken').value.trim() || state.searchApi.token;
    if (!token && state.lockedApi) {
      const opened = await unsealStored($('set-pass').value);
      token = opened.apiToken ?? '';
      if (token) { state.searchApi.token = token; $('set-apitoken').value = token; $('set-apitoken').placeholder = ''; }
    }
    const hits = await searchApiSearch({ url, token }, 'ELO', 3);
    const sample = hits.slice(0, 3).map((h) => String(h.path ?? '').split('/').filter(Boolean).slice(-2, -1)[0] ?? '').filter(Boolean);
    $('set-msg').textContent = `Search API works: ${hits.length} passage${hits.length === 1 ? '' : 's'}${sample.length ? ` (${sample.join(', ')})` : ''}.`;
  } catch (e) { $('set-msg').textContent = `Failed: ${e.message}`; }
}));
$('set-clear').addEventListener('click', () => {
  try { localStorage.removeItem(LS); } catch { /* nothing */ }
  state.token = ''; state.locked = null; state.lockedApi = null; state.searchApi = { url: '', token: '' }; state.sections = null; state.sectionCounts.clear(); state.threads.clear(); state.docCache.clear(); state.repoMeta = null;
  showLocked();
  $('set-msg').textContent = 'Stored settings forgotten.';
});
$('set-form').addEventListener('submit', waiting(async (e) => {
  e.preventDefault();
  const repo = normalizeRepo($('set-repo').value);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { $('set-msg').textContent = 'Use owner/repository, for example patchamama/ELO-Community.'; return; }
  const pass = $('set-pass').value;
  const remember = $('set-remember').checked;
  let token = $('set-token').value.trim();
  let apiToken = $('set-apitoken').value.trim();
  if ((!token && state.locked) || (!apiToken && state.lockedApi)) {
    let opened;
    try { opened = await unsealStored(pass); } catch (err) { $('set-msg').textContent = err.message; return; }
    if (!token && opened.token) token = opened.token;
    if (!apiToken && opened.apiToken) apiToken = opened.apiToken;
  }
  state.repo = repo; state.branch = $('set-branch').value.trim() || 'main'; state.token = token;
  state.searchApi = { url: $('set-api').value.trim().replace(/\/+$/, ''), token: apiToken || state.searchApi.token };
  state.sections = null; state.sectionCounts.clear(); state.threads.clear(); state.docCache.clear(); state.repoMeta = null; blobs.clear(); state.locked = null; state.lockedApi = null;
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
  state.openMode = readOpenMode();
  state.lang = readLang();
  try { const t = localStorage.getItem(`${LS}-theme`); if (t) document.documentElement.dataset.theme = t; } catch { /* follow the system */ }
  if (state.locked) { say(`${state.repo} · token locked — open ⚙ Settings`); view.replaceChildren(notice('The stored token is encrypted. Open ⚙ Settings, type the passphrase and press Decrypt stored credentials.', true)); openSettings('Type the passphrase and press Decrypt stored credentials.'); return; }
  if (state.token) { repoMeta().then((m) => say(`${state.repo} · ${m.private ? 'private' : 'public'} · ${m.branch}`)).catch(() => {}); route(); }
  else { say(`${state.repo} · not connected`); }
})();
