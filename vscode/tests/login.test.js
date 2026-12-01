'use strict';
// Signing in and out, against tests/fake_lembas.py: a stand-in `lembas` that writes the events
// the LLeMbas CLI writes (`lembas login --json`).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const login = require('../src/login');
const { say } = require('../src/words');
const { tempDir } = require('./helpers');

const LEMBAS = path.join(__dirname, '..', '..', 'tests', 'fake_lembas.py');

function rig(t) {
  const dir = tempDir(t);
  const state = path.join(dir, 'state.json');
  const log = path.join(dir, 'lembas.log');
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', FAKE_LEMBAS_STATE: state, FAKE_LEMBAS_LOG: log };
  const lines = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { dir, state, env, lines };
}

test('the events of a sign-in are read a line at a time; anything else is not an event', () => {
  assert.deepEqual(login.eventsOf('{"event":"code","user_code":"A"}\nnoise\n{"no":"event"}\n{"event":"done"}\n'), [{ event: 'code', user_code: 'A' }, { event: 'done' }]);
  assert.equal(login.sameServer('https://ai.example.org/', 'AI.example.org'), true);
  assert.equal(login.sameServer('https://ai.example.org', 'https://other.example.org'), false);
  assert.equal(login.sameServer('', ''), false);
  assert.equal(login.webAddress('https://ai.example.org/device?code=A'), 'https://ai.example.org/device?code=A');
  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'https://a b', undefined, 'command:x']) assert.equal(login.webAddress(bad), '', String(bad));
});

test('sign in: the code to approve, then done; the CLI is run as a command line of its own', async (t) => {
  const { env, lines, state } = rig(t);
  assert.equal(await login.current(LEMBAS, env), '', 'nobody is signed in yet');
  const codes = [];
  const r = await login.signIn({ command: LEMBAS, address: 'ai.example.org', env, onCode: (ev) => codes.push(ev) }).result;
  assert.equal(r.ok, true);
  assert.deepEqual([r.done.base_url, r.done.fresh, r.done.models], ['https://ai.example.org', true, 3]);
  assert.deepEqual(codes.map((c) => [c.user_code, c.verification_uri, c.verification_uri_complete, c.instance.name]), [['WAYB-READ', 'https://ai.example.org/device', 'https://ai.example.org/device?code=WAYB-READ', 'Example']]);
  assert.deepEqual(lines().pop(), ['login', '--json', 'ai.example.org']);
  assert.equal(await login.current(LEMBAS, env), 'https://ai.example.org', 'whose sign-in the computer has now');
  const again = await login.signIn({ command: LEMBAS, address: 'other.example.org', ca: '/etc/ssl/private-ca.pem', env }).result;
  assert.equal(again.ok, true);
  assert.deepEqual(lines().pop(), ['login', '--json', 'other.example.org', '--ca', '/etc/ssl/private-ca.pem']);
  assert.equal(JSON.parse(fs.readFileSync(state, 'utf8')).ca, '/etc/ssl/private-ca.pem');
});

test('sign in: an error is the CLI\'s message, in the shared words where it gives a code', async (t) => {
  const { env } = rig(t);
  const coded = await login.signIn({ command: LEMBAS, address: 'unreachable.example.org', env }).result;
  assert.equal(coded.ok, false);
  assert.equal(coded.error.code, 'unreachable');
  assert.equal(say(coded.error), 'The LLeMbas server cannot be reached: https://unreachable.example.org could not be reached (connection refused) — is the address right, and the server up?');
  const plain = await login.signIn({ command: LEMBAS, address: 'plain-unreachable.example.org', env }).result;
  assert.equal(plain.error.code, undefined);
  assert.match(say(plain.error), /^https:\/\/plain-unreachable\.example\.org could not be reached/);
});

test('sign in: a code that runs out ends the wait', async (t) => {
  const { env } = rig(t);
  const r = await login.signIn({ command: LEMBAS, address: 'expires.example.org', env }).result;
  assert.equal(r.ok, false);
  assert.equal(say(r.error), 'The LLeMbas server did not answer in time: the code ran out before it was approved — sign in again for a new one');
});

test('sign in: cancelling ends the program, and the sign-in there was stays', async (t) => {
  const { env, state } = rig(t);
  await login.signIn({ command: LEMBAS, address: 'ai.example.org', env }).result;
  let shown = false;
  const run = login.signIn({ command: LEMBAS, address: 'slow.example.org', env, onCode: () => (shown = true), killAfterMs: 300 });
  while (!shown) await new Promise((r) => setTimeout(r, 10));
  run.cancel();
  assert.deepEqual(await run.result, { ok: false, cancelled: true });
  assert.equal(JSON.parse(fs.readFileSync(state, 'utf8')).base_url, 'https://ai.example.org');
});

test('sign in: a program that is not there is said as that', async (t) => {
  const r = await login.signIn({ command: path.join(tempDir(t), 'no-lembas'), address: 'ai.example.org' }).result;
  assert.deepEqual(r, { ok: false, error: { message: '', code: 'not_found' } });
});

test('sign out: the CLI\'s own line; with nobody signed in, its refusal', async (t) => {
  const { env, state } = rig(t);
  assert.deepEqual(await login.signOut(LEMBAS, env), { ok: false, message: 'not logged in to any instance' });
  await login.signIn({ command: LEMBAS, address: 'ai.example.org', env }).result;
  assert.deepEqual(await login.signOut(LEMBAS, env), { ok: true, message: 'Signed out of example; its connection is removed.' });
  assert.ok(!fs.existsSync(state));
});
