'use strict';
// The sign-in as the panel's Account view shows it: who this computer is signed in as, and a
// sign-in or sign-out under way, step by step. Every step that used to be a question of the
// editor's (which address, replace the login there is, sign out) is a state here that the page
// draws and answers. The work itself is `lembas login --json` and `lembas logout` (src/login.js).
// No `vscode` here.
const { EventEmitter } = require('node:events');
const loginModule = require('./login');
const { serverAddress } = require('./messages');
const { WORDS, say } = require('./words');

class Account extends EventEmitter {
  /**
   * @param {{ command: () => string, commandName?: () => string, ca?: () => string, env?: object,
   *           login?: typeof loginModule, killAfterMs?: number }} io
   * Events: `change`, `signedIn (done)`, `signedOut (message)`.
   */
  constructor(io) {
    super();
    this.io = io;
    this.login = io.login || loginModule;
    this.server = '';
    this.checked = false;
    this.checking = false;
    this.flow = null;
    this.run = null;
    this.step = 0; // a newer step makes an older one's late answer nothing
  }

  /** What the page is told. */
  state() {
    return { checked: this.checked, checking: this.checking, server: this.server, busy: !!this.run, flow: this.flow ? { ...this.flow } : null };
  }

  _set(flow) {
    this.flow = flow;
    this.emit('change');
  }

  _ca() {
    return String((this.io.ca && this.io.ca()) || '').trim();
  }

  async _current() {
    this.checking = true;
    this.emit('change');
    let now = '';
    try {
      now = await this.login.current(this.io.command(), this.io.env);
    } catch {
      now = '';
    }
    this.checking = false;
    this.checked = true;
    this.server = now;
    return now;
  }

  /** Read anew whose sign-in this computer has. */
  async refresh() {
    if (this.checking || this.run) return this.server;
    const now = await this._current();
    this.emit('change');
    return now;
  }

  /** Sign in to `address`. A sign-in there already is is asked about first (`confirm`). */
  async begin(address) {
    if (this.run) return false;
    const server = serverAddress(address);
    if (!server) {
      this._set({ stage: 'error', message: "Type your LLeMbas server's address: the one you open LLeMbas at in the browser." });
      return false;
    }
    const step = ++this.step;
    this.flow = { stage: 'checking', server };
    const now = await this._current();
    if (step !== this.step) return false;
    // The same server again, without a certificate: the CLI reads its login anew and replaces nothing.
    if (now && !(this.login.sameServer(now, server) && !this._ca())) {
      this._set({ stage: 'confirm', server, replaces: now });
      return false;
    }
    return this._run(server);
  }

  /** The answer to "replace the sign-in there is?": yes. */
  confirm() {
    if (this.run || !this.flow || this.flow.stage !== 'confirm') return false;
    return this._run(this.flow.server);
  }

  _run(server) {
    const step = ++this.step;
    const ca = this._ca();
    this._set({ stage: 'starting', server });
    const run = this.login.signIn({
      command: this.io.command(),
      address: server,
      ca: ca || undefined,
      env: this.io.env,
      killAfterMs: this.io.killAfterMs,
      onCode: (ev) => {
        if (step !== this.step) return;
        const where = String((ev.instance && (ev.instance.name || ev.instance.base_url)) || server);
        // Only a web address is ever handed to the browser, whatever the program printed.
        const url = this.login.webAddress(ev.verification_uri_complete) || this.login.webAddress(ev.verification_uri);
        const minutes = Number(ev.expires_in) > 0 ? Math.max(1, Math.round(Number(ev.expires_in) / 60)) : 0;
        this._set({ stage: 'code', server, where, code: String(ev.user_code || ''), page: String(ev.verification_uri || ''), canOpen: !!url, url, minutes });
      },
    });
    this.run = run;
    return run.result.then(
      (r) => this._ended(step, run, server, r),
      (e) => this._ended(step, run, server, { ok: false, error: { message: String((e && e.message) || e) } }),
    );
  }

  _ended(step, run, server, r) {
    if (this.run === run) this.run = null;
    if (step !== this.step) return false;
    if (r.ok) {
      this.server = String(r.done.base_url || server);
      this.checked = true;
      this._set({ stage: 'done', server: this.server, models: Number.isFinite(r.done.models) ? r.done.models : null });
      this.emit('signedIn', r.done);
      return true;
    }
    if (r.cancelled) {
      this._set({ stage: 'cancelled', server });
      return false;
    }
    const name = String((this.io.commandName && this.io.commandName()) || 'lembas');
    const why = r.error && r.error.code === 'not_found' ? WORDS.not_found(name) : say(r.error);
    this._set({ stage: 'error', server, message: 'Not signed in: ' + why });
    return false;
  }

  /** Stop the sign-in under way, or take back a question not yet answered. */
  cancel() {
    if (this.run) return this.run.cancel();
    this.step++;
    if (this.flow && this.flow.stage !== 'done' && this.flow.stage !== 'out') this._set(this.flow.stage === 'checking' ? { stage: 'cancelled', server: this.flow.server } : null);
    return undefined;
  }

  /** The address the page's "Open the approval page" button opens, or ''. */
  approvalUrl() {
    return this.flow && this.flow.stage === 'code' && this.flow.url ? this.flow.url : '';
  }

  /** Sign out: asked first, saying whose sign-in goes. */
  async askSignOut() {
    if (this.run) return false;
    const step = ++this.step;
    const now = await this._current();
    if (step !== this.step) return false;
    if (!now) this._set({ stage: 'note', message: 'This computer is not signed in to a server.' });
    else this._set({ stage: 'confirmOut', server: now });
    return !!now;
  }

  async confirmSignOut() {
    if (this.run || !this.flow || this.flow.stage !== 'confirmOut') return false;
    const step = ++this.step;
    const was = this.flow.server;
    this._set({ stage: 'leaving', server: was });
    const r = await this.login.signOut(this.io.command(), this.io.env);
    if (step !== this.step) return false;
    if (!r.ok) {
      this._set({ stage: 'error', server: was, message: 'Not signed out: ' + r.message });
      return false;
    }
    this.server = '';
    const message = r.message || `Signed out of ${was}.`;
    this._set({ stage: 'out', message });
    this.emit('signedOut', message);
    return true;
  }

  /** Put away a result that has been read. */
  dismiss() {
    if (this.run) return;
    this.step++;
    this._set(null);
  }

  dispose() {
    if (this.run) this.run.cancel();
  }
}

module.exports = { Account };
