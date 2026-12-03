'use strict';
// The panel's page: a fixed skeleton with a strict Content-Security-Policy. The one frame holds
// everything — the conversation and, behind a strip of tabs, the sessions, the models, the
// settings, the account and the agent's status. Nothing a model or a server writes is ever part
// of this text; it reaches the page as messages and is drawn with `textContent`. What is written
// into the text here is the extension's own: the settings table's labels and the manifest's
// descriptions, escaped. No `vscode` here.

/** The views of the panel, in the order of the tab strip. `icon` is the path of a 16 px drawing. */
const TABS = [
  { id: 'chat', label: 'Chat', icon: 'M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z' },
  { id: 'sessions', label: 'Sessions', icon: 'M2.6 6.2A5.5 5.5 0 1 1 3.4 11M2.2 3.2v3h3M8 5v3l2 1.5' },
  { id: 'models', label: 'Models', icon: 'M8 2l5 2.8v6.4L8 14l-5-2.8V4.8zM3 4.8l5 2.8 5-2.8M8 7.6V14' },
  { id: 'autocomplete', label: 'Autocomplete', icon: 'M2.5 5h6M2.5 8h4M2.5 11h6M11.5 3.5v9M10 3.5h3M10 12.5h3' },
  { id: 'settings', label: 'Settings', icon: 'M2.5 4.5h2M8 4.5h5.5M2.5 8h6M12 8h1.5M2.5 11.5h1M7 11.5h6.5M6.2 3v3M10.2 6.5v3M5.2 10v3' },
  { id: 'account', label: 'Account', icon: 'M10.5 5.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM3 13.5c.6-2.6 2.6-4 5-4s4.4 1.4 5 4' },
  { id: 'status', label: 'Status', icon: 'M1.5 8h3L6 4l3 8 1.5-4h4' },
];
/** A pane that has no tab: it is only ever opened beside the conversation. */
const SHEETS = [{ id: 'files', label: 'Open a file' }];

function esc(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * One field of a form: four slots, always all four — label, control, hint, level — so that fields
 * side by side share their rows (the form's grid, `subgrid` in the field) whatever the text does.
 * `level` is where the value is kept; a field without levels still has the slot.
 */
function slots(id, label, control, hint, level) {
  return `<div class="field" data-field="${esc(id)}">
  <label class="f-label" for="${esc(id)}">${esc(label)}</label>
  <div class="f-control">${control}</div>
  <p class="f-hint" id="${esc(id)}-hint">${hint}</p>
  <div class="f-level">${level || ''}</div>
</div>`;
}

/** A setting of the table as a field. Its value is put in by the page's script, from a message. */
function settingField(f) {
  const id = 'set-' + f.id;
  const common = `id="${esc(id)}" data-setting="${esc(f.key)}" aria-describedby="${esc(id)}-hint"`;
  let control;
  if (f.control === 'toggle') control = `<input ${common} type="checkbox">`;
  else if (f.control === 'number') {
    control = `<input ${common} type="number" inputmode="numeric" step="1"${f.min !== null ? ` min="${esc(f.min)}"` : ''}${f.max !== null ? ` max="${esc(f.max)}"` : ''}>`;
  } else if (f.control === 'select') {
    control = `<select ${common}>${f.choices.map((c, i) => `<option value="${esc(c)}">${esc(f.choiceLabels[i])}</option>`).join('')}</select>`;
  } else if (f.control === 'longtext') {
    control = `<textarea ${common} rows="3" maxlength="${esc(f.maxLength)}" spellcheck="true"></textarea>`;
  } else {
    control = `<input ${common} type="text" maxlength="${esc(f.maxLength)}" spellcheck="false" autocomplete="off"${f.control === 'path' ? ' class="mono"' : ''}>`;
  }
  // Where the value is kept: a setting a folder may hold offers both levels; one of the machine's only the user's.
  const where = f.machine
    ? `<span class="f-fixed">User settings only: a folder cannot set this.</span><input type="hidden" id="${esc(id)}-level" value="user">`
    : `<select id="${esc(id)}-level" class="level" data-level-for="${esc(f.key)}" aria-label="Where “${esc(f.label)}” is saved"><option value="user">User</option><option value="workspace">Workspace</option></select>`;
  const level = `<span class="f-origin" id="${esc(id)}-origin"></span>${where}<button type="button" class="second" id="${esc(id)}-reset" data-reset="${esc(f.key)}" aria-label="Reset “${esc(f.label)}” at this level">Reset</button>`;
  return slots(id, f.label, control, `${esc(f.hint)} <span class="f-key">llembas.${esc(f.key)}</span>`, level);
}

/** The fields of one view, under their groups' headings. */
function settingForms(fields, view) {
  const mine = fields.filter((f) => f.view === view);
  const groups = [];
  for (const f of mine) if (!groups.includes(f.group)) groups.push(f.group);
  return groups
    .map((g) => `${g ? `<h3 class="group">${esc(g)}</h3>\n` : ''}<div class="form">\n${mine.filter((f) => f.group === g).map(settingField).join('\n')}\n</div>`)
    .join('\n');
}

function tabButton(t, first) {
  return `<button type="button" role="tab" id="tab-${t.id}" class="tab" data-view="${t.id}" aria-controls="view-${t.id}" aria-selected="${first ? 'true' : 'false'}" tabindex="${first ? '0' : '-1'}" title="${esc(t.label)}"><svg class="tab-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="${t.icon}" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg><span class="tab-label">${esc(t.label)}</span></button>`;
}

/** A pane: a heading, a way back to the conversation, and its body. */
function pane(id, label, body, tabbed) {
  const role = tabbed ? `role="tabpanel" aria-labelledby="tab-${id}"` : `role="region" aria-labelledby="h-${id}"`;
  return `<section id="view-${id}" class="view pane" data-pane="${id}" ${role} tabindex="-1" hidden>
<header class="pane-head">
  <h2 id="h-${id}" class="pane-title">${esc(label)}</h2>
  <button type="button" class="second pane-close" data-close="${id}" title="Back to the conversation (Esc)">Close</button>
</header>
<div class="pane-body">
${body}
</div>
</section>`;
}

/**
 * @param {{ cspSource: string, nonce: string, scriptUri: string, styleUri: string, logoUri?: string,
 *           fields?: ReturnType<import('./settings').fields> }} o
 */
function chatHtml(o) {
  // VS Code / VSCodium's `webview.cspSource` may list multiple space-separated origins
  // (e.g. "vscode-resource: https://*.vscode-cdn.net"); forbid quotes, angle brackets, semicolons and newlines.
  if (typeof o.cspSource !== 'string' || !o.cspSource.trim() || /["<>;\r\n]/.test(o.cspSource)) {
    throw new Error('unsafe cspSource for the chat page');
  }
  const uris = [o.nonce, o.scriptUri, o.styleUri];
  if (o.logoUri !== undefined && o.logoUri !== '') uris.push(o.logoUri);
  for (const v of uris) {
    if (typeof v !== 'string' || !v || /["<>\s]/.test(v)) throw new Error('unsafe value for the chat page');
  }
  const fields = Array.isArray(o.fields) ? o.fields : [];
  const csp = [
    "default-src 'none'",
    `img-src ${o.cspSource}`,
    `style-src ${o.cspSource}`,
    `script-src 'nonce-${o.nonce}'`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  const brandImg = o.logoUri ? `<img class="brand-logo" src="${o.logoUri}" alt="" width="18" height="18">` : '';
  const heroImg = o.logoUri ? `<img class="hero-logo" src="${o.logoUri}" alt="" width="44" height="44">` : '';

  const sessions = `<div class="pane-tools">
  <input id="sessions-filter" class="q-input" type="search" placeholder="Filter by title or model" aria-label="Filter the sessions" autocomplete="off" spellcheck="false">
  <button id="sessions-new" type="button">New session</button>
  <button id="sessions-refresh" type="button" class="second">Refresh</button>
</div>
<p id="sessions-status" class="pane-status" role="status" aria-live="polite"></p>
<div id="sessions-list" class="rows" role="list" aria-label="Earlier sessions in this folder"></div>`;

  const keep = (kind, label) =>
    `<select id="m-${kind}-keep" class="level" aria-label="Where the ${label} model is kept"><option value="account">Saved in my account</option><option value="window">This window only</option></select>`;
  const models = `<p id="models-status" class="pane-status" role="status" aria-live="polite"></p>
<div class="form">
${slots('m-session', 'This conversation', '<select id="m-session" aria-describedby="m-session-hint"></select>', 'The model of the session that is open, for that session only.', '')}
${slots('m-main', 'Chat and rewrite', '<select id="m-main" aria-describedby="m-main-hint"></select>', 'The model new sessions and rewrites start with.', keep('main', 'chat and rewrite'))}
${slots('m-autocomplete', 'Autocomplete', '<select id="m-autocomplete" aria-describedby="m-autocomplete-hint"></select>', 'The model that suggests as you type.', keep('autocomplete', 'autocomplete'))}
</div>
<div class="pane-actions">
  <button id="models-refresh" type="button" class="second">Read the list again</button>
</div>
<p id="models-effort" class="pane-note"></p>`;

  const autocomplete = `<p class="pane-note"><span id="ac-model-line">Autocomplete model: not read yet.</span> <button type="button" class="linkish" data-goto="models">Change the model</button></p>
${settingForms(fields, 'autocomplete')}`;

  const settings = `${settingForms(fields, 'settings')}
<p class="pane-note">Each of these is a setting of the editor (<span class="f-key">llembas.*</span>): what is changed here is written to your settings, and what is changed there shows here. <button type="button" class="linkish" id="open-settings-ui">Open the editor's Settings</button></p>`;

  const account = `<p id="account-who" class="pane-status" role="status" aria-live="polite">Not checked yet.</p>
<div id="account-flow" class="flow" aria-live="polite"></div>
<div class="form">
${slots('account-address', 'Server address', '<input id="account-address" type="text" inputmode="url" maxlength="2048" spellcheck="false" autocomplete="off" aria-describedby="account-address-hint">', 'The address you open LLeMbas at in the browser. The LLeMbas CLI keeps one sign-in for this computer: the terminal uses it too.', '')}
${fields.filter((f) => f.view === 'account').map(settingField).join('\n')}
</div>
<div class="pane-actions">
  <button id="account-signin" type="button">Sign in</button>
  <button id="account-signout" type="button" class="second">Sign out</button>
  <button id="account-refresh" type="button" class="second">Check again</button>
</div>`;

  const status = `<dl id="status-list" class="facts" aria-live="polite"></dl>
<div class="pane-actions">
  <button id="status-restart" type="button" title="Stops the agent and starts it again at once. The conversation shown stays; the next message starts a new session.">Restart the agent</button>
  <button id="status-refresh" type="button" class="second">Refresh</button>
</div>
<h3 class="group" id="status-problems-h">Problems</h3>
<div id="status-problems" class="rows" role="list" aria-labelledby="status-problems-h"></div>
<h3 class="group" id="status-stderr-h">What the agent last wrote</h3>
<pre id="status-stderr" class="stderr" tabindex="0" aria-labelledby="status-stderr-h"></pre>`;

  const files = `<input id="files-query" class="q-input" type="search" placeholder="Part of the file's name" aria-label="Part of the file's name" aria-controls="files-list" autocomplete="off" spellcheck="false">
<p id="files-status" class="pane-status" role="status" aria-live="polite"></p>
<div id="files-list" class="rows" role="listbox" aria-label="Files of the project"></div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${o.styleUri}">
<title>LLeMbas</title>
</head>
<body>
<nav class="tabs" aria-label="Views of LLeMbas">
<div id="tabs" class="tablist" role="tablist" aria-label="LLeMbas" aria-orientation="horizontal">
${TABS.map((t, i) => tabButton(t, i === 0)).join('\n')}
</div>
</nav>
<div id="stage" class="stage">
<section id="view-chat" class="view chat-view" data-pane="chat" role="tabpanel" aria-labelledby="tab-chat">
<div class="chrome">
<header class="bar">
  <div class="bar-top">
    <div class="brand">
      ${brandImg}
      <span id="conn-dot" class="dot" title="Agent status" role="img" aria-label="Agent status"></span>
      <span id="session-title" class="brand-title">LLeMbas</span>
    </div>
    <div class="bar-btns">
      <button id="compact" type="button" class="second icon-btn" title="Compact session context" hidden>Compact</button>
      <button id="sessions" type="button" class="second icon-btn" title="Earlier sessions, beside the conversation" aria-controls="view-sessions">History</button>
      <button id="new" type="button" class="icon-btn" title="Start a new session">New</button>
    </div>
  </div>
  <div class="bar-controls">
    <div class="select-wrap">
      <span id="mode-dot" class="dot mode-dot" aria-hidden="true"></span>
      <select id="mode" title="Mode (can be changed mid-turn)" aria-label="Mode"></select>
    </div>
    <button id="model-open" type="button" class="second model-btn" title="Models, beside the conversation" aria-controls="view-models"><span id="model-name" class="model-name">Model</span></button>
  </div>
</header>
<div id="team-bar" class="team-bar" hidden aria-live="polite"></div>
</div>
<main id="log" aria-label="Conversation" tabindex="-1">
  <section id="empty" class="empty">
    <div class="hero">
      ${heroImg}
      <div class="hero-title">LLeMbas</div>
      <div class="hero-sub">Waybread for the code ahead.</div>
    </div>
    <div class="starter-grid">
      <button type="button" class="starter" data-action="explain">Explain selection</button>
      <button type="button" class="starter" data-action="fix">Fix file problems</button>
      <button type="button" class="starter" data-action="addFile">Add @file</button>
      <button type="button" class="starter" data-action="sessions">Resume session</button>
    </div>
    <div class="hero-hints">
      <span class="hint-pill">@file</span>
      <span class="hint-pill">/command</span>
      <span class="hint-pill">Alt+\\ complete</span>
    </div>
  </section>
</main>
<footer>
  <div id="tasks" class="tasks" hidden role="group" aria-label="Waiting for you"></div>
  <div id="popup" class="popup" hidden role="listbox" aria-label="Files and commands"></div>
  <div id="attached" class="attached" hidden>
    <span id="attached-label" class="attached-label"></span>
    <button id="detach" type="button" class="plain" title="Do not send the selection" aria-label="Do not send the selection">×</button>
  </div>
  <div class="composer">
    <textarea id="prompt" rows="3" placeholder="Ask LLeMbas (@file, /command, Enter sends, Shift+Enter newline)" aria-label="Message to LLeMbas" aria-controls="popup" aria-autocomplete="list"></textarea>
    <div class="send">
      <div class="left-controls">
        <button id="add-file" type="button" class="second" title="Add a file of this project (@file)">@ File</button>
        <span id="working" class="working" hidden><span class="pulse-dot" aria-hidden="true"></span><span id="working-text">Working…</span></span>
        <span id="usage" class="usage" hidden></span>
      </div>
      <div class="actions">
        <button id="stop" type="button" class="second" hidden>Stop</button>
        <button id="send" type="button">Send</button>
      </div>
    </div>
  </div>
</footer>
</section>
${pane('sessions', 'Sessions', sessions, true)}
${pane('models', 'Models', models, true)}
${pane('autocomplete', 'Autocomplete', autocomplete, true)}
${pane('settings', 'Settings', settings, true)}
${pane('account', 'Account', account, true)}
${pane('status', 'Status', status, true)}
${pane('files', 'Open a file', files, false)}
</div>
<div id="announce" class="sr-only" role="status" aria-live="polite"></div>
<script nonce="${o.nonce}" src="${o.scriptUri}"></script>
</body>
</html>`;
}

module.exports = { chatHtml, TABS, SHEETS, settingField, slots, esc };
