'use strict';
// The same failure in the same words as the Neovim plugin says it (nvim/lua/llembas/init.lua),
// and the comparing of versions. No `vscode` here.

/** The oldest LLeMbas CLI everything here works with (`_lembas/configure` on `serve --stdio`). */
const MIN_CLI = '2.0.0-beta.16';

const WORDS = {
  not_found: (command) =>
    `The LLeMbas CLI was not found: \`${command}\` is not a program this editor can start. Install the CLI, or set "LLeMbas: Command" (llembas.command) to its full path.`,
  cli_too_old: (has, needs) => `LLeMbas CLI ${has} is older than this needs (${needs} or newer), so parts of it will not work. Update the CLI: lembas update`,
  no_answer: (seconds) => `The LLeMbas CLI did not answer within ${seconds} seconds.`,
  not_logged_in: 'The LLeMbas CLI is not signed in to a server. Sign in with the command "LLeMbas: Sign In" (or `lembas login <server>` in a terminal), then try again.',
  signed_out: 'The server no longer accepts this computer\'s sign-in. Sign in with the command "LLeMbas: Sign In" (or `lembas login <server>` in a terminal), then try again.',
  client_too_old_for_server: (has, needs) =>
    `This extension (${has}) is older than your LLeMbas server asks for (${needs} or newer); the server may refuse parts of it. Update the extension.`,
  // These begin the sentence; what the CLI said follows.
  unreachable: 'The LLeMbas server cannot be reached',
  timeout: 'The LLeMbas server did not answer in time',
  tls_untrusted: "The LLeMbas server's certificate is not trusted on this computer",
  not_lembas: 'That address is not a LLeMbas server',
  server_too_old: 'The LLeMbas server is older than this LLeMbas CLI needs; update the server',
  client_too_old: 'The LLeMbas server needs a newer LLeMbas CLI; update the CLI (lembas update)',
  not_allowed: 'The server does not allow that',
  busy: 'The server is busy; try again in a moment',
  // Said by the editor itself, in one wording wherever it applies.
  working: 'LLeMbas is still working. Stop it first.',
  too_old: 'This LLeMbas CLI is too old for that. Update it: lembas update',
};
const WHOLE = new Set(['not_logged_in', 'signed_out']);
const SERVER_SAYS = new Set(['not_allowed', 'busy']);
const PREFIXES = new Set(['unreachable', 'timeout', 'tls_untrusted', 'not_lembas', 'server_too_old', 'client_too_old', 'not_allowed', 'busy']);

/** A version as numbers: `2.0.0-beta.10` is newer than `2.0.0-beta.9`, and `2.0.0` newer than both. */
function versionKey(v) {
  // Digits and dots, then perhaps `-` and a pre-release name, then perhaps `+` and build words:
  // anything else ("1.2.3junk") is no version. The Neovim plugin reads it the same way
  // (nvim/lua/llembas/init.lua); tests/rules/versions.json holds the cases both must answer alike.
  const m = /^v?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(String(v === undefined || v === null ? '' : v).trim());
  if (!m) return null;
  const key = m[1].split('.').slice(0, 3).map(Number);
  while (key.length < 3) key.push(0);
  const pre = m[2] || '';
  // A release is above its pre-releases; among those the name (alpha, beta, rc), then the number.
  key.push(pre ? 0 : 1, (/^[A-Za-z]+/.exec(pre) || [''])[0], Number((/(\d+)\D*$/.exec(pre) || [0, 0])[1]));
  return key;
}

/** -1, 0 or 1 as version `a` is older than, the same as, or newer than `b`; `null` when either is no version. */
function compareVersions(a, b) {
  const x = versionKey(a);
  const y = versionKey(b);
  if (!x || !y) return null;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

/**
 * The oldest version of this extension the signed-in server works with, as the CLI's hello
 * passes it on, or ''. The one place that knows where the field is.
 */
function minClient(initResult) {
  const lembas = initResult && initResult._meta && initResult._meta.lembas;
  return lembas && typeof lembas.min_client === 'string' ? lembas.min_client : '';
}

/** The code of a failure, where the CLI gives one (`data.reason`, `data.code`, or `code` of a turn's error). */
function codeOf(e) {
  if (!e || typeof e !== 'object') return '';
  const d = e.data && typeof e.data === 'object' ? e.data : {};
  if (typeof d.reason === 'string' && d.reason) return d.reason;
  if (typeof d.code === 'string' && d.code) return d.code;
  if (typeof e.code === 'string' && e.code) return e.code;
  // `session/new` refuses a computer that is not signed in with a sentence and no code.
  if (/not logged in/i.test(String(e.message || ''))) return 'not_logged_in';
  return '';
}

/** Whether a failure says that the CLI is not signed in to a server. */
function notSignedIn(e) {
  const code = codeOf(e);
  return code === 'not_logged_in' || code === 'signed_out';
}

/**
 * A failure in words for the person: a known code in its fixed words, with what the CLI said
 * where that adds something; anything else as the CLI said it.
 */
function say(e) {
  const said = String((e && typeof e === 'object' ? e.message : e) || '').replace(/\s+/g, ' ').trim();
  const code = codeOf(e);
  if (WHOLE.has(code)) return WORDS[code];
  if (!PREFIXES.has(code)) return said || 'it failed';
  if (!said) return WORDS[code] + '.';
  // A refusal the server put in words of its own is said in those.
  if (SERVER_SAYS.has(code)) return said;
  return WORDS[code] + ': ' + said;
}

module.exports = { MIN_CLI, WORDS, compareVersions, codeOf, notSignedIn, say, minClient };
