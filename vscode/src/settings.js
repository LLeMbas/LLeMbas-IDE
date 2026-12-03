'use strict';
// The settings, as the panel shows them. What a setting IS — its type, default, range, choices and
// whether a folder may set it — is read from the manifest (`contributes.configuration`), the one
// place the editor reads it from too. What is added here is only where the panel puts it and what
// it is called there. A setting the manifest has and this table has not still appears (under
// Settings, by its key), so nothing contributed can be missing from the panel; a test keeps the
// table complete. No `vscode` here.

const PREFIX = 'llembas.';
const VIEWS = ['autocomplete', 'settings', 'account'];
const CONTROLS = { toggle: 'boolean', number: 'number', select: 'string', text: 'string', path: 'string', longtext: 'string' };
// The longest text a setting takes from the panel.
const MAX_TEXT = { text: 200, path: 4096, longtext: 2000 };

/** key (without `llembas.`) -> where it is shown and how. `group` is a heading inside the view. */
const PRESENT = {
  'complete.auto': { view: 'autocomplete', group: '', label: 'Suggest as you type', control: 'toggle' },
  'complete.length': {
    view: 'autocomplete',
    group: '',
    label: 'How much to suggest',
    control: 'select',
    choices: { auto: 'As the server sets it', words: 'A few words', line: 'One line', block: 'A function or block', file: 'A long passage' },
  },
  'complete.maxTokens': { view: 'autocomplete', group: '', label: 'Longest suggestion, in tokens (0: as the length says)', control: 'number' },
  'complete.debounce': { view: 'autocomplete', group: '', label: 'Pause before asking (milliseconds)', control: 'number' },
  'complete.instructions': { view: 'autocomplete', group: '', label: 'Instructions for suggestions', control: 'longtext' },
  'chat.sendEditorContext': { view: 'settings', group: 'Chat', label: 'Send what the editor shows', control: 'toggle' },
  'chat.showThinking': { view: 'settings', group: 'Chat', label: "Show the model's thinking", control: 'toggle' },
  'chat.startMode': { view: 'settings', group: 'Chat', label: 'Mode a new session starts in', control: 'text' },
  'rewrite.openDiff': { view: 'settings', group: 'Rewrite', label: 'Open the diff beside the file', control: 'toggle' },
  'media.maxMegabytes': { view: 'settings', group: 'Shown files', label: 'Largest file taken from the agent (megabytes)', control: 'number' },
  command: { view: 'settings', group: 'Program', label: 'The LLeMbas CLI', control: 'path' },
  'login.caFile': { view: 'account', group: '', label: 'Certificate authority file', control: 'path' },
};

/** A manifest description as plain words: Markdown's code marks are taken away. */
function plain(text) {
  return String(text || '').replace(/`/g, '').replace(/\s+/g, ' ').trim();
}

/** A key as part of an element's id. */
function idOf(key) {
  return String(key).replace(/[^A-Za-z0-9]+/g, '-');
}

/**
 * Every contributed setting as a field of the panel, in the table's order, anything the table
 * does not know last.
 * @param {object} properties the manifest's `contributes.configuration.properties`
 */
function fields(properties) {
  const out = [];
  const known = Object.keys(PRESENT);
  const keys = Object.keys(properties || {})
    .filter((k) => k.startsWith(PREFIX))
    .map((k) => k.slice(PREFIX.length));
  keys.sort((a, b) => {
    const x = known.indexOf(a);
    const y = known.indexOf(b);
    return (x < 0 ? known.length : x) - (y < 0 ? known.length : y);
  });
  for (const key of keys) {
    const def = properties[PREFIX + key] || {};
    const type = def.type === 'boolean' || def.type === 'number' || def.type === 'integer' ? (def.type === 'integer' ? 'number' : def.type) : 'string';
    const p = PRESENT[key];
    const choices = Array.isArray(def.enum) ? def.enum.map(String) : null;
    let control = p ? p.control : type === 'boolean' ? 'toggle' : type === 'number' ? 'number' : choices ? 'select' : 'text';
    if (CONTROLS[control] !== type) control = type === 'boolean' ? 'toggle' : type === 'number' ? 'number' : 'text';
    if (choices && control !== 'select') control = 'select';
    out.push({
      key,
      id: idOf(key),
      view: p && VIEWS.includes(p.view) ? p.view : 'settings',
      group: p ? p.group : 'Other',
      label: p ? p.label : PREFIX + key,
      hint: plain(def.markdownDescription || def.description),
      type,
      control,
      choices,
      choiceLabels: choices ? choices.map((c) => (p && p.choices && p.choices[c]) || c) : null,
      min: typeof def.minimum === 'number' ? def.minimum : null,
      max: typeof def.maximum === 'number' ? def.maximum : null,
      maxLength: type === 'string' ? MAX_TEXT[control] || MAX_TEXT.text : null,
      default: def.default,
      // What starts or reaches a program is the machine's to say: never a folder's.
      machine: def.scope === 'machine' || def.scope === 'application' || def.scope === 'machine-overridable',
    });
  }
  return out;
}

/**
 * A write the panel asks for, checked: only a setting of the table, only a value of its declared
 * type and range, only at a level the setting has. Returns `{ ok: true, key, value, target }`
 * (`value` `undefined`: take the value at that level away) or `{ ok: false, why }`.
 * @param {ReturnType<typeof fields>} table
 * @param {{ key: unknown, value?: unknown, target?: unknown, reset?: boolean }} w
 */
function checkWrite(table, w) {
  if (!w || typeof w !== 'object' || typeof w.key !== 'string') return { ok: false, why: 'no setting is named' };
  const f = table.find((x) => x.key === w.key);
  if (!f) return { ok: false, why: 'not a setting of LLeMbas: ' + w.key.slice(0, 80) };
  const target = w.target === undefined ? 'user' : w.target;
  if (target !== 'user' && target !== 'workspace') return { ok: false, why: 'no such level' };
  if (target === 'workspace' && f.machine) return { ok: false, why: `${f.label}: set for this computer only, never by a folder` };
  if (w.reset === true) return { ok: true, key: f.key, value: undefined, target };
  const v = w.value;
  if (f.type === 'boolean') {
    if (typeof v !== 'boolean') return { ok: false, why: `${f.label}: on or off` };
    return { ok: true, key: f.key, value: v, target };
  }
  if (f.type === 'number') {
    if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isInteger(v)) return { ok: false, why: `${f.label}: a whole number` };
    if ((f.min !== null && v < f.min) || (f.max !== null && v > f.max)) return { ok: false, why: `${f.label}: from ${f.min} to ${f.max}` };
    return { ok: true, key: f.key, value: v, target };
  }
  if (typeof v !== 'string') return { ok: false, why: `${f.label}: a text` };
  if (v.length > f.maxLength) return { ok: false, why: `${f.label}: at most ${f.maxLength} characters` };
  if (f.choices) {
    if (!f.choices.includes(v)) return { ok: false, why: `${f.label}: one of ${f.choices.join(', ')}` };
    return { ok: true, key: f.key, value: v, target };
  }
  // A line break belongs in instructions only; no other control character belongs anywhere.
  const control = f.control === 'longtext' ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/;
  if (control.test(v)) return { ok: false, why: `${f.label}: no control characters` };
  return { ok: true, key: f.key, value: f.control === 'longtext' ? v : v.trim(), target };
}

/**
 * A setting as the panel is told it: the value in force, the level it comes from, and which
 * levels hold a value of their own.
 * @param {{ defaultValue?: any, globalValue?: any, workspaceValue?: any, workspaceFolderValue?: any } | undefined} inspected
 */
function levelsOf(field, inspected, effective) {
  const i = inspected || {};
  const has = (v) => v !== undefined;
  const from = has(i.workspaceFolderValue) ? 'folder' : has(i.workspaceValue) ? 'workspace' : has(i.globalValue) ? 'user' : 'default';
  let value = effective === undefined ? field.default : effective;
  if (field.type === 'boolean') value = !!value;
  else if (field.type === 'number') value = Number.isFinite(Number(value)) ? Number(value) : Number(field.default) || 0;
  else value = String(value === null || value === undefined ? '' : value).slice(0, field.maxLength);
  return { value, from, user: has(i.globalValue), workspace: has(i.workspaceValue) };
}

module.exports = { PREFIX, VIEWS, PRESENT, CONTROLS, fields, checkWrite, levelsOf, idOf, plain };
