'use strict';
// What the panel's page may say to the extension, as a schema. The page draws text a model wrote
// and is not trusted with any decision: every message is checked here — its type, the shape and
// the length of every field, every enumeration — and only what the schema names is passed on.
// A message that does not fit is dropped whole. No `vscode` here.

const str = (max, o) => ({ kind: 'string', max, ...(o || {}) });
const int = (min, max) => ({ kind: 'int', min, max });
const oneOf = (...values) => ({ kind: 'enum', values });
const bool = { kind: 'bool' };
const opt = (rule) => ({ ...rule, optional: true });

const TEXT = str(1000000, { filled: true });
const ID = str(200, { filled: true, line: true });
const CARD = str(40, { filled: true, line: true });

const SCHEMA = {
  // the conversation
  ready: {},
  send: { text: TEXT },
  steer: { text: TEXT },
  stop: {},
  new: {},
  compact: {},
  explain: {},
  fix: {},
  detach: {},
  copyCode: { text: str(1000000) },
  insertCode: { text: str(1000000) },
  searchFiles: { query: str(400, { line: true }), seq: int(0, 1000000000) },
  setMode: { id: ID },
  setModel: { id: ID },
  answer: { card: CARD, option: str(200, { line: true }) },
  answerQuestion: { card: CARD, answers: { kind: 'answers' } },
  dismissQuestion: { card: CARD },
  answerPlan: { card: CARD, outcome: oneOf('approve', 'revise', 'dismissed', 'dismiss'), value: opt(str(20000)) },
  showDiff: { card: CARD },
  openLink: { href: str(8192, { filled: true, line: true }) },
  openFile: { path: str(4096, { filled: true, line: true }), line: opt(int(1, 100000000)), soft: opt(bool) },
  openMedia: { key: str(40, { filled: true, line: true }) },
  // the other views
  load: { what: oneOf('config', 'models', 'sessions', 'account', 'status') },
  setSetting: { key: str(80, { filled: true, line: true }), value: { kind: 'setting' }, target: oneOf('user', 'workspace') },
  resetSetting: { key: str(80, { filled: true, line: true }), target: oneOf('user', 'workspace') },
  openSettingsUi: {},
  chooseModel: { kind: oneOf('main', 'autocomplete'), id: { kind: 'model' }, keep: oneOf('account', 'window') },
  resume: { id: ID },
  deleteSession: { id: ID },
  signIn: { address: str(2048, { filled: true, line: true }) },
  signInConfirm: {},
  signInCancel: {},
  openApproval: {},
  signOut: {},
  signOutConfirm: {},
  accountDismiss: {},
  restartAgent: {},
  // what an editor command left in the panel to be answered
  instruction: { id: CARD, text: str(20000, { filled: true }) },
  cancelTask: { id: CARD },
  proposal: { id: CARD, answer: oneOf('accept', 'reject', 'show') },
};

function fits(rule, v) {
  if (rule.kind === 'string') {
    if (typeof v !== 'string' || v.length > rule.max) return false;
    if (rule.filled && !v.trim()) return false;
    if (rule.line && /[\u0000-\u001f\u007f]/.test(v)) return false;
    return true;
  }
  if (rule.kind === 'int') return typeof v === 'number' && Number.isInteger(v) && v >= rule.min && v <= rule.max;
  if (rule.kind === 'enum') return typeof v === 'string' && rule.values.includes(v);
  if (rule.kind === 'bool') return typeof v === 'boolean';
  // A setting's value: one plain value; which, and in what range, the settings table says.
  if (rule.kind === 'setting') return typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 4096);
  // A model's id, or null for the server's own.
  if (rule.kind === 'model') return v === null || (typeof v === 'string' && v.trim() !== '' && v.length <= 300 && !/[\u0000-\u001f\u007f]/.test(v));
  // The answers to a question card: a short list of plain things, read again by the chat.
  if (rule.kind === 'answers') {
    if (!Array.isArray(v) || v.length > 32) return false;
    try {
      return JSON.stringify(v).length <= 200000;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * A message from the page, checked. Returns a new object holding only what the schema names, or
 * `null` when the message is not one the page may send.
 */
function validate(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.type !== 'string') return null;
  if (!Object.prototype.hasOwnProperty.call(SCHEMA, m.type)) return null;
  const schema = SCHEMA[m.type];
  const out = { type: m.type };
  for (const [name, rule] of Object.entries(schema)) {
    const v = m[name];
    if (v === undefined) {
      if (rule.optional) continue;
      return null;
    }
    if (!fits(rule, v)) return null;
    out[name] = rule.kind === 'answers' ? JSON.parse(JSON.stringify(v)) : v;
  }
  return out;
}

/**
 * A server's address as the person typed it, fit to be one argument of `lembas login`: one word,
 * and never something the program would read as an option. Returns the address or ''.
 */
function serverAddress(text) {
  const s = typeof text === 'string' ? text.trim() : '';
  if (!s || s.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(s) || s.startsWith('-')) return '';
  return s;
}

module.exports = { SCHEMA, validate, serverAddress };
