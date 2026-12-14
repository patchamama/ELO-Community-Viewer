/* Helpers of the document viewer: colouring, search-word marks and field → value tables.
   Works in the browser (window.CommunityViewer) and in Node (require). Nothing here builds markup from untrusted
   text without escaping it first. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.CommunityViewer = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const fold1 = (c) => { const f = c.normalize('NFD').charAt(0).toLowerCase(); return f.length === 1 ? f : c; };    // one character in, one out
  const fold = (s) => Array.from(String(s), (c) => (c.length === 1 ? fold1(c) : c)).join('');

  function termRegex(terms) {
    const parts = (terms || []).map((t) => fold(String(t)).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '\\p{L}*').replace(/\?/g, '\\p{L}')).filter((t) => t.length > 0);
    return parts.length ? new RegExp(parts.join('|'), 'gu') : null;
  }

  /** Escaped text with the search words in <mark>, ignoring case and accents. */
  function markText(text, terms) {
    const re = termRegex(terms);
    if (!re) return esc(text);
    const folded = fold(text); let out = ''; let at = 0; let m;
    while ((m = re.exec(folded))) {
      if (m[0] === '') { re.lastIndex += 1; continue; }
      out += esc(text.slice(at, m.index)) + '<mark>' + esc(text.slice(m.index, m.index + m[0].length)) + '</mark>';
      at = m.index + m[0].length;
    }
    return out + esc(text.slice(at));
  }

  const JS_KW = 'const|let|var|function|return|if|else|for|while|class|new|import|export|from|async|await|try|catch|throw|switch|case|break|continue|typeof|true|false|null|undefined|this';
  const RULES = {
    json: [['hl-key', /"(?:\\.|[^"\\])*"(?=\s*:)/y], ['hl-str', /"(?:\\.|[^"\\])*"/y], ['hl-num', /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y], ['hl-kw', /\b(?:true|false|null)\b/y]],
    css: [['hl-com', /\/\*[\s\S]*?\*\//y], ['hl-str', /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/y], ['hl-key', /[\w-]+(?=\s*:)/y], ['hl-num', /#[0-9a-fA-F]{3,8}\b|-?\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|s|ms)?/y], ['hl-kw', /@[\w-]+/y]],
    js: [['hl-com', /\/\/[^\n]*|\/\*[\s\S]*?\*\//y], ['hl-str', /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/y], ['hl-kw', new RegExp(`\\b(?:${JS_KW})\\b`, 'y')], ['hl-num', /\b\d+(?:\.\d+)?\b/y]],
    md: [['hl-kw', /^#{1,6}[^\n]*/my], ['hl-str', /`[^`\n]+`/y], ['hl-com', /^>[^\n]*/my]],
  };
  const STR = /"""[\s\S]*?"""|\'\'\'[\s\S]*?\'\'\'|"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\'/y;
  RULES.python = [['hl-com', /#[^\n]*/y], ['hl-str', STR], ['hl-kw', /\b(?:def|class|import|from|return|if|elif|else|for|while|in|not|and|or|is|None|True|False|try|except|finally|with|as|lambda|pass|raise|yield|print|self)\b/y], ['hl-num', /\b\d+(?:\.\d+)?\b/y]];
  RULES.bash = [['hl-com', /(?:^|\s)#[^\n]*/y], ['hl-str', STR], ['hl-key', /\$\{[^}]+\}|\$\w+/y], ['hl-kw', /\b(?:if|then|fi|else|elif|for|do|done|while|case|esac|function|export|sudo|echo|cd|git|npm|docker|curl)\b/y], ['hl-num', /\b\d+\b/y]];
  RULES.powershell = [['hl-com', /#[^\n]*/y], ['hl-str', STR], ['hl-key', /\$[\w:]+/y], ['hl-kw', /\b(?:Get|Set|New|Remove|Invoke|Import|Start|Stop|Restart|Add|Test|Write|Select|Where|ForEach)-\w+|\b(?:if|else|elseif|foreach|function|param|return|switch|try|catch)\b/y], ['hl-num', /\b\d+\b/y]];
  RULES.sql = [['hl-com', /--[^\n]*|\/\*[\s\S]*?\*\//y], ['hl-str', /\'(?:\'\'|[^\'])*\'/y], ['hl-kw', /\b(?:select|from|where|and|or|not|insert|into|values|update|set|delete|create|alter|drop|table|join|left|right|inner|outer|on|group|by|order|having|limit|as|null|like|in|is|distinct|union)\b/iy], ['hl-num', /\b\d+(?:\.\d+)?\b/y]];
  RULES.ini = [['hl-com', /^[;#][^\n]*/my], ['hl-kw', /^\[[^\]\n]+\]/my], ['hl-key', /^[\w.\- ]+(?==)/my], ['hl-num', /\b\d+(?:\.\d+)*\b/y]];
  RULES.log = [['hl-num', /\d{1,4}[-:]\d{2}[-:]\d{2}[T :.,\d]*/y], ['hl-kw', /\b(?:ERROR|FATAL|SEVERE)\b/y], ['hl-attr', /\b(?:WARN|WARNING)\b/y], ['hl-key', /\b(?:INFO|DEBUG|TRACE)\b/y]];
  RULES.javascript = RULES.js;
  RULES.java = [['hl-com', /\/\/[^\n]*|\/\*[\s\S]*?\*\//y], ['hl-str', /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/y], ['hl-attr', /@\w+/y], ['hl-kw', /\b(?:abstract|assert|boolean|break|byte|case|catch|char|class|continue|default|do|double|else|enum|extends|final|finally|float|for|goto|if|implements|import|instanceof|int|interface|long|native|new|package|private|protected|public|return|short|static|strictfp|super|switch|synchronized|this|throw|throws|transient|try|void|volatile|while|true|false|null|var)\b/y], ['hl-num', /\b\d+(?:\.\d+)?[fLdD]?\b/y]];

  function scan(code, rules, out) {
    let i = 0; let plain = '';
    const flush = () => { if (plain) { out.push([null, plain]); plain = ''; } };
    while (i < code.length) {
      let hit = null;
      for (const [cls, re] of rules) { re.lastIndex = i; const m = re.exec(code); if (m && m.index === i && m[0].length) { hit = [cls, m[0]]; break; } }
      if (hit) { flush(); out.push(hit); i += hit[1].length; } else { plain += code[i]; i += 1; }
    }
    flush();
  }

  function scanMarkup(code, out) {
    const piece = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/?[\w:.-]+(?:"[^"]*"|'[^']*'|[^<>"'])*>/gi;
    let at = 0; let m;
    while ((m = piece.exec(code))) {
      if (m.index > at) out.push([null, code.slice(at, m.index)]);
      const t = m[0];
      if (t.startsWith('<!--') || t.startsWith('<?') || t.startsWith('<![CDATA[') || /^<!DOCTYPE/i.test(t)) out.push(['hl-com', t]);
      else {
        const parts = /^(<\/?[\w:.-]+)([\s\S]*?)(\/?>)$/.exec(t);
        out.push(['hl-tag', parts[1]]);
        const attrs = /([\w:.-]+)(=)("[^"]*"|'[^']*')|([\w:.-]+)|\s+|[\s\S]/g; let a;
        while ((a = attrs.exec(parts[2]))) {
          if (a[1]) { out.push(['hl-attr', a[1]], [null, a[2]], ['hl-str', a[3]]); } else if (a[4]) out.push(['hl-attr', a[4]]); else out.push([null, a[0]]);
        }
        out.push([null, parts[3]]);
      }
      at = m.index + t.length;
    }
    if (at < code.length) out.push([null, code.slice(at)]);
  }

  /** Safe HTML for `code` coloured as `lang` (json, xml, html, css, js, md or anything else = plain), with `terms` marked. */
  function highlight(code, lang, terms) {
    const tokens = []; const l = String(lang || '').toLowerCase();
    if (l === 'xml' || l === 'html') scanMarkup(String(code), tokens);
    else if (RULES[l]) scan(String(code), RULES[l], tokens);
    else tokens.push([null, String(code)]);
    return tokens.map(([cls, text]) => (cls ? `<span class="${cls}">${markText(text, terms)}</span>` : markText(text, terms))).join('');
  }

  // ── field → value rows ────────────────────────────────────────────────────────
  function jsonRows(text) {
    let value; try { value = JSON.parse(text); } catch { return null; }
    if (value === null || typeof value !== 'object') return null;
    const rows = [];
    (function walk(v, p) {
      if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`));
      else if (v && typeof v === 'object') Object.keys(v).forEach((k) => walk(v[k], p ? `${p}.${k}` : k));
      else rows.push([p, String(v)]);
    }(value, ''));
    return rows.length ? rows : null;
  }

  const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(n); } catch { return m; } }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()];
  });

  function xmlRows(text) {
    const token = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<!\[CDATA\[([\s\S]*?)\]\]>|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:"[^"]*"|'[^']*'|[^<>"'])*?)(\/?)>|([^<]+)/gi;
    const top = { name: '', attrs: [], kids: [], text: '' }; const stack = [top]; let m; let seen = false;
    while ((m = token.exec(text))) {
      const cur = stack[stack.length - 1];
      if (m[1] !== undefined) cur.text += m[1];
      else if (m[2]) { if (stack.length > 1) stack.pop(); }
      else if (m[3]) {
        const node = { name: m[3], attrs: [], kids: [], text: '' }; seen = true;
        for (const a of m[4].matchAll(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) node.attrs.push([a[1], decode(a[3] ?? a[4])]);
        cur.kids.push(node); if (!m[5]) stack.push(node);
      } else if (m[6] !== undefined && stack.length > 1) cur.text += decode(m[6]);
    }
    if (!seen) return null;
    const rows = [];
    (function emit(node, path) {
      for (const [k, v] of node.attrs) rows.push([`${path}@${k}`, v]);
      const t = node.text.trim(); if (t) rows.push([path, t]);
      const count = {}; node.kids.forEach((k) => { count[k.name] = (count[k.name] || 0) + 1; });
      const index = {};
      for (const k of node.kids) { index[k.name] = (index[k.name] || 0) + 1; emit(k, `${path ? `${path}/` : ''}${k.name}${count[k.name] > 1 ? `[${index[k.name]}]` : ''}`); }
    }(top, ''));
    return rows.length ? rows : null;
  }

  function csvRows(text) {
    const src = String(text).replace(/^\uFEFF/, ''); if (!src.trim()) return null;
    const first = src.split('\n', 1)[0];
    const delim = [';', '\t', ','].map((d) => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
    const rows = []; let row = []; let cell = ''; let quoted = false;
    for (let i = 0; i < src.length; i += 1) {
      const c = src[i];
      if (quoted) { if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false; } else cell += c; }
      else if (c === '"') quoted = true;
      else if (c === delim) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && src[i + 1] === '\n') i += 1; row.push(cell); cell = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; }
      else cell += c;
    }
    row.push(cell); if (row.some((x) => x !== '')) rows.push(row);
    return rows.length ? rows : null;
  }

  const KINDS = { md: ['markdown', 'md'], markdown: ['markdown', 'md'], html: ['html', 'html'], htm: ['html', 'html'], pdf: ['pdf', ''],
    json: ['text', 'json'], xml: ['text', 'xml'], css: ['text', 'css'], js: ['text', 'js'], mjs: ['text', 'js'], ts: ['text', 'js'],
    txt: ['text', ''], srt: ['text', ''], vtt: ['text', ''], csv: ['text', ''], log: ['text', ''], yaml: ['text', ''], yml: ['text', ''], ini: ['text', ''], py: ['text', ''], java: ['text', 'java'], properties: ['text', 'ini'], conf: ['text', 'ini'],
    png: ['image', ''], jpg: ['image', ''], jpeg: ['image', ''], gif: ['image', ''], webp: ['image', ''], svg: ['image', ''] };
  function kindOf(name) {
    const ext = String(name).split('.').pop().toLowerCase();
    const k = Object.prototype.hasOwnProperty.call(KINDS, ext) ? KINDS[ext] : ['binary', ''];
    return { kind: k[0], lang: k[1] };
  }

  // ── language of a code block (no language is given in the posts) ───────────────────
  const SHELL_CMDS = /^(?:\$\s+|#\s+)?(?:sudo|git|npm|npx|node|yarn|cd|ls|dir|curl|wget|docker|kubectl|apt|apt-get|yum|dnf|brew|pip|pip3|mkdir|cp|mv|rm|cat|echo|chmod|chown|ssh|scp|systemctl|service|java|mvn|gradle|ping|ipconfig|ifconfig|netstat|tasklist|taskkill|net|sc|reg|icacls|cmd|set|export|tail|grep|tar|unzip|openssl|keytool|certutil)\b/;
  const POWERSHELL = /(?:^|\n)\s*(?:Get|Set|New|Remove|Invoke|Import|Start|Stop|Restart|Add|Test|Write|Select|Where|ForEach)-[A-Z]\w+|\$env:|\$_\.|^\s*param\s*\(/m;
  function guessLanguage(code) {
    const t = String(code || '').trim();
    if (!t) return '';
    if (/^[\[{]/.test(t)) { try { JSON.parse(t); return 'json'; } catch { if (/^\{\s*"[^"]+"\s*:/.test(t)) return 'json'; } }
    if (/^<\?xml\b/i.test(t)) return 'xml';
    if (/^<!DOCTYPE html|^<html\b/i.test(t)) return 'html';
    if (/^<[A-Za-z][\w:.-]*[\s>/]/.test(t) && />\s*$/.test(t)) return /<(?:div|span|p|a|body|head|script|style|br|table|ul|li|h[1-6]|img|input|button)\b/i.test(t) ? 'html' : 'xml';
    if (/^\s*(?:\d{1,2}[:.]\d{2}[:.]\d{2}(?:[.,]\d+)?|\d{1,2}[:.]\d{2})\s|^\s*\d{2}\.\d{2}\.\d{4}\s+\d{1,2}:\d{2}|^\s*\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(t)) return 'log';
    if (/^[^{}\n]*[.#@\w][^{}\n]*\{\s*[\w-]+\s*:[^{}]*\}/.test(t) && !/\b(?:function|=>|var|let|const)\b/.test(t)) return 'css';
    if (POWERSHELL.test(t)) return 'powershell';
    if (javaLang(t)) return 'java';
    if (/^\s*(?:select\s[\s\S]+\sfrom|insert\s+into|update\s+\w+\s+set|delete\s+from|create\s+table|alter\s+table|drop\s+table)\b/i.test(t)) return 'sql';
    if (/^\s*(?:def\s+\w+\(|class\s+\w+.*:\s*$|import\s+[\w.]+\s*$|from\s+[\w.]+\s+import\s|print\()/m.test(t) && !/[;{]\s*$/m.test(t.split('\n')[0])) return 'python';
    if (SHELL_CMDS.test(t.split('\n')[0].trim())) return 'bash';
    if (/\b(?:function\s*\w*\s*\(|=>|(?:const|let|var)\s+\w+\s*=|console\.|require\(|importPackage|module\.exports|sol\.\w+|ix\.\w+\(|elo\.\w+\()/.test(t)) return 'js';
    const lines = t.split('\n').filter((l) => l.trim());
    if (/^\[[\w .-]+\]\s*$/m.test(t) && /^[\w.-]+\s*=/m.test(t)) return 'ini';
    if (lines.length >= 2 && lines.every((l) => /^[\w.\-]+\s*=\s*.*$/.test(l.trim()))) return 'ini';
    if (isProperties(t)) return 'ini';
    return '';
  }

  // ── Java, and the Java-like scripting of the ELO Indexserver that most posts paste ─────────────
  const JAVA_KW = /\b(?:abstract|boolean|break|byte|case|catch|char|class|continue|default|double|else|enum|extends|final|finally|float|for|if|implements|import|instanceof|int|interface|long|new|package|private|protected|public|return|short|static|super|switch|synchronized|this|throw|throws|try|void|while)\b/;
  function javaLang(t) {
    // var/let/const, function, => and console. are how the JavaScript of a post is written: let that one have the block
    if (/\b(?:var|let|const)\s+[\w$]+\s*=|\bfunction\s*[\w$]*\s*\(|=>|\bconsole\./.test(t)) return false;
    if (/^\s*(?:public|private|protected)\s+(?:static\s+|final\s+|abstract\s+|synchronized\s+)*(?:class|interface|enum|void|[\w<>[\]]+)\s+\w+\s*[({=;]/m.test(t)) return true;
    if (/^\s*(?:import|package)\s+[\w.]+\s*;\s*$/m.test(t)) return true;
    if (/^\s*@\w+/m.test(t) && JAVA_KW.test(t)) return true;
    if (/\b(?:ixConnect|ScriptableObject|SordC|LockC|MbKey|MapC|IX_[A-Z]\w*|asBaseFunction|asReadOnlyData|sol\.common\.[\w.]+)\b/.test(t)) return true;
    if (/\bnew\s+[A-Z]\w*(?:<[^>\n]*>)?\s*\([^)\n]*\)\s*;/.test(t)) return true;
    if (/^\s*(?:if|for|while|switch|try|catch)\s*\([^\n]*\)\s*[{(]/m.test(t)) return true;
    if (/^\s*[A-Za-z_$][\w$]*(?:<[^>\n]*>)?\s+[A-Za-z_$][\w$]*\s*=\s*new\b/m.test(t)) return true;
    // a statement that is only a call: props.put(…), me.addGotoIdEvent(…), ixConnect.ix().checkinSord(…);
    if (/^\s*[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+\s*\([^;\n]*\)\s*;?\s*$/m.test(t) && !/\b(?:function|=>|console\.|document\.|window\.|require\()\b/.test(t)) return true;
    if (/^\s*[A-Z][A-Z0-9_]+\([^;\n]*\)\s*;\s*$/m.test(t)) return true;          // ELO's own functions: SETVERIFIED(field, FALSE);
    return false;
  }

  // ── `key: value` settings (properties, ini, Elasticsearch), which are not `key = value` files ─────
  const sentenceLine = (l) => /[a-z\u00e4\u00f6\u00fc\u00df]{2,}[ ,;]/i.test(l) && /[.!?]\s*$/.test(l) && l.split(/\s+/).length >= 4;
  function isProperties(t) {
    const ls = t.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!ls.length || ls.length > 200 || /[{};]/.test(t)) return false;
    if (ls.some(sentenceLine)) return false;
    const setting = (l) => /^[;#]\s/.test(l) || /^\[[\w .-]+\]$/.test(l) || /^[\w.\-[\]]+\s*[:=]\s*\S/.test(l);
    if (ls.filter(setting).length < ls.length * 0.7) return false;
    if (ls.length >= 2) return true;
    return /^[\w-]+(?:\.[\w-]+)+\s*[:=]\s*\S/.test(ls[0]);        // a lone dotted key is a setting; a lone "Hinweis: x" is prose
  }

  // ── tables whose separator line (| --- |) is missing: GFM then shows plain text ───────────
  const isRow = (l) => { const t = l.trim(); return t.length > 2 && t.endsWith('|') && t.replace(/\\\|/g, '').split('|').length >= 3 || /^\|.*\|$/.test(t) && t.length > 2; };
  const isSep = (l) => /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/.test(l.trim());
  const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).length;
  function fixTables(text) {
    const lines = String(text).split('\n'); const out = []; let fence = false;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (/^[\s>]*(```|~~~)/.test(l)) { fence = !fence; out.push(l); continue; }        // a comment keeps its code inside a quote
      if (fence || !isRow(l)) { out.push(l); continue; }
      const run = [i]; let j = i + 1;                       // rows may be separated by blank lines (the sync used to write them so)
      for (;;) {
        let k = j; while (k < lines.length && !lines[k].trim()) k++;
        if (k < lines.length && isRow(lines[k]) && !/^[\s>]*(```|~~~)/.test(lines[k])) { run.push(k); j = k + 1; } else break;
      }
      if (run.length < 2 || isSep(lines[run[1]])) { for (let k = i; k < j; k++) out.push(lines[k]); }
      else {
        const rows = run.map((k) => { const t = lines[k].trim(); return t.startsWith('|') ? t : `| ${t}`; });
        out.push(rows[0], `| ${Array(cells(rows[0])).fill('---').join(' | ')} |`, ...rows.slice(1));
      }
      i = j - 1;
    }
    return out.join('\n');
  }

  // ── comments: a section with the count first, then each comment wrapped in its own block ───────────
  const mdEsc = (t) => String(t).replace(/([\[\]])/g, '\\$1');
  /** One comment: a quote whose first line says who wrote it (linked when the profile is known). */
  function commentBlock({ text, author = '', url = '', date = '' }) {
    const who = author ? (url ? `**[${mdEsc(author)}](${url})**` : `**${mdEsc(author)}**`) : '';
    const rows = String(text).split('\n').map((l) => l.trimEnd());
    const lines = rows.map((l, i) => (l ? `> ${l}` : '>') + (l && i < rows.length - 1 ? '  ' : ''));   // two spaces: a line break inside the quote
    if (!who && !date) return `> 💬 ${rows[0]}${rows.length > 1 ? '  ' : ''}${lines.length > 1 ? `\n${lines.slice(1).join('\n')}` : ''}`;   // nobody known: the bubble and the text, no label
    return `> 💬 ${[who, date].filter(Boolean).join(' · ')}  \n${lines.join('\n')}`;
  }
  const commentsSection = (list) => (list.length ? `#### 💬 Comments (${list.length})\n\n${list.map(commentBlock).join('\n\n')}` : '');
  /** Threads stored before this format hold "> Comment: ..." quotes: same output as the sync writes today (without authors). */
  function convertComments(md) {
    const lines = String(md).split('\n'); const out = []; let fence = false;
    const isStart = (l) => /^>\s?Comment:/.test(l);
    const read = (i) => { const body = [lines[i].replace(/^>\s?Comment:\s?/, '')]; let k = i; while (k + 1 < lines.length && /^>/.test(lines[k + 1]) && !isStart(lines[k + 1]) && !/^>\s*\[!/.test(lines[k + 1])) body.push(lines[++k].replace(/^>\s?/, '')); return { text: body.join('\n').trim(), end: k }; };
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (/^[\s>]*(```|~~~)/.test(l)) fence = !fence;                                    // a comment keeps its code inside a quote
      if (fence || !isStart(l)) { out.push(l); continue; }
      const group = []; let at = i;
      for (;;) {
        const c = read(at); group.push({ text: c.text }); at = c.end;
        let n = at + 1; while (n < lines.length && !lines[n].trim()) n++;
        if (n < lines.length && isStart(lines[n])) at = n; else break;
      }
      out.push(commentsSection(group)); i = at;
    }
    return out.join('\n');
  }

  // `{{type.objId}}`, `{user}` and `sol.common.ix.functions.X` are shown as code, also in text downloaded before the download did it.
  const CODE_TOKENS = /\{\{+[^{}\n]+\}\}+|(?<!\w)\{[A-Za-z_$][\w.$:-]*\}|(?<![\w.\/-])sol\.[A-Za-z_]\w*(?:\.\w+)*/g;
  function wrapCodeTokens(text) {
    let fence = null;
    return String(text).split('\n').map((line) => {
      const body = line.replace(/^(?:\s*>\s?)+/, '');            // inside a comment every line starts with "&gt; ": the code is still code
      const f = /^(`{3,}|~{3,})/.exec(body);
      if (f) { if (!fence) fence = f[1]; else if (body.startsWith(fence)) fence = null; return line; }
      if (fence || /^( {4}|\t)/.test(body)) return line;
      return line.split(/(`[^`\n]*`|\]\([^)\n]*\)|<?https?:\/\/[^\s<>)]+>?|<[^>\n]*>)/).map((part, i) => (i % 2 ? part : part.replace(CODE_TOKENS, (m) => `\`${m}\``))).join('');
    }).join('\n');
  }
  // ── code pasted into a comment without a fence ────────────────────────────────────────────
  // The sync stored the configuration of a comment as plain quoted lines, one per line, without a fence: marked
  // shows them as text, so the viewer never colours them. The run is detected here and wrapped in a fence with the
  // language guessLanguage finds, which gives it the label and the colours of a code block.
  const FENCE_LINE = /^(`{3,}|~{3,})/;
  const CODE_START = /^(?:[{[<]|\$ |>>> )|^(?:sudo|git|npm|npx|node|yarn|curl|wget|docker|cd|ls|pip|pip3|python3?|select|insert|update|delete|create|alter|drop|grant|revoke|def|class|import|from|package|public|private|using|#include|echo|export|Set|Get|New|Remove)\b/i;
  // A line that reads as a sentence, an autolink or a link alone is never the start of a code block.
  const proseLine = (l) => (/[a-z][.!?]\s*$/i.test(l) && /\s[A-Za-z]{2,}/.test(l)) || /^<https?:\/\/\S+>$/.test(l.trim()) || /^\[[^\]]*\]\([^)]*\)$/.test(l.trim());

  /** The longest run of lines from `i` that is one code block, or null. JSON has to parse; a fence an earlier pass left inside it is dropped. */
  function codeRun(lines, i, strictOnly = false) {
    if (!CODE_START.test(lines[i]) || proseLine(lines[i])) return null;
    const strict = /^[[{]/.test(lines[i].trim());
    if (strictOnly && !strict) return null;                    // the body of an article is only fenced when it is a real JSON value
    const limit = Math.min(lines.length - 1, i + 120);         // a runaway window must not cost a quadratic parse
    for (let end = limit; end >= i; end--) {
      if (end > i && !lines[end].trim()) continue;
      const run = lines.slice(i, end + 1);
      if (strict) {
        if (!/[}\]]\s*$/.test(lines[end])) continue;
        const body = run.filter((l) => !/^\s*`{3,}[\w+#-]*\s*$/.test(l));   // a fence inside an open object broke it: drop it
        try { JSON.parse(body.join('\n')); return { end, lang: 'json', body }; } catch { continue; }
      }
      if (run.some(proseLine)) continue;
      const lang = guessLanguage(run.join('\n'));
      if (lang) return { end, lang };
    }
    return null;
  }

  /** Code without a fence gets one — inside a comment quote and in the body of an article — so marked makes a <pre><code class="language-x">. */
  function fenceQuotedCode(md) {
    const lines = String(md).split('\n'); const out = [];
    const pref = (l) => (/^\s*(?:>\s?)+/.exec(l) ?? [''])[0];
    for (let i = 0; i < lines.length;) {
      const prefix = pref(lines[i]);
      let end = i;
      while (end + 1 < lines.length && pref(lines[end + 1]) === prefix) end++;
      const raw = lines.slice(i, end + 1).map((l) => l.replace(/^\s*(?:>\s?)+/, ''));
      const bare = raw.map((l) => l.trimEnd());
      const put = (text) => { out.push(text ? `${prefix}${text}` : prefix.trimEnd()); };
      let fence = '';                                                              // a fence the author already wrote
      for (let k = 0; k < raw.length; k++) {
        if (fence) { put(bare[k]); if (bare[k].startsWith(fence) && !bare[k].slice(fence.length).trim()) fence = ''; continue; }
        if (FENCE_LINE.test(bare[k])) { fence = FENCE_LINE.exec(bare[k])[1]; put(bare[k]); continue; }
        const run = codeRun(bare, k, prefix === '');
        if (!run) { put(raw[k]); continue; }                                       // not code: the line stays as it is, line break included
        put(`\`\`\`${run.lang}`);
        for (const l of run.body ?? bare.slice(k, run.end + 1)) put(l);
        put('```');
        k = run.end;
      }
      i = end + 1;
    }
    return out.join('\n');
  }

  /** A fence that was never closed swallows everything after it: it is closed at the end instead. */
  function closeFences(md) {
    const lines = String(md).split('\n'); let open = null;
    for (const l of lines) {
      const body = l.replace(/^\s*(?:>\s?)+/, '');
      const f = FENCE_LINE.exec(body);
      if (!f) continue;
      if (!open) open = f[1]; else if (body.startsWith(open)) open = null;
    }
    return open ? `${String(md).replace(/\n+$/, '')}\n${open}` : String(md);
  }

  /** `[text](Parametrisierung MSI?board=…)` never renders because the target has a space: the spaces are encoded. */
  function fixLinkTargets(md) {
    let fence = null;
    return String(md).split('\n').map((line) => {
      const body = line.replace(/^\s*(?:>\s?)+/, '');
      const f = FENCE_LINE.exec(body);
      if (f) { if (!fence) fence = f[1]; else if (body.startsWith(fence)) fence = null; return line; }
      if (fence || /^( {4}|\t)/.test(body)) return line;
      return line.replace(/!?\[[^\]\n]*\]\(([^)\n]+)\)/g, (m, dest) => {
        if (!/\s/.test(dest)) return m;
        if (!/[/:?=#]/.test(dest)) return m;                             // `[decimal](10, 2)` is text, not a link
        if (/^[^\s]+\s+"[^"]*"$/.test(dest)) return m;                 // target and a quoted title: already valid
        return m.replace(dest, () => dest.trim().replace(/\s+/g, '%20'));
      });
    }).join('\n');
  }

  return { commentBlock, commentsSection, convertComments, fixTables, fenceQuotedCode, fixLinkTargets, closeFences, wrapCodeTokens, guessLanguage, esc, markText, highlight, jsonRows, xmlRows, csvRows, kindOf, fold };
}));
