'use strict';
// The chat: one agent process, one session, and the transcript as a list of plain items the
// view draws. Everything the editor itself must do — show a diff, read an open document, take
// in a shown file — is a hook. No `vscode` here.
const { EventEmitter } = require('node:events');
const { promptParams } = require('./context');
const { MIN_CLI, WORDS, compareVersions, minClient, notSignedIn, say } = require('./words');

const DETAIL_MAX = 20000;
// How long a request may go unanswered. A turn has no limit (Stop ends it); what would leave
// the view waiting for ever has one.
const WAIT = { session: 60000, quick: 30000, mode: 15000, compact: 600000 };

/**
 * A progress object of the CLI (`phase` and its data) as the few words the view shows, or ''.
 * The same reading as the Neovim plugin's.
 */
function progressText(p) {
  if (!p || typeof p !== 'object' || typeof p.phase !== 'string') return '';
  const one = (v) => (typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, 80) : '');
  const text = p.phase.replace(/_/g, ' ');
  let more = '';
  if (p.phase === 'running_tool') more = one(p.what) || one(p.tool);
  else if (p.phase === 'loading_model' || p.phase === 'waiting_for_model') more = one(p.model);
  else if (p.phase === 'failed' || p.phase === 'stopped') more = one(p.reason);
  else if (p.phase === 'retrying') {
    more = one(p.reason);
    if (Number.isFinite(p.in)) more = (more ? more + ', ' : '') + `again in ${Math.max(0, Math.round(p.in))} s`;
  } else if (p.phase === 'queued' && Number.isFinite(p.ahead)) more = `${p.ahead} ahead`;
  else if (p.phase === 'waiting_for_subagents' && Number.isFinite(p.running)) more = `${p.running} running`;
  else if (p.phase === 'reading_prompt' && Number.isFinite(p.done) && p.total > 0) more = `${Math.floor((100 * p.done) / p.total)}%`;
  return more ? `${text}: ${more}` : text;
}

function sentence(text) {
  const s = String(text || '').trim();
  return s ? s[0].toUpperCase() + s.slice(1) + (/[.!?…]$/.test(s) ? '' : '.') : '';
}

/** An entry of `_lembas/files/search` (`{ path, kind }`), or `null` for anything else. */
function normalizeFileEntry(entry) {
  if (entry && typeof entry === 'object' && typeof entry.path === 'string' && entry.path) {
    return { path: entry.path.replace(/\/$/, ''), kind: entry.kind === 'dir' ? 'dir' : 'file' };
  }
  return null;
}

/** Normalize one answer for `_lembas/question` to the harness spec's Answer shape. */
function normalizeAnswer(a, question) {
  if (a === null || a === undefined) return { kind: 'skipped' };
  if (typeof a === 'object' && !Array.isArray(a) && typeof a.kind === 'string') {
    if (a.kind === 'options' && Array.isArray(a.labels)) {
      const labels = a.labels.map(String).filter(Boolean);
      return labels.length ? { kind: 'options', labels } : { kind: 'skipped' };
    }
    if ((a.kind === 'custom' || a.kind === 'back') && typeof a.text === 'string') {
      const text = a.text.trim();
      return text ? { kind: a.kind, text } : { kind: 'skipped' };
    }
    if (a.kind === 'skipped') return { kind: 'skipped' };
  }
  if (Array.isArray(a)) {
    const items = a.map(String).map((s) => s.trim()).filter(Boolean);
    if (!items.length) return { kind: 'skipped' };
    const known = new Set(((question && question.options) || []).map((o) => o.label));
    if (known.size && items.every((l) => known.has(l))) return { kind: 'options', labels: items };
    if (items.length === 1 && !known.has(items[0])) return { kind: 'custom', text: items[0] };
    return { kind: 'options', labels: items };
  }
  const text = String(a).trim();
  if (!text) return { kind: 'skipped' };
  const known = new Set(((question && question.options) || []).map((o) => o.label));
  if (known.has(text)) return { kind: 'options', labels: [text] };
  return { kind: 'custom', text };
}

function summarizeAnswer(a) {
  if (!a || a.kind === 'skipped') return 'Skipped';
  if (a.kind === 'options') return (a.labels || []).join(', ');
  if (a.kind === 'custom' || a.kind === 'back') return a.text || '';
  return '';
}

function extractTextContent(content) {
  return (Array.isArray(content) ? content : [])
    .map((c) => (c && c.type === 'content' && c.content && c.content.type === 'text' ? c.content.text : c && c.type === 'text' ? c.text : ''))
    .filter((t) => typeof t === 'string' && t)
    .join('\n');
}

class Chat extends EventEmitter {
  /**
   * @param {{ makeAgent: (o: { cwd: string, onRequest: Function }) => import('./agent').Agent,
   *           cwd: () => string,
   *           options?: () => { mode?: string, model?: string, showThoughts?: boolean },
   *           hooks?: { readTextFile?: Function, writeTextFile?: Function, showDiffs?: Function,
   *                     closeDiffs?: Function, showMedia?: Function, showText?: Function,
   *                     filesChanged?: Function },
   *           now?: () => number }} io
   * Events: `item (item)`, `reset`, `state`, `connected (agent)`, `stopped`, `editDelta (params)`, `stderr (text)`.
   */
  constructor(io) {
    super();
    this.io = io;
    this.hooks = io.hooks || {};
    this.now = io.now || Date.now;
    this.agent = null;
    this.failedAt = 0;
    this.items = [];
    this.nextItem = 1;
    this._clearSession();
    this.models = [];
    this.settings = null;
    this.lastStderr = []; // what the last agent wrote, kept after it is gone
    this.lastExit = '';
  }

  _clearSession() {
    this.session = null;
    this.sessionCwd = null;
    this.sessionStarting = null;
    this.failed = false;
    this.busy = false;
    this.modes = [];
    this.mode = null;
    this.model = null;
    this.effort = null;
    this.title = '';
    this.progress = '';
    this.usage = null;
    this.team = null;
    this.commands = [];
    this.said = null;
    this.planItem = null;
    this.tools = new Map();
    this.cards = new Map();
    this.questions = new Map();
    this.planCards = new Map();
  }

  options() {
    return (this.io.options && this.io.options()) || {};
  }

  // ---- the transcript -------------------------------------------------------------------

  add(item) {
    item.id = 'i' + this.nextItem++;
    this.items.push(item);
    this.emit('item', item);
    return item;
  }

  changed(item) {
    this.emit('item', item);
  }

  /** `action`: what the note offers to do about itself (`signIn`). */
  note(text, level, action) {
    this.said = null;
    const item = { kind: 'note', text: String(text) };
    if (level && level !== 'info') item.level = String(level);
    if (action) item.action = action;
    return this.add(item);
  }

  /** What the view needs besides the items. */
  state() {
    return {
      busy: this.busy,
      connected: !!(this.agent && this.agent.ready && !this.agent.stopped),
      session: !!this.session,
      title: this.title,
      mode: this.mode,
      modes: this.modes.map((m) => ({ id: String(m.id), name: String(m.name || m.id) })),
      model: this.model,
      effort: this.effort,
      models: this.models.filter((m) => !Array.isArray(m.for) || m.for.includes('main')).map((m) => ({ id: String(m.id), name: String(m.name || m.id) })),
      progress: this.progress,
      usage: this.usage,
      team: this.team,
      canSteer: !!(this.session && this.has('steer')),
      canCompact: !!(this.session && !this.busy && this.has('compact')),
      commands: this.commands,
    };
  }

  /** The agent as the Status view shows it: whether it runs, what it is, and what it last wrote. */
  status() {
    const agent = this.agent && !this.agent.stopped ? this.agent : null;
    const ready = !!(agent && agent.ready);
    const min = ready ? minClient(agent.info) : '';
    const mine = this.io.version || '';
    const lembas = (ready && agent.info && agent.info._meta && agent.info._meta.lembas) || {};
    return {
      agent: ready ? 'running' : agent ? 'starting' : this.startError ? 'failed' : 'stopped',
      cliVersion: ready ? agent.version : '',
      harness: typeof lembas.harness_spec === 'string' ? lembas.harness_spec : '',
      minCli: MIN_CLI,
      tooOld: ready ? agent.tooOld : '',
      minClient: min,
      clientTooOld: min && mine && compareVersions(mine, min) === -1 ? WORDS.client_too_old_for_server(mine, min) : '',
      startError: this.startError || '',
      lastExit: this.lastExit,
      stderr: (agent ? agent.stderr : this.lastStderr).slice(-40),
      session: !!this.session,
      busy: this.busy,
    };
  }

  // ---- the agent ------------------------------------------------------------------------

  /** A running agent that has answered `initialize`, or `null`. `quiet`: a failure is not written into the chat. */
  async connect(quiet) {
    if (this.agent && !this.agent.stopped) {
      try {
        return await this.agent.connect();
      } catch {
        return null;
      }
    }
    // An agent that was told to stop but has not gone yet: its session goes now, not when its
    // exit is heard — by then a new agent is the current one and the exit would be ignored.
    if (this.agent) this._retire(this.agent, null);
    // Completion asks at every pause in typing: a command that is not there is not tried each time.
    if (quiet && this.failedAt && this.now() - this.failedAt < 60000) return null;
    const agent = this.io.makeAgent({ cwd: this.io.cwd(), onRequest: (method, params) => this._onRequest(agent, method, params) });
    this.agent = agent;
    agent.on('notify', (method, params) => this._onNotify(agent, method, params));
    agent.on('stderr', (text) => this.emit('stderr', text));
    agent.on('exit', (e) => this._onExit(agent, e));
    try {
      await agent.connect();
      this.failedAt = 0;
      this.startError = null;
      // An older CLI is said once per agent.
      if (agent.tooOld) this.note(agent.tooOld, 'warn');
      // The signed-in server's own minimum for this extension, when the CLI passes one on: said once.
      const min = minClient(agent.info);
      const mine = this.io.version || '';
      if (min && mine && compareVersions(mine, min) === -1 && this.saidMin !== min) {
        this.saidMin = min;
        this.note(WORDS.client_too_old_for_server(mine, min), 'warn');
      }
      this.emit('connected', agent);
      this.emit('state');
      return agent;
    } catch (e) {
      if (this.agent === agent) this.agent = null;
      this.failedAt = this.now();
      this.startError = sentence(e.message);
      if (!quiet) this.note(this.startError, 'error');
      return null;
    }
  }

  _onExit(agent, e) {
    this._retire(agent, e);
  }

  /** The agent is gone, or going: everything that belonged to it is let go. Once per agent. */
  _retire(agent, e) {
    if (this.agent !== agent) return;
    const had = this.session !== null || this.sessionStarting !== null || this.busy;
    this.agent = null;
    this.lastStderr = Array.isArray(agent.stderr) ? agent.stderr.slice() : [];
    this.lastExit = e && e.started ? `The agent stopped (${e.signal ? 'signal ' + e.signal : 'exit ' + e.code})${e.last ? ': ' + e.last : '.'}` : '';
    for (const card of [...this.cards.values()]) this._settle(card, 'The agent stopped before this was answered.');
    for (const q of [...this.questions.values()]) this._settleQuestion(q, 'The agent stopped before this was answered.');
    for (const pl of [...this.planCards.values()]) this._settlePlan(pl, 'The agent stopped before this was answered.');
    this._clearSession();
    if (e && e.started && had) {
      this.note(`The agent stopped (${e.signal ? 'signal ' + e.signal : 'exit ' + e.code})${e.last ? ': ' + e.last : '.'}`, 'error');
      this.note('The next message starts it again. Status shows what it wrote.', 'info', 'status');
    } else if (!e && had && !this.quietRetire) this.note('The agent was stopped. The next message starts a new session.');
    this.emit('stopped');
    this.emit('state');
  }

  /** Stop the agent on purpose (another command, or the person asked). It starts again when needed. */
  stopAgent(quiet) {
    const agent = this.agent;
    if (!agent) return;
    agent.stop();
    this.quietRetire = !!quiet;
    try {
      this._retire(agent, null);
    } finally {
      this.quietRetire = false;
    }
  }

  /**
   * A failure in words for the person. One that says the CLI is not signed in also ends the
   * agent: one started before the sign-in is not asked to notice it, the next use starts anew.
   */
  words(e) {
    if (notSignedIn(e) && this.agent && !this.busy) this.stopAgent(true);
    return say(e);
  }

  /** A request of the editor's own (`_lembas/complete`, `_lembas/edit`, …). Rejects when the agent cannot be had. */
  async request(method, params, quiet, timeoutMs) {
    const agent = await this.connect(quiet);
    if (!agent) throw new Error(this.startError || 'the agent is not running');
    return agent.request(method, params, timeoutMs);
  }

  notify(method, params) {
    if (this.agent && this.agent.ready) this.agent.notify(method, params);
  }

  has(capability) {
    return !!(this.agent && this.agent.ready && this.agent.has(capability));
  }

  /** An open session, started when there is none. Resolves `false` when that failed (the chat says why). */
  ensureSession() {
    if (this.session) return Promise.resolve(true);
    if (this.sessionStarting) return this.sessionStarting;
    const starting = (async () => {
      let agent;
      let r;
      const cwd = this.io.cwd();
      for (let attempt = 0; ; attempt++) {
        agent = await this.connect(false);
        if (!agent) return false;
        const o = this.options();
        const meta = {};
        if (o.mode) meta.mode = o.mode;
        if (o.model) meta.model = o.model;
        try {
          r = await agent.request('session/new', { cwd, mcpServers: [], _meta: meta }, WAIT.session);
          break;
        } catch (e) {
          if (this.agent !== agent) return false;
          if (notSignedIn(e)) {
            // This agent may have started before the person signed in: a new one is asked once
            // before anything is said.
            this.stopAgent(true);
            if (attempt === 0) continue;
            this.note(say(e), 'error', 'signIn');
          } else this.note('No session: ' + sentence(say(e)), 'error');
          return false;
        }
      }
      if (this.agent !== agent || !r || typeof r.sessionId !== 'string') return false;
      this.session = r.sessionId;
      this.sessionCwd = cwd;
      const lembas = (r._meta && r._meta.lembas) || {};
      this.modes = (r.modes && Array.isArray(r.modes.availableModes) && r.modes.availableModes) || [];
      this.mode = (r.modes && r.modes.currentModeId) || lembas.mode || null;
      this.model = lembas.model || null;
      this.effort = typeof lembas.effort === 'string' ? lembas.effort : null;
      this.emit('state');
      if (agent.has('editor')) this.loadModels().catch(() => {});
      if (agent.has('commands')) this.loadCommands().catch(() => {});
      return true;
    })();
    this.sessionStarting = starting;
    const done = () => {
      if (this.sessionStarting === starting) this.sessionStarting = null;
    };
    starting.then(done, done);
    return starting;
  }

  /**
   * Send a prompt. `editor` is what the editor shows (`editorContext`), `label` how the
   * transcript names an attached selection. Resolves `false` when a turn already runs.
   */
  async send(text, with_) {
    if (this.busy) return false;
    const w = with_ || {};
    this.add({ kind: 'user', text, label: w.label || '' });
    this.said = 'user';
    this.busy = true;
    this.failed = false;
    this.progress = '';
    this.emit('state');
    try {
      if (!(await this.ensureSession())) return true;
      const agent = this.agent;
      try {
        const r = await agent.request('session/prompt', promptParams(this.session, text, w.editor, agent.has('editor')));
        const lembas = (r && r._meta && r._meta.lembas) || {};
        // The failure as the answer carries it, unless the event has said it already.
        if (lembas.error && typeof lembas.error === 'object' && typeof lembas.error.message === 'string' && !this.failed) {
          this.note('The turn failed: ' + sentence(say(lembas.error)), 'error');
        }
        if (typeof lembas.message === 'string' && lembas.message) this.note(lembas.message);
        if (typeof lembas.summary === 'string' && lembas.summary) this.note('Compacted: ' + lembas.summary);
        if (r && r.stopReason && r.stopReason !== 'end_turn') {
          this.note(r.stopReason === 'cancelled' ? 'Stopped.' : 'The turn ended: ' + String(r.stopReason).replace(/_/g, ' ') + '.');
        }
        // Messages sent while it worked that the turn ended before taking in: said, so they are not lost.
        if (Array.isArray(lembas.unsent) && lembas.unsent.length) {
          this.note('Not taken in before the turn ended (send again): ' + lembas.unsent.map(String).join(' | '), 'warn');
        }
      } catch (e) {
        // An agent that stopped has said so itself; anything else is the turn's own failure.
        if (this.agent === agent) this.note('The turn failed: ' + sentence(say(e)), 'error');
      }
      return true;
    } finally {
      this.busy = false;
      this.progress = '';
      this.said = null;
      this.emit('state');
    }
  }

  /** Steer a running turn with a follow-up note (`_lembas/steer`). */
  async steer(text) {
    if (!this.busy || !this.agent || !this.session || !this.has('steer')) return false;
    const trimmed = String(text || '').trim();
    if (!trimmed) return false;
    await this.agent.request('_lembas/steer', { sessionId: this.session, text: trimmed }, WAIT.mode);
    this.add({ kind: 'user', text: trimmed, label: 'sent while working' });
    return true;
  }

  /** Compact the session's conversation history (`_lembas/session/compact`). */
  async compact() {
    if (this.busy || !this.agent || !this.session) return false;
    const r = await this.agent.request('_lembas/session/compact', { sessionId: this.session }, WAIT.compact);
    const summary = r && typeof r.summary === 'string' ? r.summary.trim() : '';
    this.note(summary ? 'Session compacted: ' + summary : 'Session compacted.');
    return true;
  }

  /** Stop the running turn. Cards still open are answered as cancelled, as ACP asks. */
  stop() {
    if (!this.agent || !this.session || !this.busy) return;
    this.agent.notify('session/cancel', { sessionId: this.session });
    for (const card of [...this.cards.values()]) this._settle(card, 'Not answered: the turn was stopped.');
    for (const q of [...this.questions.values()]) this._settleQuestion(q, 'Not answered: the turn was stopped.');
    for (const pl of [...this.planCards.values()]) this._settlePlan(pl, 'Not answered: the turn was stopped.');
  }

  /** A new session; the old one stays in the agent's own store. Resolves `false` while a turn runs. */
  async newSession() {
    if (this.busy) return false;
    for (const card of [...this.cards.values()]) this._settle(card, 'Not answered.');
    for (const q of [...this.questions.values()]) this._settleQuestion(q, 'Not answered.');
    for (const pl of [...this.planCards.values()]) this._settlePlan(pl, 'Not answered.');
    const agent = this.agent;
    const models = this.models;
    const commands = this.commands;
    this._clearSession();
    this.agent = agent;
    this.models = models;
    this.commands = commands;
    this.items = [];
    this.emit('reset');
    this.emit('state');
    return true;
  }

  async setMode(id) {
    if (!(await this.ensureSession())) return false;
    await this.agent.request('session/set_mode', { sessionId: this.session, modeId: id }, WAIT.mode);
    this.mode = id;
    this.emit('state');
    return true;
  }

  /** The session's model, for this session only. */
  async setModel(id) {
    if (!(await this.ensureSession())) return false;
    const r = await this.agent.request('_lembas/configure', { sessionId: this.session, model: id }, WAIT.quick);
    this.model = (r && r.model) || id;
    if (r && typeof r.effort === 'string') this.effort = r.effort;
    this.emit('state');
    return true;
  }

  /** The models the sign-in offers, and the person's two settings (`_lembas/models`). */
  async loadModels(quiet) {
    const r = await this.request('_lembas/models', {}, quiet, WAIT.quick);
    this.models = r && Array.isArray(r.models) ? r.models.filter((m) => m && typeof m.id === 'string') : [];
    this.settings = { autocomplete: (r && r.autocomplete) || null, main: (r && r.main) || null };
    this.emit('state');
    return { models: this.models, ...this.settings };
  }

  /** Slash commands & skills available in this session (`_lembas/commands`). */
  async loadCommands() {
    if (!this.agent || !this.session) return [];
    const r = await this.agent.request('_lembas/commands', { sessionId: this.session }, WAIT.quick);
    const list = r && Array.isArray(r.commands) ? r.commands : [];
    this.commands = list
      .filter((c) => c && typeof c.name === 'string')
      .map((c) => ({
        name: String(c.name),
        description: String(c.description || ''),
        hint: String((c.input && c.input.hint) || ''),
        kind: String((c._meta && c._meta.lembas && c._meta.lembas.kind) || ''),
      }));
    this.emit('state');
    return this.commands;
  }

  /** Search the project's file index (`_lembas/files/search`). Returns `{ path, kind }[]`. */
  async searchFiles(query, limit) {
    const agent = await this.connect(true);
    if (!agent || !agent.has('files')) return [];
    const params = { query: String(query || ''), limit: limit || 30 };
    if (this.session) params.sessionId = this.session;
    else params.cwd = this.io.cwd();
    const r = await agent.request('_lembas/files/search', params, WAIT.quick);
    return (r && Array.isArray(r.files) ? r.files : []).map(normalizeFileEntry).filter(Boolean);
  }

  /** List previous sessions in this project (`_lembas/sessions/list`). */
  async listSessions(limit) {
    const r = await this.request('_lembas/sessions/list', { cwd: this.io.cwd(), limit: limit || 30 }, false, WAIT.quick);
    return r && Array.isArray(r.sessions) ? r.sessions : [];
  }

  /** Resume a previous session and replay its transcript (`_lembas/sessions/resume`). */
  async resumeSession(sessionId) {
    if (this.busy) return false;
    const agent = await this.connect(false);
    if (!agent) return false;
    const r = await agent.request('_lembas/sessions/resume', { sessionId }, WAIT.session);
    if (this.agent !== agent || !r || typeof r.sessionId !== 'string') return false;
    const models = this.models;
    this._clearSession();
    this.agent = agent;
    this.models = models;
    this.session = r.sessionId;
    this.sessionCwd = typeof r.cwd === 'string' && r.cwd ? r.cwd : this.io.cwd();
    this.title = typeof r.title === 'string' ? r.title : '';
    const lembas = (r._meta && r._meta.lembas) || {};
    this.modes = (r.modes && Array.isArray(r.modes.availableModes) && r.modes.availableModes) || [];
    this.mode = (r.modes && r.modes.currentModeId) || lembas.mode || null;
    this.model = lembas.model || null;
    this.effort = typeof lembas.effort === 'string' ? lembas.effort : null;
    this.items = [];
    const showThoughts = !!this.options().showThoughts;
    for (const turn of Array.isArray(r.turns) ? r.turns : []) {
      if (!turn || typeof turn !== 'object') continue;
      if (turn.role === 'user') {
        const att = Array.isArray(turn.attachments) && turn.attachments.length ? turn.attachments.map((a) => a.name).filter(Boolean).join(', ') : '';
        const label = turn.machine ? 'harness' : att;
        if ((typeof turn.text === 'string' && turn.text.trim()) || label) {
          this.items.push({ id: 'i' + this.nextItem++, kind: 'user', text: String(turn.text || ''), label });
        }
        continue;
      }
      if (turn.role === 'assistant') {
        if (showThoughts && typeof turn.reasoning === 'string' && turn.reasoning.trim()) {
          this.items.push({ id: 'i' + this.nextItem++, kind: 'thought', text: turn.reasoning });
        }
        for (const t of Array.isArray(turn.tools) ? turn.tools : []) {
          const out = typeof t.output === 'string' ? t.output : '';
          this.items.push({
            id: 'i' + this.nextItem++,
            kind: 'tool',
            toolCallId: String(t.id || 'h' + this.nextItem),
            title: String(t.name || 'tool'),
            toolKind: '',
            status: t.isError ? 'failed' : 'completed',
            output: out.length > DETAIL_MAX ? out.slice(0, DETAIL_MAX) + '\n…' : out,
            files: [],
            denied: false,
          });
        }
        if (typeof turn.text === 'string' && turn.text.trim()) {
          this.items.push({ id: 'i' + this.nextItem++, kind: 'agent', text: turn.text });
        }
      }
    }
    this.emit('reset');
    this.emit('state');
    if (agent.has('editor')) this.loadModels().catch(() => {});
    if (agent.has('commands')) this.loadCommands().catch(() => {});
    return true;
  }

  /**
   * Delete a stored session (`_lembas/session/delete`). The one that is open is let go of first.
   * Resolves `false` where this CLI cannot, or a turn runs in the session to delete.
   */
  async deleteSession(sessionId) {
    const agent = await this.connect(false);
    if (!agent || !agent.has('delete')) return false;
    if (sessionId === this.session && this.busy) return false;
    await agent.request('_lembas/session/delete', { sessionId }, WAIT.quick);
    if (this.agent === agent && sessionId === this.session) await this.newSession();
    return true;
  }

  /** Read the two saved model settings, or save `set` first (`_lembas/editor/settings`). */
  async editorSettings(set) {
    const r = await this.request('_lembas/editor/settings', set ? { set } : {}, false, WAIT.quick);
    this.settings = { autocomplete: (r && r.autocomplete) || null, main: (r && r.main) || null };
    return this.settings;
  }

  // ---- what the agent sends -------------------------------------------------------------

  _onNotify(agent, method, params) {
    if (this.agent !== agent || !params) return;
    if (method === 'session/update') {
      if (params.sessionId === this.session && params.update) this._onUpdate(params.update);
    } else if (method === '_lembas/edit/delta') {
      this.emit('editDelta', params);
    } else if (method === '_lembas/session/deleted') {
      // Deleted on this computer (the terminal's `/delete`): the conversation shown is gone.
      if (params.sessionId && params.sessionId === this.session && !this.busy) {
        this.newSession().then(() => this.note('This session was deleted on this computer. The next message starts a new one.'));
      }
    } else if (method === '_lembas/permission/settled') {
      for (const card of [...this.cards.values()]) {
        if (card.item.toolCallId === params.toolCallId) this._settle(card, 'Answered elsewhere, or no longer waited for.');
      }
      for (const q of [...this.questions.values()]) {
        if (q.item.toolCallId === params.toolCallId) this._settleQuestion(q, 'Answered elsewhere, or no longer waited for.');
      }
      for (const pl of [...this.planCards.values()]) {
        if (pl.item.toolCallId === params.toolCallId) this._settlePlan(pl, 'Answered elsewhere, or no longer waited for.');
      }
    } else if (method === '_lembas/event') {
      const ev = params.event;
      if (params.sessionId !== this.session || !ev) return;
      if (ev.type === 'model' && typeof ev.ref === 'string') {
        this.model = ev.ref;
        if (typeof ev.effort === 'string') this.effort = ev.effort;
        this.emit('state');
      } else if (ev.type === 'mode' && typeof ev.mode === 'string') {
        this.mode = ev.mode;
        this.emit('state');
      } else if (ev.type === 'title' && typeof ev.title === 'string') {
        this.title = ev.title;
        this.emit('state');
      } else if (ev.type === 'phase') {
        // The main agent's phase; a subagent's (`agent`) is the tree's to show.
        if (ev.agent !== undefined && ev.agent !== null) return;
        this.progress = progressText(ev.progress);
        this.emit('state');
      } else if (ev.type === 'error' && typeof ev.message === 'string' && ev.message.trim()) {
        // A turn that failed ends as any other does (`end_turn`): this is where it says why.
        this.failed = true;
        this.note('The turn failed: ' + sentence(say({ message: ev.message, code: ev.code })), 'error');
        this.busy = false;
        this.progress = '';
        this.emit('state');
      } else if (ev.type === 'usage' && ev.usage && typeof ev.usage === 'object' && !ev.child) {
        // The session's own requests; a subagent's (`child`) say nothing about this conversation.
        const input = Number(ev.usage.input) || 0;
        const output = Number(ev.usage.output) || 0;
        if (input || output) {
          this.usage = {
            input: (this.usage ? this.usage.input : 0) + input,
            output: (this.usage ? this.usage.output : 0) + output,
          };
          this.emit('state');
        }
      } else if (ev.type === 'tool_end' && typeof ev.id === 'string' && typeof ev.ms === 'number') {
        const item = this.tools.get(ev.id);
        if (item) {
          item.ms = Math.max(0, Math.round(ev.ms));
          this.changed(item);
        }
      } else if (ev.type === 'notice' && typeof ev.message === 'string' && ev.message.trim()) {
        this.note(ev.message, ev.level || 'info');
      } else if (ev.type === 'compacted' && typeof ev.summary === 'string' && ev.summary.trim()) {
        this.note('Context compacted: ' + ev.summary);
      } else if (ev.type === 'team') {
        this.team = ev.tree || null;
        this.emit('state');
      }
    }
  }

  _onUpdate(u) {
    const kind = u.sessionUpdate;
    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      const thought = kind === 'agent_thought_chunk';
      if (thought && !this.options().showThoughts) return;
      if (!u.content || u.content.type !== 'text' || typeof u.content.text !== 'string') return;
      const want = thought ? 'thought' : 'agent';
      if (this.said !== want || !this.current) {
        this.current = this.add({ kind: want, text: '' });
        this.said = want;
      }
      this.current.text += u.content.text;
      this.changed(this.current);
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      const id = String(u.toolCallId);
      let item = this.tools.get(id);
      const fresh = !item;
      if (!item) {
        item = { kind: 'tool', toolCallId: id, title: 'tool', toolKind: '', status: 'pending', files: [], output: '', denied: false };
        this.tools.set(id, item);
      }
      if (typeof u.title === 'string' && u.title) item.title = u.title;
      if (typeof u.kind === 'string' && u.kind) item.toolKind = u.kind;
      if (typeof u.status === 'string') item.status = u.status;
      if (u._meta && u._meta.lembas && u._meta.lembas.denied) item.denied = true;
      const files = diffItems(u.content).map((d) => d.path);
      if (files.length) item.files = [...new Set(files)];
      const textOut = extractTextContent(u.content);
      if (textOut) item.output = textOut.length > DETAIL_MAX ? textOut.slice(0, DETAIL_MAX) + '\n…' : textOut;
      this.said = 'tool';
      if (fresh) this.add(item);
      else this.changed(item);
      if (item.status === 'completed' && item.files.length && this.hooks.filesChanged) this.hooks.filesChanged(item.files);
    } else if (kind === 'plan') {
      const entries = Array.isArray(u.entries) ? u.entries : [];
      const structured = (u._meta && u._meta.lembas && u._meta.lembas.plan) || null;
      if (!entries.length && !structured) return;
      const done = entries.filter((e) => e && e.status === 'completed').length;
      const mapped = entries.map((e) => ({
        content: String((e && e.content) || ''),
        status: String((e && e.status) || 'pending'),
      }));
      const title = structured && typeof structured.title === 'string' ? structured.title : '';
      if (!this.planItem || !this.items.includes(this.planItem)) {
        this.planItem = this.add({ kind: 'plan', title, done, all: entries.length, entries: mapped });
      } else {
        this.planItem.title = title;
        this.planItem.done = done;
        this.planItem.all = entries.length;
        this.planItem.entries = mapped;
        this.changed(this.planItem);
      }
      this.said = 'tool';
    } else if (kind === 'current_mode_update') {
      if (typeof u.currentModeId === 'string') this.mode = u.currentModeId;
      this.emit('state');
    } else if (kind === 'available_commands_update') {
      const list = Array.isArray(u.availableCommands) ? u.availableCommands : [];
      this.commands = list
        .filter((c) => c && typeof c.name === 'string')
        .map((c) => ({
          name: String(c.name),
          description: String(c.description || ''),
          hint: String((c.input && c.input.hint) || ''),
          kind: String((c._meta && c._meta.lembas && c._meta.lembas.kind) || ''),
        }));
      this.emit('state');
    }
  }

  _onRequest(agent, method, params) {
    if (this.agent !== agent) throw { code: -32000, message: 'this client has moved on' };
    if (method === 'session/request_permission') return this._onPermission(params);
    if (method === '_lembas/question') return this._onQuestion(params);
    if (method === '_lembas/plan') return this._onPlan(params);
    if (method === 'fs/read_text_file') {
      if (!this.hooks.readTextFile) throw { code: -32601, message: 'Method not found: ' + method };
      return this.hooks.readTextFile(params);
    }
    if (method === 'fs/write_text_file') {
      if (!this.hooks.writeTextFile) throw { code: -32601, message: 'Method not found: ' + method };
      return Promise.resolve(this.hooks.writeTextFile(params)).then(() => ({}));
    }
    if (method === '_lembas/show') return this._onShow(agent, params);
    throw { code: -32601, message: 'Method not found: ' + method };
  }

  _onPermission(p) {
    const call = (p && p.toolCall) || {};
    const lembas = (p && p._meta && p._meta.lembas) || {};
    const options = (Array.isArray(p && p.options) ? p.options : [])
      .filter((o) => o && typeof o.optionId === 'string')
      .map((o) => ({ optionId: o.optionId, name: String(o.name || o.optionId), kind: String(o.kind || '') }));
    const diffs = diffItems(call.content);
    const text = extractTextContent(call.content);
    const subagent = lembas.subagent && typeof lembas.subagent.name === 'string' ? lembas.subagent.name : '';
    const item = this.add({
      kind: 'card',
      toolCallId: String(call.toolCallId || ''),
      title: String(call.title || lembas.tool || 'a tool'),
      tool: typeof lembas.tool === 'string' ? lembas.tool : '',
      subagent,
      reason: typeof lembas.reason === 'string' ? lembas.reason : '',
      detail: text.length > DETAIL_MAX ? text.slice(0, DETAIL_MAX) + '\n…' : text,
      files: diffs.map((d) => d.path),
      options,
      state: 'open',
      answer: '',
    });
    this.said = 'tool';
    return new Promise((resolve) => {
      const card = { item, resolve, diffs };
      this.cards.set(item.id, card);
      if (diffs.length && this.hooks.showDiffs) {
        try {
          this.hooks.showDiffs(item.id, diffs, item.title);
        } catch {
          // the card itself still asks
        }
      }
    });
  }

  _onQuestion(p) {
    const questions = (Array.isArray(p && p.questions) ? p.questions : []).map((q) => ({
      header: String((q && q.header) || ''),
      question: String((q && q.question) || ''),
      multiple: !!(q && q.multiple),
      options: (Array.isArray(q && q.options) ? q.options : []).map((o) => ({
        label: String((o && o.label) || ''),
        description: String((o && o.description) || ''),
        recommended: !!(o && o.recommended),
      })),
    }));
    const item = this.add({
      kind: 'question',
      toolCallId: String((p && p.toolCallId) || ''),
      why: typeof (p && p.why) === 'string' ? p.why : '',
      questions,
      state: 'open',
      answer: '',
    });
    this.said = 'tool';
    return new Promise((resolve) => {
      this.questions.set(item.id, { item, resolve });
    });
  }

  answerQuestion(cardId, answers) {
    const q = this.questions.get(cardId);
    if (!q) return false;
    this.questions.delete(cardId);
    const qs = q.item.questions || [];
    const list = (Array.isArray(answers) ? answers : []).map((a, i) => normalizeAnswer(a, qs[i]));
    q.item.state = 'answered';
    q.item.answer = list.map(summarizeAnswer).filter(Boolean).join(' · ') || 'Answered';
    this.changed(q.item);
    q.resolve({ outcome: 'answered', answers: list });
    return true;
  }

  dismissQuestion(cardId) {
    const q = this.questions.get(cardId);
    if (!q) return false;
    this._settleQuestion(q, 'Dismissed.');
    return true;
  }

  _settleQuestion(q, why) {
    this.questions.delete(q.item.id);
    q.item.state = 'settled';
    q.item.answer = why;
    this.changed(q.item);
    q.resolve({ outcome: 'dismissed' });
  }

  _onPlan(p) {
    const text = typeof (p && p.text) === 'string' ? p.text : '';
    const item = this.add({
      kind: 'plancard',
      toolCallId: String((p && p.toolCallId) || ''),
      path: typeof (p && p.path) === 'string' ? p.path : '',
      title: String((p && p.plan && p.plan.title) || 'Plan ready for approval'),
      text: text.length > DETAIL_MAX ? text.slice(0, DETAIL_MAX) + '\n…' : text,
      plan: (p && p.plan) || null,
      state: 'open',
      answer: '',
    });
    this.said = 'tool';
    return new Promise((resolve) => {
      this.planCards.set(item.id, { item, resolve });
    });
  }

  answerPlan(cardId, outcome, modeOrFeedback) {
    const pl = this.planCards.get(cardId);
    if (!pl) return false;
    this.planCards.delete(cardId);
    let reply;
    let label;
    if (outcome === 'approve') {
      const m = modeOrFeedback === 'manual' ? 'manual' : 'edit';
      reply = { outcome: 'approve', mode: m };
      label = m === 'manual' ? 'Approved (manual mode)' : 'Approved (edit mode)';
    } else if (outcome === 'revise') {
      const feedback = String(modeOrFeedback || '').trim();
      reply = { outcome: 'revise', feedback };
      label = feedback ? 'Revision requested: ' + feedback : 'Revision requested';
    } else {
      reply = { outcome: 'dismissed' };
      label = 'Dismissed';
    }
    pl.item.state = outcome === 'dismiss' || outcome === 'dismissed' ? 'settled' : 'answered';
    pl.item.answer = label;
    this.changed(pl.item);
    pl.resolve(reply);
    return true;
  }

  _settlePlan(pl, why) {
    this.planCards.delete(pl.item.id);
    pl.item.state = 'settled';
    pl.item.answer = why;
    this.changed(pl.item);
    pl.resolve({ outcome: 'dismissed' });
  }

  /** The person's answer to a card. */
  answer(cardId, optionId) {
    const card = this.cards.get(cardId);
    if (!card) return false;
    const option = card.item.options.find((o) => o.optionId === optionId);
    if (!option) return false;
    this._close(card, 'answered', option.name);
    card.resolve({ outcome: { outcome: 'selected', optionId } });
    return true;
  }

  /** Show a card's diffs again. */
  reshow(cardId) {
    const card = this.cards.get(cardId);
    if (card && card.diffs.length && this.hooks.showDiffs) this.hooks.showDiffs(cardId, card.diffs, card.item.title);
  }

  _settle(card, why) {
    this._close(card, 'settled', why);
    card.resolve({ outcome: { outcome: 'cancelled' } });
  }

  _close(card, state, answer) {
    this.cards.delete(card.item.id);
    card.item.state = state;
    card.item.answer = answer;
    this.changed(card.item);
    if (card.diffs.length && this.hooks.closeDiffs) {
      try {
        this.hooks.closeDiffs(card.item.id);
      } catch {
        // a tab that is already closed
      }
    }
  }

  async _onShow(agent, p) {
    if (!p || p.sessionId !== this.session) return { shown: false, reason: 'This is not the session the editor shows.' };
    if (typeof p.handle === 'string') {
      if (!this.hooks.showMedia) return { shown: false, reason: 'This editor cannot show files.' };
      const got = await this.hooks.showMedia(p, (q) => agent.request('_lembas/show/read', q));
      if (!got || !got.ok) {
        const reason = (got && got.reason) || 'The file could not be shown.';
        this.note(`${(got && got.name) || 'A file'} was not shown: ${reason}`, 'warn');
        return { shown: false, reason };
      }
      this.add({ kind: 'media', name: got.name, size: got.size, picture: !!got.picture, src: got.src || '', key: got.key || '', opens: !!got.open });
      this.said = 'tool';
      return { shown: true };
    }
    if (typeof p.text === 'string' && this.hooks.showText) {
      const r = await this.hooks.showText(p);
      if (r && r.shown) {
        this.note(`Shown: ${String(p.path || 'a file')}`);
        return { shown: true };
      }
      return { shown: false, reason: (r && r.reason) || 'The file could not be shown.' };
    }
    return { shown: false, reason: 'This editor cannot show that.' };
  }

  dispose() {
    if (this.agent) this.agent.stop();
  }
}

function diffItems(content) {
  const out = [];
  for (const c of Array.isArray(content) ? content : []) {
    if (c && c.type === 'diff' && typeof c.path === 'string' && typeof c.newText === 'string') {
      out.push({
        path: c.path,
        oldText: typeof c.oldText === 'string' ? c.oldText : null,
        newText: c.newText,
        deleted: !!(c._meta && c._meta.lembas && c._meta.lembas.deleted),
      });
    }
  }
  return out;
}

module.exports = { Chat, diffItems, normalizeFileEntry, normalizeAnswer, progressText };
