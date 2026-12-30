// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * A command line, or any text beside it, with the passwords, keys and personal
 * data that can be recognised hidden. Pure. A command is kept as it was run,
 * under the same access and retention rules as a prompt: hiding removes only the
 * secret itself, never the command around it, because what was deleted, dropped
 * or stopped is the point of the record.
 *
 * A command is read the way a shell reads it, word by word with its quotes, so
 * a value is known by the flag, variable or program it belongs to and is hidden
 * whole, and hiding it never swallows the command after it. On top of that,
 * every word is checked for shapes that are secrets wherever they appear: known
 * key formats, a password in an address, a named value in JSON, SQL or a form,
 * and long random strings.
 *
 * No list catches every way to write a secret, so the pages and docs say
 * "recognised", never "all".
 */
import { redactPii, detectPii } from '@/lib/pii/detect';

const HIDDEN = '[hidden]';
const LONG = '[long value left out]';
const timesHidden = (t: string) => t.split(HIDDEN).length;
/** Only this much of a command is read; what is stored is shorter still. */
export const READ_CHARS = 4000;

// ── Names and values ────────────────────────────────────────────────────────

const SECRET_PARTS = new Set(['password', 'passwords', 'passwd', 'pass', 'pwd', 'pw', 'passphrase', 'secret', 'secrets', 'token', 'apikey', 'authtoken', 'accesstoken',
  'credential', 'credentials', 'cred', 'creds', 'auth', 'cookie', 'cookies', 'sig', 'signature', 'storepass', 'keypass', 'pat', 'jwt', 'bearer', 'otp', 'passin', 'passout']);
/** Words that make a following "key" a secret one: api key, private key, account key. */
const KEY_KINDS = new Set(['api', 'access', 'private', 'secret', 'account', 'encryption', 'signing', 'master', 'client', 'auth', 'service', 'deploy', 'license', 'admin', 'storage', 'shared', 'app', 'stripe', 'openai', 'anthropic']);
/** Endings that name something about a secret, not the secret: --password-file, --secret-id, token_type. */
const ABOUT = new Set(['file', 'files', 'path', 'dir', 'id', 'ids', 'name', 'names', 'url', 'uri', 'host', 'type', 'ttl', 'expiry', 'expires', 'length', 'count', 'limit', 'policy', 'stdin', 'arn', 'endpoint',
  'domain', 'version', 'versions', 'size', 'age', 'mode', 'method', 'methods', 'enabled', 'field', 'column', 'table', 'provider', 'server', 'sock', 'fd', 'prompt', 'only', 'none']);

const partsOf = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Pure: whether a variable, flag or field of this name holds a secret. */
export function isSecretName(name: string): boolean {
  if (/^\$?(?:env:)?(?:old)?pwd$/i.test(name) && name.replace(/^\$?(?:env:)?/i, '') === name.replace(/^\$?(?:env:)?/i, '').toUpperCase()) return false; // the shell's current folder
  const parts = partsOf(name);
  if (parts.length === 0 || ABOUT.has(parts[parts.length - 1]) || /^(?:show|verify|check|skip|validate|no)$/.test(parts[0])) return false;
  const named = (p: string, i: number) => (p === 'pass' ? i === parts.length - 1 : SECRET_PARTS.has(p)) // --passWithNoTests is not a password
    || /(?:password|passwd|secret|apikey)$/.test(p) || /^(?:db|pg|sa|ssh|sql|ftp|smtp|mail|root|user|admin|redis|mysql|mongo|ldap)(?:pass|pwd|pw)$/.test(p);
  if (parts.some(named)) return true;
  return parts.some((p, i) => (p === 'key' && i > 0 && KEY_KINDS.has(parts[i - 1])) || /^(?:access|private|account|api|secret|encryption|auth|signing|master|client|license)key$/.test(p));
}

/** A value that is plainly not a secret: a variable holding it, a plain word SQL and JSON use, or nothing. */
const isHarmlessValue = (v: string) => v === '' || v.startsWith('[hidden') || /^v?\d+(?:\.\d+)+[\w.-]*$/.test(v) || /^(?:\$\{?[A-Za-z_][\w:.]*\}?|\$\(.*|`.*|%\w+%|\$env:\w+|null|none|true|false|undefined|\d{1,3}|<[^<>]*>|\*+)$/i.test(v);

const KEY_SHAPES = /\b(?:xox[abeoprs]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}|gh[opsur]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|glpat-[\w-]{15,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[\w-]{30,}|ya29\.[\w-]{20,}|sk-[\w-]{16,}|[rsp]k_(?:live|test)_\w{10,}|whsec_\w{16,}|SG\.[\w-]{16,}\.[\w-]{16,}|npm_\w{30,}|pypi-[\w-]{20,}|hf_\w{20,}|do[opr]_v1_\w{20,}|shp(?:at|ca|pa|ss)_\w{20,}|dckr_pat_[\w-]{20,}|eyJ[\w-]{10,}\.[\w-]{10,}(?:\.[\w-]+)?)/g;
const PRIVATE_KEY = /-----BEGIN [\w ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [\w ]{0,40}PRIVATE KEY-----|$)/g;
const LONG_RUN = /[A-Za-z0-9+/=_%-]{200,}/g;

/** Pure: a run of letters and digits mixed the way a generated key is, not a name, a word or a commit id. */
function looksRandom(run: string): boolean {
  if (run.length < 20 || /^[0-9a-f]+$/i.test(run) || /^\d+$/.test(run)) return false;
  const digitRuns = (run.match(/\d+/g) ?? []).length;
  return /[a-z]/.test(run) && /[A-Z]/.test(run) ? digitRuns >= 3 || (digitRuns >= 2 && !/[a-z]{4}/.test(run)) : digitRuns >= 5;
}

/**
 * Code that fetches a secret and holds none itself. Only forms no password takes: a call with nothing
 * in it, after " = ", and the usual ways to read an environment variable by its name.
 */
const FETCHES = /^(?:os\.environ(?:\.get)?|os\.getenv|process\.env)(?=[[(]["']\w+["'][\])])|^process\.env\.[A-Z][A-Z0-9_]*(?![\w.$@!%#*-])/;
const EMPTY_CALL = /^(?:await )?[A-Za-z_][A-Za-z_.]*(?=\(\)(?:[\s;,)]|$))/;

const NAME = String.raw`[A-Za-z][\w.$-]{0,60}`;
const FIELD = new RegExp(String.raw`(${NAME})(\\?["'])?(\s*(?:=>|:=|[:=])\s*)(\\?["'])?`, 'g');
const QUERY_NAMES = /^(?:key|sig|signature|code|state|token|auth|x-amz-(?:signature|credential|security-token)|x-goog-signature|se?ssion)$/i;

/** `name: value` and `name=value` inside a word: JSON, form fields, connection settings, query strings. */
function maskFields(text: string): string {
  let out = '', from = 0;
  FIELD.lastIndex = 0;
  for (let m = FIELD.exec(text); m; m = FIELD.exec(text)) {
    const [whole, name, , , quote] = m;
    const start = m.index + whole.length;
    const inQuery = /[?&][^\s?&]*$/.test(text.slice(Math.max(0, m.index - 1), m.index + 1));
    // image/auth:1.2 and auth::token are names, not settings.
    const isName = text[m.index - 1] === '/' || text[start] === ':';
    if (isName || (!isSecretName(name) && !(inQuery && QUERY_NAMES.test(name)))) { FIELD.lastIndex = m.index + Math.max(name.length, 1); continue; }
    const after = quote ? '' : text.slice(start, start + 200);
    const reference = (FETCHES.exec(after) ?? (/^\s+=\s/.test(m[3]) ? EMPTY_CALL.exec(after) : null))?.[0].length ?? 0;
    if (reference) { FIELD.lastIndex = start + reference; continue; }
    let end: number;
    if (quote) { const close = text.indexOf(quote, start); end = close === -1 ? text.length : close; }
    else { const stop = /[\s"'&,;}\])\\]/.exec(text.slice(start)); end = stop ? start + stop.index : text.length; }
    const value = text.slice(start, end);
    // "auth: remove password reset" is a sentence: an ordinary word with more after it on the line.
    const isSentence = !quote && /:\s+$/.test(m[3]) && /^[a-z]+$/.test(value) && /^[ \t]+\S/.test(text.slice(end));
    if (!isSentence && !isHarmlessValue(value)) { out += text.slice(from, start) + HIDDEN; from = end; }
    FIELD.lastIndex = Math.max(end, m.index + 1);
  }
  return out + text.slice(from);
}

/** Shapes that are secrets in any text, whatever command they are in. */
function maskShapes(text: string): string {
  let t = text
    .replace(PRIVATE_KEY, HIDDEN)
    .replace(KEY_SHAPES, HIDDEN)
    // Addresses that are themselves the secret.
    .replace(/(hooks\.slack(?:-gov)?\.com\/(?:services|workflows|triggers)\/)[^\s"'<>]+/gi, `$1${HIDDEN}`)
    .replace(/((?:discord(?:app)?\.com\/api\/webhooks|\.webhook\.office\.com|\.logic\.azure\.com(?::\d+)?\/workflows|api\.telegram\.org\/bot)[/]?)[^\s"'<>]+/gi, `$1${HIDDEN}`)
    // scheme://user:password@host, the password running to the last @ before the path.
    .replace(/([a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@"']*:)([^\s/"']+)(?=@)/gi, (m, head: string, pw: string) => (isHarmlessValue(pw) ? m : head + HIDDEN))
    // Any authorisation: "Authorization: Bearer x", "Bearer x".
    .replace(/\b((?:proxy-)?authorization\s*[:=]\s*(?:(?:bearer|basic|digest|token|apikey|negotiate|aws4-hmac-sha256)\s+)?)([^\s"'\\]+)/gi, (m, head: string, v: string) => (isHarmlessValue(v) ? m : head + HIDDEN))
    .replace(/\b(bearer\s+)(?=\S{8,})(?!token\b|auth)([^\s"'\\]+)/gi, (m, head: string, v: string) => (isHarmlessValue(v) ? m : head + HIDDEN))
    // SQL: PASSWORD 'x', IDENTIFIED BY 'x'.
    .replace(/\b(password|identified\s+(?:with\s+\S+\s+)?by|secret)(\s+(?:=\s*)?N?|\s*=\s*N?|\s*\(\s*)(['"])(?:(?!\3).)*\3/gi, `$1$2$3${HIDDEN}$3`)
    // openssl's pass:x, Windows' /password:x and /pass:x.
    .replace(/((?:^|[\s"'])(?:[/-])?pass(?:word)?:)(?!\/\/)[^\s"']+/gi, `$1${HIDDEN}`);
  t = maskFields(t);
  return t.replace(/[A-Za-z0-9+]{20,}={0,2}/g, run => (looksRandom(run) ? HIDDEN : run));
}

/** Prose about a password: "the password is Kestrel88". An ordinary word after it ("the token is expired") is left. */
const PROSE = /\b(password|passphrase|passcode|secret|token|api key|access key)(\s+(?:is|was|to|of)\s+|\s*[:=]\s*)["'`]?(?![a-z]+(?![^\s"'`,;&]))(?!(?:required|expired|invalid|missing|wrong|not|needed|set|stored|in|for|the|a|an|being|from|correct|incorrect|rotated|reset|changed|empty|used|valid|kept|read|now|still|no|it|be|avoid|see|check|use|log|sign|connect|access|be|make|run|get|and|or|on|at|this|that|our|your|their|my|its|all|each|every|any)\b)([^\s"'`,;&]+)/g;

// ── The command line ────────────────────────────────────────────────────────

interface Token { kind: 'word' | 'space' | 'op' | 'note'; raw: string }

/** Splits a command into words (quotes kept), spaces and operators. */
function tokenise(text: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === ' ' || c === '\t' || c === '\r') { let j = i + 1; while (j < text.length && /[ \t\r]/.test(text[j])) j++; out.push({ kind: 'space', raw: text.slice(i, j) }); i = j; continue; }
    if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) { const end = text.indexOf('\n', i); const j = end === -1 ? text.length : end; out.push({ kind: 'note', raw: text.slice(i, j) }); i = j; continue; }
    if (text.startsWith('<<<', i)) { out.push({ kind: 'op', raw: '<<<' }); i += 3; continue; }
    if (text.startsWith('$(', i)) { out.push({ kind: 'op', raw: '$(' }); i += 2; continue; }
    if ('|&;()\n`<>'.includes(c)) { let j = i + 1; while (j < text.length && (c === '|' || c === '&' || c === '<' || c === '>') && text[j] === c) j++; out.push({ kind: 'op', raw: text.slice(i, j) }); i = j; continue; }
    let j = i;
    while (j < text.length && !/[\s|&;()`<>]/.test(text[j]) && !text.startsWith('$(', j)) {
      if (text[j] === '\\') { j += 2; continue; }
      if (text[j] === '"' || text[j] === "'") {
        const q = text[j], escapes = q === '"' || text[j - 1] === '$';
        let k = j + 1;
        while (k < text.length && text[k] !== q) k += escapes && text[k] === '\\' ? 2 : 1;
        if (k < text.length) j = k; // never closed: an apostrophe, not a quote
      }
      j++;
    }
    j = Math.min(Math.max(j, i + 1), text.length);
    out.push({ kind: 'word', raw: text.slice(i, j) });
    i = j;
  }
  return out;
}

/** A word's value, with the shell's quoting taken off. `from` gets where each of its characters is in the word. */
function unquote(raw: string, from: number[] = []): string {
  let out = '';
  const add = (i: number) => { if (i < raw.length) { out += raw[i]; from.push(i); } };
  for (let i = 0; i < raw.length;) {
    const c = raw[i];
    if (c === "'" || (c === '$' && raw[i + 1] === "'")) {
      const ansi = c === '$';
      i += ansi ? 2 : 1;
      while (i < raw.length && raw[i] !== "'") { if (ansi && raw[i] === '\\') i++; add(i); i++; }
      i++;
    } else if (c === '"') {
      i++;
      while (i < raw.length && raw[i] !== '"') { if (raw[i] === '\\' && /["\\$`]/.test(raw[i + 1] ?? '')) i++; add(i); i++; }
      i++;
    } else if (c === '\\' && /[\s"'\\$&|;<>()]/.test(raw[i + 1] ?? '')) { add(i + 1); i += 2; }
    else { add(i); i++; }
  }
  return out;
}

const base = (word: string) => (unquote(word).split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.(?:exe|cmd|ps1|bat)$/, '');
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'pwsh', 'powershell', 'cmd', 'wsl']);
/** Programs that run the program after them. */
const WRAPPERS = new Set(['sudo', 'doas', 'env', 'time', 'nohup', 'nice', 'xargs', 'exec', 'command', 'watch', 'timeout', 'winpty', 'then', 'do', 'else', 'if', 'while', '!', '{', 'export', ...SHELLS]);
const LOGIN_HOST = new Set(['ssh', 'scp', 'sftp', 'rsync', 'git', 'mosh', 'ssh-copy-id', 'sshpass', 'autossh']);
const CONTAINERS = new Set(['docker', 'podman', 'nerdctl', 'kubectl', 'oc', 'docker-compose', 'podman-compose']);
/** Programs that take Windows' /flags. Anywhere else, /secrets is a folder. */
const SLASH_FLAGS = new Set(['net', 'schtasks', 'cmdkey', 'runas', 'psexec', 'signtool', 'wmic', 'reg', 'sc']);

/** Short flags whose value is a secret, by program: hidden whole, or only after "user:". */
const SHORT_FLAGS: Record<string, Record<string, 'all' | 'user'>> = {
  curl: { u: 'user', U: 'user', b: 'all', E: 'user' }, http: { a: 'user' }, https: { a: 'user' },
  docker: { p: 'all' }, podman: { p: 'all' }, buildah: { p: 'all' }, helm: { p: 'all' }, az: { p: 'all' }, oc: { p: 'all' }, nuget: { p: 'all' },
  mongosh: { p: 'all' }, mongo: { p: 'all' }, mongodump: { p: 'all' }, mongorestore: { p: 'all' }, sqlcmd: { P: 'all' }, bcp: { P: 'all' }, 'redis-cli': { a: 'all' },
  sshpass: { p: 'all' }, ldapsearch: { w: 'all' }, ldapmodify: { w: 'all' }, ldappasswd: { w: 'all', s: 'all', a: 'all' }, zip: { P: 'all' }, unzip: { P: 'all' }, security: { w: 'all', p: 'all' }, psexec: { p: 'all' }, xfreerdp: { p: 'all' },
  ansible: {}, clickhouse: {}, influx: { p: 'all' }, cqlsh: { p: 'all' }, sshfs: {}, kinit: {}, htpasswd: {},
};
const MYSQL = /^(?:mysql|mysqldump|mysqladmin|mysqlimport|mysqlcheck|mysqlpump|mysqlsh|mysqlslap|mariadb|mariadb-dump|mycli|7z|7za)$/;
/** Programs where a short flag means the secret only when signing in: `docker run -p 80:80` is a port. */
const ONLY_LOGIN = new Set(['docker', 'podman', 'buildah', 'helm', 'az', 'oc']);
/** Programs whose --secret names a stored secret rather than giving one. */
const NAMES_SECRETS = new Set(['gcloud', 'docker', 'podman', 'buildah', 'kubectl']);
/** Commands that read a secret piped into them. */
const READS_SECRET = /(?:-stdin\b|\bchpasswd\b|\bpasswd\b|--with-token\b|passphrase-fd|--data-file[= ]-|\bsecrets? (?:set|create|put|add)\b|\bvault\b|\bkubeseal\b|\blogin\b|\bbase64\b|\bsudo\s+(?:\S+\s+)*-S\b)/;

interface Context { keeps: string[]; depth: number }
/** Text that personal-data masking must not touch: a login and host an investigation needs. */
const keep = (ctx: Context, text: string) => { ctx.keeps.push(text); return `\uE000${ctx.keeps.length - 1}\uE001`; };

/** Every quote in a word is closed. */
function isClosed(raw: string): boolean {
  let q = '';
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\' && q !== "'") i++;
    else if (q ? raw[i] === q : raw[i] === '"' || raw[i] === "'") q = q ? '' : raw[i];
  }
  return !q;
}

/** Puts a masked value back in the quotes the word had, with everything but what was hidden as it was written. */
function requote(raw: string, masked: string): string {
  const from: number[] = [], value = unquote(raw, from), kept = masked.split(HIDDEN);
  let out = '', at = 0;
  for (const [n, part] of kept.entries()) {
    const last = n === kept.length - 1;
    const i = n === 0 ? (value.startsWith(part) ? 0 : -1) : last ? (value.endsWith(part) ? value.length - part.length : -1) : value.indexOf(part, at);
    if (i < at) { out = ''; break; }
    // A character written with a backslash is taken with it.
    const start = n === 0 ? 0 : i < value.length ? from[i] - (from[i] > 0 && raw[from[i] - 1] === '\\' && from[i - 1] !== from[i] - 1 ? 1 : 0) : (from[value.length - 1] ?? -1) + 1;
    const end = last ? raw.length : i + part.length > 0 ? from[i + part.length - 1] + 1 : from[0];
    out += (n > 0 ? HIDDEN : '') + raw.slice(start, Math.max(start, end));
    at = i + part.length;
  }
  if (kept.length > 1 && out && isClosed(out) && unquote(out) === masked && tokenise(out).length === 1) return out;
  const q = /^[^"']*(["'])/.exec(raw)?.[1] ?? (/\s/.test(masked) ? '"' : '');
  return `${q}${q === '"' ? masked.replace(/(?<!\\)"/g, '\\"') : q ? masked.replace(/'/g, `'\\''`) : masked}${q}`;
}

/** One word no rule about its place has hidden: commands inside it, then secret shapes. */
function maskWord(raw: string, ctx: Context): string {
  const value = unquote(raw);
  const inner = ctx.depth < 3 ? value.replace(/\$\(([^()]*)\)/g, (_, cmd: string) => `$(${maskLine(cmd, { ...ctx, depth: ctx.depth + 1 })})`) : value;
  const masked = maskShapes(inner);
  // The login in a database or server address is part of where the command went, not an email address.
  const kept = masked.replace(SERVER_LOGIN, m => keep(ctx, m));
  if (masked === value) return kept === masked ? raw : raw.replace(SERVER_LOGIN, m => keep(ctx, m));
  return requote(raw, kept);
}
const SERVER_LOGIN = /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|sqlserver|mssql|clickhouse|(?:git\+)?ssh|sftp):\/\/[^\s:/@"']+(?=@)/gi;

const HEADER = /^\s*((?:proxy-)?authorization|cookie|set-cookie|[\w-]*(?:key|token|secret|auth|password|credential|signature|session)[\w-]*)\s*:\s*(\S[\s\S]*)$/i;

/** One simple command's words, masked in place. */
function maskWords(words: string[], ctx: Context, pipedTo: string, afterHere: boolean): string[] {
  const out = words.map(() => null as string | null);
  const value = words.map(w => unquote(w));
  if (afterHere && words.length) out[0] = HIDDEN; // <<< "x" feeds x to the command

  // The program: past VAR=x, wrappers and their flags.
  let p = words[0]?.startsWith('$') && words[1] === '=' ? 2 : 0, shell = false; // PowerShell: $x = command
  while (p < words.length && (/^[A-Za-z_]\w*=/.test(words[p]) || WRAPPERS.has(base(words[p])) || (p > 0 && /^-/.test(words[p])) || (p > 0 && /^\d+[smh]?$/.test(value[p])))) {
    if (SHELLS.has(base(words[p]))) shell = true;
    p++;
  }
  let program = p < words.length ? base(words[p]) : '';
  if (CONTAINERS.has(program) && value.slice(p).some(v => v === 'exec' || v === '--')) {
    const from = value.findIndex((v, i) => i > p && (v === 'exec' || v === '--'));
    const inside = value.findIndex((_, i) => i > from && (base(words[i]) in SHORT_FLAGS || MYSQL.test(base(words[i]))));
    if (inside !== -1) { p = inside; program = base(words[p]); }
  }
  const rest = value.slice(p + 1).filter(v => !v.startsWith('-'));
  const does = rest.slice(0, 3).join(' ').toLowerCase();
  const short = { ...(SHORT_FLAGS[program] ?? {}) };
  if (ONLY_LOGIN.has(program) && !/\blogin\b/.test(does)) delete short.p;
  const hideUser = (v: string) => { const at = v.indexOf(':'); return at === -1 ? v : `${v.slice(0, at + 1)}${HIDDEN}`; };
  const hideAt = (i: number, how: 'all' | 'user' = 'all') => { if (i < words.length && out[i] === null && !isHarmlessValue(value[i])) out[i] = how === 'user' ? requote(words[i], hideUser(value[i])) : HIDDEN; };
  const last = (from: number) => { for (let i = words.length - 1; i > from; i--) if (!value[i].startsWith('-')) return i; return -1; };

  for (let i = 0; i < words.length; i++) {
    if (out[i] !== null) continue;
    const v = value[i], next = i + 1;

    // A script handed to a shell or sent over ssh is a command line of its own.
    if (i > 0 && /\s/.test(v) && ctx.depth < 3 && (SHELLS.has(program) || shell || value.slice(0, i).some(x => SHELLS.has(base(x))) || ['ssh', 'su', 'runuser', 'eval', 'autossh'].includes(program)) && !/^\w+=/.test(words[i])) {
      const masked = maskLine(v, { ...ctx, depth: ctx.depth + 1 });
      out[i] = masked === v ? words[i] : requote(words[i], masked);
      continue;
    }
    // A password written against its flag, as in mysql -pSecret: before the flag's name is read as a word.
    const against = /^-([A-Za-z])[^-]/.exec(v)?.[1];
    if (i > p && against && ((MYSQL.test(program) && against === 'p') || (program !== 'curl' && short[against] === 'all'))
      && !/^-(?:pass|passwd|password|passin|passout|port|proto|protocol|auth|askpass)$/i.test(v)) { out[i] = `-${against}${HIDDEN}`; continue; }
    if (program === 'openssl' && /^-[kK]$/.test(v) && /^(?:enc|aes|des|camellia|aria|chacha|sm4|bf|rc)/.test(does)) { out[i] = words[i]; hideAt(next); continue; }
    // name=value and --name=value, the whole value however it is quoted.
    const eq = /^(--?|\/)?([$A-Za-z_][\w.:$/@-]*?)=([\s\S]*)$/.exec(v);
    // "TOKEN=x psql ..." and "token=x&action=y" hold more than the secret: only it is hidden, below.
    const holdsMore = !!eq && (/^["']/.test(words[i]) && /[\s;&,]/.test(eq[3]) || /[&,;][\w.-]+=/.test(eq[3]));
    if (eq && !holdsMore && isSecretName(eq[2])) {
      if (eq[1] && /^secrets?$/i.test(eq[2]) && NAMES_SECRETS.has(program)) out[i] = words[i];
      else if (!isHarmlessValue(eq[3]) || /='\$[^']*'$/.test(words[i])) out[i] = `${eq[1] ?? ''}${eq[2]}=${HIDDEN}`;
      else if (/^\$\(|^`/.test(eq[3])) out[i] = maskWord(words[i], ctx);
      else out[i] = words[i];
      continue;
    }
    if (eq?.[1] === '--' && /^(?:proxy-)?user$/.test(eq[2])) { out[i] = `--${eq[2]}=${hideUser(eq[3])}`; continue; }
    // PowerShell: $env:TOKEN = "x".
    if (words[next] === '=' && isSecretName(v)) { if (/^["']/.test(words[i + 2] ?? '')) hideAt(i + 2); continue; }

    const flag = /^(--?|\/)([A-Za-z][\w-]*)$/.exec(v);
    if (flag && i > 0 && (flag[1] !== '/' || SLASH_FLAGS.has(program))) {
      const [, dash, name] = flag;
      if (/^(?:proxy-)?user$/.test(name) && ['curl', 'wget', 'http', 'https'].includes(program)) { hideAt(next, 'user'); continue; }
      if (/^(?:H|header|headers)$/.test(name) && next < words.length) {
        const h = HEADER.exec(value[next]);
        if (h && !isHarmlessValue(h[2].replace(/^(?:bearer|basic|token|apikey)\s+/i, ''))) { out[next] = requote(words[next], `${h[1]}: ${HIDDEN}`); continue; }
      }
      const secretFlag = isSecretName(name)
        && !(/^secrets?$/i.test(name) && NAMES_SECRETS.has(program));
      if (secretFlag && next < words.length && !/^--?[A-Za-z]/.test(value[next])) { hideAt(next); continue; }
      if (dash === '/' && name.toLowerCase() === 'rp') { hideAt(next); continue; }
    }
    // Short flags: -u x, -ux, and grouped as in curl -su x and zip -rP x.
    if (/^-[A-Za-z]/.test(v) && !v.startsWith('--')) {
      const at = [...v.slice(1)].findIndex(c => c in short);
      const group = program === 'curl' ? /^-[sSkLfvigIGNOaqRZj#0-9]*$/ : program === 'zip' || program === 'unzip' ? /^-[A-Za-z0-9]*$/ : /^-$/;
      if (at !== -1 && group.test(v.slice(0, at + 1))) {
        const how = short[v[at + 1]], attached = v.slice(at + 2);
        if (!attached) hideAt(next, how);
        else out[i] = v.slice(0, at + 2) + (how === 'user' ? hideUser(attached) : HIDDEN);
        continue;
      }
    }
    if (SLASH_FLAGS.has(program) && /^\/(?:pass|password|p):/i.test(v)) { out[i] = `${v.slice(0, v.indexOf(':') + 1)}${HIDDEN}`; continue; }
    // Somebody's login on a machine, and a repository's address, say where a command went.
    if (LOGIN_HOST.has(program) && /^[^@\s:/]+@[\w.-]+(?::.*)?$/.test(v)) { out[i] = keep(ctx, words[i]); continue; }
  }

  // Secrets given by their place in the command.
  const word = (n: number) => { let seen = -1; for (let i = p + 1; i < words.length; i++) if (!value[i].startsWith('-') && ++seen === n) return i; return -1; };
  const place = (i: number) => { if (i > p) hideAt(i); };
  if (program === 'vault' && rest[0] === 'login' && rest[1] && !rest[1].includes('=')) place(word(1));
  if (program === 'aws' && rest[0] === 'configure' && rest[1] === 'set' && isSecretName(rest[2] ?? '')) place(word(3));
  if (/^(?:npm|yarn|pnpm|git|pip|composer|gcloud|poetry|bundle|gem)$/.test(program) && /^config\b/.test(does)) { const i = value.findIndex(isSecretName); if (i > p) hideAt(i + 1); }
  if (program === 'net' && rest[0] === 'user') place(word(2));
  if (program === 'net' && rest[0] === 'use') for (let i = p + 2; i < words.length; i++) if (!/^(?:\/|\\|[A-Za-z]:$|\*$)/.test(value[i])) place(i);
  if (program === 'setx' && isSecretName(rest[0] ?? '')) place(word(1));
  if (program === 'htpasswd' && value.some(v => /^-\w*b/.test(v))) place(last(p));
  if (program === 'convertto-securestring') place(word(0));
  if (/^(?:sqlplus|rman|expdp|impdp|sqlldr)$/.test(program)) for (let i = p + 1; i < words.length; i++) if (/^[^/\s]+\/[^@\s]+(?:@|$)/.test(value[i]) && out[i] === null) out[i] = value[i].replace(/\/[^@\s]+/, `/${HIDDEN}`);
  if (/^smb|^rpcclient$|^crackmapexec$/.test(program)) for (let i = p + 1; i < words.length; i++) if (/%/.test(value[i]) && out[i] === null) out[i] = value[i].replace(/%.*/, `%${HIDDEN}`);
  // Commands whose job is to store a secret: the value they are given.
  if (/\bsecrets?\b|put-parameter|keyvault|\bvariable\b/.test(`${program} ${rest.slice(0, 2).join(' ')}`)) {
    for (let i = p + 1; i < words.length; i++) {
      if (/^(?:--value|--secret-string|--secret-binary|--body|-b|--data|--from-literal|--text)$/.test(value[i])) hideAt(i + 1);
      const eq = /^(--(?:value|secret-string|secret-binary|body|data|text)=|--from-literal=[^=]+=)/.exec(value[i]);
      if (eq && out[i] === null) out[i] = `${eq[1]}${HIDDEN}`;
      if (/^(?:fly|flyctl|heroku|doppler|railway|wrangler|vercel|netlify)$/.test(program) && /^\w+=/.test(value[i])) out[i] = value[i].replace(/=[\s\S]*/, `=${HIDDEN}`);
    }
  }
  if (program === 'heroku' && /^config:set/.test(does)) for (let i = p + 2; i < words.length; i++) if (/^\w+=/.test(value[i])) out[i] = value[i].replace(/=[\s\S]*/, `=${HIDDEN}`);
  // echo x | docker login --password-stdin
  if (/^(?:echo|printf|write-output|cat)$/.test(program) && READS_SECRET.test(pipedTo)) for (let i = p + 1; i < words.length; i++) if (!/^-\w$/.test(value[i]) && program !== 'cat') hideAt(i);

  return words.map((raw, i) => out[i] ?? maskWord(raw, ctx));
}

/** A whole command line: each simple command in it, with the operators and spaces as they were. */
function maskLine(text: string, ctx: Context): string {
  const tokens = tokenise(text);
  const out: string[] = [];
  let words: number[] = [];
  const flush = (end: number, afterHere: boolean) => {
    if (words.length) {
      let piped = '';
      if (tokens[end]?.raw === '|') { let j = end + 1; while (j < tokens.length && !['&&', '||', ';', '\n', '&'].includes(tokens[j].raw)) piped += tokens[j++].raw; }
      const masked = maskWords(words.map(i => tokens[i].raw), ctx, piped, afterHere);
      words.forEach((i, n) => { out[i] = masked[n]; });
    }
    words = [];
  };
  let afterHere = false;
  tokens.forEach((t, i) => {
    out[i] = t.raw;
    if (t.kind === 'word') { words.push(i); return; }
    if (t.kind === 'note') { out[i] = maskShapes(t.raw.replace(PROSE, `$1$2${HIDDEN}`)); return; }
    if (t.kind === 'op') { flush(i, afterHere); afterHere = t.raw === '<<<'; }
  });
  flush(tokens.length, afterHere);
  const line = out.join('');
  // The lines given to a program after << are its input (SQL, YAML, JSON), not shell words.
  const here = /<<-?\s*\\?["']?[\w-]+["']?[^\n]*\n/.exec(line);
  if (!here) return line;
  const body = here.index + here[0].length;
  return line.slice(0, body) + line.slice(body).split('\n').map(maskShapes).join('\n');
}

// ── What the rest of the app calls ──────────────────────────────────────────

/** Kept in a command, unlike in a prompt: which server it reached is the point of the record. The rest is covered above. */
const NOT_HERE = new Set(['ip_address', 'connection_string', 'generic_secret']);

export interface Masked { text: string; secret: boolean; personal: string[] }

function finish(original: string, masked: string, ctx: Context): Masked {
  const personal = detectPii(masked).filter(t => !NOT_HERE.has(t));
  const text = redactPii(masked, NOT_HERE).replace(/\uE000(\d+)\uE001/g, (_, n) => ctx.keeps[Number(n)]);
  return { text, secret: timesHidden(masked) > timesHidden(original), personal };
}
/** The part that is read, cut at a space so no value is left half there. */
const readable = (text: string) => {
  const t = text.replace(/[\uE000\uE001]/g, '').replace(LONG_RUN, LONG);
  if (t.length <= READ_CHARS) return t;
  const cut = t.slice(0, READ_CHARS);
  return cut.slice(0, Math.max(cut.search(/\s\S*$/), 0) || READ_CHARS);
};

/** Pure: a command line with its secrets and personal data hidden. */
export function maskCommand(text: string): Masked {
  const t = readable(text), ctx: Context = { keeps: [], depth: 0 };
  // A private key runs over several lines, so it goes before the text is split into words.
  return finish(t, maskLine(t.replace(PRIVATE_KEY, HIDDEN), ctx), ctx);
}

/** Pure: a path, an address, a search pattern or the AI's reason, with its secrets and personal data hidden. */
export function maskText(text: string): Masked {
  const t = readable(text);
  return finish(t, maskShapes(t.replace(PROSE, `$1$2${HIDDEN}`)), { keeps: [], depth: 0 });
}
