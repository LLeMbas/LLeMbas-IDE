'use strict';
// The agent: `lembas serve --stdio` as a child process, spoken to over the Agent Client Protocol
// (version 1). Everything about models, tools, permissions and the sign-in is the agent's own.
// No `vscode` here.
const { EventEmitter } = require('node:events');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Rpc, RpcError } = require('./rpc');
const { MIN_CLI, WORDS, compareVersions } = require('./words');

const PROTOCOL_VERSION = 1;
const START_TIMEOUT_MS = 10000; // how long the agent has to answer `initialize`
const KILL_AFTER_MS = 5000; // an agent that was asked to stop and is still there is killed
const STDERR_LINES = 40;

/**
 * The command to start: as set. A bare `lembas` that is not on this editor's PATH (an editor
 * started from the desktop does not always have the shell's) is looked for where the CLI's
 * installer puts it.
 */
function resolveCommand(command, env, home) {
  if (command !== 'lembas') return command;
  const dirs = String((env && env.PATH) || '').split(path.delimiter).filter(Boolean);
  const names = process.platform === 'win32' ? ['lembas.exe', 'lembas.cmd', 'lembas'] : ['lembas'];
  for (const dir of dirs) for (const name of names) if (isProgram(path.join(dir, name))) return command;
  const fallback = path.join(home || os.homedir(), '.local', 'bin', 'lembas');
  return isProgram(fallback) ? fallback : command;
}

function isProgram(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

class Agent extends EventEmitter {
  /**
   * @param {{ command: string, args?: string[], cwd?: string, env?: object, home?: string,
   *           clientInfo?: { name: string, version: string }, writeTextFile?: boolean,
   *           startTimeoutMs?: number, killAfterMs?: number,
   *           onRequest?: (method: string, params: any) => any }} options
   * Events: `notify (method, params)`, `stderr (text)`, `exit ({ code, signal, last, started })`.
   */
  constructor(options) {
    super();
    this.options = options;
    this.capabilities = new Set();
    this.info = null;
    this.version = '';
    this.ready = false;
    this.stopped = false;
    this.gone = false;
    this.stderr = [];
    this.proc = null;
    this.rpc = null;
    this.starting = null;
    this.killer = null;
  }

  /** Start the process and say hello. The same promise for every caller. */
  connect() {
    if (!this.starting) this.starting = this._start();
    return this.starting;
  }

  _keep(text) {
    for (const line of String(text).split(/\r?\n/)) if (line.trim()) this.stderr.push(line);
    while (this.stderr.length > STDERR_LINES) this.stderr.shift();
  }

  /** The last thing the agent wrote on stderr, or ''. */
  get lastWords() {
    return this.stderr.length ? this.stderr[this.stderr.length - 1] : '';
  }

  _start() {
    const o = this.options;
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (message) => {
        this.stopped = true;
        if (this.rpc) this.rpc.close(message);
        if (!settled) {
          settled = true;
          reject(new Error(message));
        }
      };
      const env = o.env || process.env;
      const command = resolveCommand(o.command, env, o.home);
      let proc;
      try {
        proc = childProcess.spawn(command, o.args || ['serve', '--stdio'], {
          cwd: o.cwd,
          env,
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
          windowsHide: true,
        });
      } catch (e) {
        this.gone = true;
        return fail(`${WORDS.not_found(o.command)} (${e.message})`);
      }
      this.proc = proc;
      this.rpc = new Rpc({
        write: (line) => proc.stdin.write(line),
        onRequest: (method, params) => {
          if (!o.onRequest) throw { code: -32601, message: 'Method not found: ' + method };
          return o.onRequest(method, params);
        },
        onNotify: (method, params) => this.emit('notify', method, params),
        onStray: (line) => {
          this._keep('[stdout] ' + line);
          this.emit('stderr', '[stdout] ' + line + '\n');
        },
      });
      proc.stdin.on('error', () => {});
      proc.stdout.on('data', (d) => this.rpc.feed(d));
      proc.stderr.on('data', (d) => {
        const text = d.toString('utf8');
        this._keep(text);
        this.emit('stderr', text);
      });
      proc.on('error', (e) => {
        this.gone = true;
        this._unkill();
        const why = e.code === 'ENOENT' || e.code === 'EACCES' ? WORDS.not_found(o.command) : `Could not start ${o.command}: ${e.message}.`;
        fail(why);
        this.emit('exit', { code: null, last: why, started: false });
      });
      proc.on('exit', (code, signal) => {
        const last = this.lastWords;
        const was = this.ready;
        this.ready = false;
        this.gone = true;
        this._unkill();
        fail(`the agent stopped (${signal || 'exit ' + code})${last ? ': ' + last : ''}`);
        this.emit('exit', { code, signal, last, started: was });
      });
      const limit = o.startTimeoutMs || START_TIMEOUT_MS;
      this.rpc
        .request(
          'initialize',
          {
            protocolVersion: PROTOCOL_VERSION,
            clientCapabilities: {
              // Unsaved text: reading always; writing only where the editor can put the text into the
              // open document and save it before it answers.
              fs: { readTextFile: true, writeTextFile: !!o.writeTextFile },
              // `protocol: 3`: LLeMbas CLI 2.0's own (question and plan cards come with 2 or later).
              // `show` with `media`: the show tool is offered to a client that says `show`, and
              // hands over files that are not text to one that also says `media`.
              _meta: { lembas: { protocol: 3, editor: true, media: true, show: true } },
            },
            clientInfo: o.clientInfo || { name: 'llembas-vscode', version: '0' },
          },
          limit,
        )
        .then(
          (r) => {
            if (settled) return;
            const lembas = (r && r._meta && r._meta.lembas) || {};
            this.capabilities = new Set(Array.isArray(lembas.capabilities) ? lembas.capabilities : []);
            this.info = r || {};
            this.version = r && r.agentInfo && typeof r.agentInfo.version === 'string' ? r.agentInfo.version : '';
            this.ready = true;
            settled = true;
            resolve(this);
          },
          (e) => {
            if (settled) return;
            const last = this.lastWords;
            this.stop();
            const what = e.timeout ? WORDS.no_answer(Math.round(limit / 1000)) : 'The agent refused to start: ' + e.message + '.';
            fail(what + (last ? ' Its last words: ' + last : ''));
          },
        );
    });
  }

  /** The sentence for a CLI older than this needs, or '' when it is new enough (or says no version). */
  get tooOld() {
    return this.version && compareVersions(this.version, MIN_CLI) === -1 ? WORDS.cli_too_old(this.version, MIN_CLI) : '';
  }

  has(capability) {
    return this.capabilities.has(capability);
  }

  request(method, params, timeoutMs) {
    if (!this.rpc || this.stopped) return Promise.reject(new RpcError({ code: -32000, message: 'the agent is not running' }));
    return this.rpc.request(method, params, timeoutMs);
  }

  notify(method, params) {
    if (this.rpc && !this.stopped) this.rpc.notify(method, params);
  }

  _unkill() {
    if (this.killer) clearTimeout(this.killer);
    this.killer = null;
  }

  /**
   * End the process: its input is closed (the CLI ends by itself then), it is asked to stop, and
   * one that is still there five seconds later is killed. Nothing is left running.
   */
  stop() {
    if (!this.proc || this.stopped) return;
    this.stopped = true;
    try {
      this.proc.stdin.end();
    } catch {
      // already closed
    }
    try {
      this.proc.kill('SIGTERM');
    } catch {
      // already gone
    }
    if (this.gone) return;
    const proc = this.proc;
    this.killer = setTimeout(() => {
      this.killer = null;
      try {
        proc.kill('SIGKILL');
      } catch {
        // already gone
      }
    }, this.options.killAfterMs || KILL_AFTER_MS);
    // The timer must not keep an editor that is closing alive.
    if (typeof this.killer.unref === 'function') this.killer.unref();
  }
}

module.exports = { Agent, PROTOCOL_VERSION, START_TIMEOUT_MS, resolveCommand };
