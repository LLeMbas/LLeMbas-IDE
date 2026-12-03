'use strict';
// Signing in and out from the editor: `lembas login --json <address>` and `lembas logout`, run
// with the same program the extension starts as its agent. The command line is a list, never a
// shell's; the address is the person's own (nothing is predefined here); what the CLI prints is
// read as data. No `vscode` here.
const childProcess = require('node:child_process');

const KILL_AFTER_MS = 5000;

/** The events in a piece of `lembas login --json`'s output: one JSON object a line. */
function eventsOf(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const ev = JSON.parse(line);
      if (ev && typeof ev === 'object' && typeof ev.event === 'string') out.push(ev);
    } catch {
      // not an event
    }
  }
  return out;
}

/**
 * A reader of `lembas login --json`'s output as it arrives: the function returned takes the
 * pieces, and `onEvent(ev)` is called for every event on a line that has ended. A line cut in
 * two by the pipe is one line; what has no line break yet is not read. The same reading as the
 * Neovim plugin's (nvim/lua/llembas/login.lua); tests/rules/login_events.json holds the cases.
 */
function reader(onEvent) {
  let buffer = '';
  return (text) => {
    buffer += String(text || '');
    const nl = buffer.lastIndexOf('\n');
    if (nl < 0) return;
    const whole = buffer.slice(0, nl);
    buffer = buffer.slice(nl + 1);
    for (const ev of eventsOf(whole)) onEvent(ev);
  };
}

function lastLine(text) {
  const lines = String(text || '').split(/\r?\n/).filter((l) => l.trim());
  return lines.length ? lines[lines.length - 1] : '';
}

/** Whether two addresses name the same server (scheme and trailing slashes aside). */
function sameServer(a, b) {
  const bare = (s) => String(s || '').replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
  return bare(a) !== '' && bare(a) === bare(b);
}

/** A web address and nothing else: what may be handed to the browser, whatever the program printed. */
function webAddress(url) {
  return typeof url === 'string' && /^https?:\/\/[^\s]+$/.test(url) ? url : '';
}

function kill(proc, afterMs) {
  try {
    proc.kill('SIGTERM');
  } catch {
    // already gone
  }
  const t = setTimeout(() => {
    try {
      proc.kill('SIGKILL');
    } catch {
      // already gone
    }
  }, afterMs || KILL_AFTER_MS);
  if (typeof t.unref === 'function') t.unref();
  proc.once('exit', () => clearTimeout(t));
}

/**
 * Run `lembas <args>` and read its events as they come.
 * @param {{ command: string, args: string[], env?: object, onEvent?: (ev: object) => void, timeoutMs?: number, killAfterMs?: number }} o
 * @returns {{ done: Promise<{ code: number | null, events: object[], stdout: string, stderr: string, failed?: string }>, cancel: () => void }}
 */
function run(o) {
  let proc;
  const events = [];
  let stdout = '';
  let stderr = '';
  let timer = null;
  const feed = reader((ev) => {
    events.push(ev);
    if (o.onEvent) o.onEvent(ev);
  });
  const done = new Promise((resolve) => {
    try {
      proc = childProcess.spawn(o.command, o.args, { env: o.env || process.env, stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true });
    } catch (e) {
      return resolve({ code: null, events, stdout, stderr, failed: e.message });
    }
    proc.stdout.on('data', (d) => {
      const text = d.toString('utf8');
      stdout = (stdout + text).slice(-65536);
      feed(text);
    });
    proc.stderr.on('data', (d) => (stderr = (stderr + d.toString('utf8')).slice(-65536)));
    proc.on('error', (e) => resolve({ code: null, events, stdout, stderr, failed: e.code === 'ENOENT' || e.code === 'EACCES' ? 'not_found' : e.message }));
    proc.on('exit', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code, events, stdout, stderr });
    });
    if (o.timeoutMs) {
      timer = setTimeout(() => kill(proc, o.killAfterMs), o.timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    }
  });
  return { done, cancel: () => proc && kill(proc, o.killAfterMs) };
}

/**
 * The server this computer is signed in to now, or '': `lembas login --json` with no address
 * reads the one login there is anew, and says whose it is.
 */
async function current(command, env) {
  let found = '';
  const r = run({
    command,
    args: ['login', '--json'],
    env,
    timeoutMs: 15000,
    onEvent(ev) {
      if (ev.event === 'done' && typeof ev.base_url === 'string') found = ev.base_url;
      // A sign-in the server no longer takes is begun anew by the CLI: that it asks for a code
      // says there was one. It is not gone through with here.
      if (ev.event === 'code' && ev.instance && typeof ev.instance.base_url === 'string') {
        found = ev.instance.base_url;
        r.cancel();
      }
    },
  });
  await r.done;
  return found;
}

/**
 * Sign in to `address`. Resolves `{ ok: true, done }`, `{ ok: false, cancelled: true }` or
 * `{ ok: false, error: { message, code? } }`. `onCode(ev)` is the code to approve.
 * @param {{ command: string, address: string, ca?: string, env?: object, onCode?: (ev: object) => void, killAfterMs?: number }} o
 */
function signIn(o) {
  let cancelled = false;
  let settled = null;
  let expiry = null;
  const args = ['login', '--json', o.address];
  if (o.ca) args.push('--ca', o.ca);
  const r = run({
    command: o.command,
    args,
    env: o.env,
    killAfterMs: o.killAfterMs,
    onEvent(ev) {
      if (ev.event === 'code') {
        if (o.onCode) o.onCode(ev);
        // The CLI says when the code has run out; should it not, nothing waits for ever.
        const limit = (Number(ev.expires_in) > 0 ? Number(ev.expires_in) : 600) + 30;
        expiry = setTimeout(() => r.cancel(), limit * 1000);
        if (typeof expiry.unref === 'function') expiry.unref();
      } else if (ev.event === 'done') settled = settled || { ok: true, done: ev };
      else if (ev.event === 'error') settled = settled || { ok: false, error: { message: String(ev.message || 'the sign-in failed'), code: typeof ev.code === 'string' ? ev.code : undefined } };
    },
  });
  const result = r.done.then((out) => {
    if (expiry) clearTimeout(expiry);
    if (settled) return settled;
    if (cancelled) return { ok: false, cancelled: true };
    if (out.failed === 'not_found') return { ok: false, error: { message: '', code: 'not_found' } };
    return { ok: false, error: { message: lastLine(out.stderr) || out.failed || `the LLeMbas CLI ended (exit ${out.code})` } };
  });
  return {
    result,
    cancel() {
      cancelled = true;
      r.cancel();
    },
  };
}

/** Sign out of the one login there is. Resolves `{ ok, message }`: the CLI's own line. */
async function signOut(command, env) {
  const out = await run({ command, args: ['logout'], env, timeoutMs: 30000 }).done;
  if (out.code === 0) return { ok: true, message: lastLine(out.stdout) };
  return { ok: false, message: lastLine(out.stderr) || out.failed || `exit ${out.code}` };
}

module.exports = { eventsOf, reader, sameServer, webAddress, current, signIn, signOut };
