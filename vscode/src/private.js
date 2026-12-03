'use strict';
// What is never sent along by itself: files that look like they hold secrets, files outside the
// project, and files the project's .gitignore leaves out. Used for what goes with a request
// without the person having pointed at it: pieces of other open files with a suggestion, and the
// names of the open tabs with a message. The same rules as the Neovim plugin's
// (nvim/lua/llembas/private.lua); tests/rules/private_files.json holds the cases both must
// answer alike. No `vscode` here.
const childProcess = require('node:child_process');

const ENV_EXAMPLES = new Set(['.env.example', '.env.sample', '.env.template']);
const NAMES = new Set(['.netrc', '_netrc', '.npmrc', '.pypirc', '.pgpass', '.htpasswd', '.git-credentials']);
const ENDINGS = new Set(['pem', 'key', 'p12', 'pfx', 'jks', 'keystore', 'ppk', 'kdbx', 'env']);
const KEY_NAMES = ['id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa'];
const DIRECTORIES = new Set(['.ssh', '.gnupg', '.aws', '.kube', '.docker', '.azure']);

const partsOf = (path) => String(path || '').replace(/\\/g, '/').split('/').filter(Boolean).map((p) => p.toLowerCase());

/**
 * Whether a file's name or place says it may hold secrets: `.env` and `.env.*` (not the
 * `.example`, `.sample` and `.template` ones), `*.env`, key and certificate stores (`*.pem`,
 * `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `*.ppk`, `*.kdbx`), SSH key names (`id_rsa*`,
 * `id_ed25519*`, `id_ecdsa*`, `id_dsa*`), `.netrc`, `.npmrc`, `.pypirc`, `.pgpass`, `.htpasswd`,
 * `.git-credentials`, `credentials*`, `secrets.*`, `secret.*`, and anything under `.ssh/`,
 * `.gnupg/`, `.aws/`, `.kube/`, `.docker/` or `.azure/`.
 */
function looksSecret(path) {
  const parts = partsOf(path);
  const base = parts[parts.length - 1];
  if (!base) return false;
  if (parts.slice(0, -1).some((p) => DIRECTORIES.has(p))) return true;
  if (base === '.env' || (base.startsWith('.env.') && !ENV_EXAMPLES.has(base))) return true;
  if (NAMES.has(base)) return true;
  const ending = /\.([^.]+)$/.exec(base);
  if (ending && ENDINGS.has(ending[1])) return true;
  if (KEY_NAMES.some((k) => base.startsWith(k))) return true;
  if (base.startsWith('credentials')) return true;
  return base.startsWith('secrets.') || base.startsWith('secret.');
}

/** A path with `.` and `..` worked out and one kind of slash, or '' when it is not absolute. */
function absolute(path) {
  let p = String(path || '').replace(/\\/g, '/');
  const drive = (/^([A-Za-z]:)\//.exec(p) || ['', ''])[1];
  if (drive) p = p.slice(2);
  if (!p.startsWith('/')) return '';
  const out = [];
  for (const part of p.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return drive.toLowerCase() + '/' + out.join('/');
}

/** Whether `path` is a file inside one of the folders `roots` (never a folder itself, and never "inside" the root of the disk). */
function inside(path, roots) {
  const p = absolute(path);
  if (!p) return false;
  for (const root of roots || []) {
    const r = absolute(root);
    if (r && r !== '/' && !/^[a-z]:\/$/.test(r) && p.startsWith(r + '/')) return true;
  }
  return false;
}

/**
 * What the project's .gitignore leaves out, asked of git once a file. Without git, or outside a
 * repository, nothing is ignored.
 */
class Ignored {
  /** @param {{ run?: (dir: string, file: string) => Promise<boolean> }} [io] */
  constructor(io) {
    this.answers = new Map(); // path -> boolean | Promise<boolean>
    this.run = (io && io.run) || Ignored.git;
  }

  static git(dir, file) {
    return new Promise((resolve) => {
      try {
        // 0: ignored. 1: not. Anything else: no repository there, or git is not installed.
        childProcess.execFile(
          'git',
          ['-C', dir, 'check-ignore', '-q', '--', file],
          { timeout: 5000, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } },
          (err) => resolve(!err),
        );
      } catch {
        resolve(false);
      }
    });
  }

  /** `true` or `false` once git has answered, `undefined` while it has not (the question is then on its way). */
  known(path) {
    const a = this.answers.get(path);
    if (typeof a === 'boolean') return a;
    if (!a) this.check(path).then(undefined, () => {});
    return undefined;
  }

  /** Ask (once), and wait for the answer. */
  check(path) {
    const a = this.answers.get(path);
    if (typeof a === 'boolean') return Promise.resolve(a);
    if (a) return a;
    const dir = String(path).replace(/[\\/][^\\/]*$/, '') || '/';
    const asking = Promise.resolve(this.run(dir, path)).then(
      (v) => {
        this.answers.set(path, !!v);
        return !!v;
      },
      () => {
        this.answers.set(path, false);
        return false;
      },
    );
    this.answers.set(path, asking);
    return asking;
  }

  /** A .gitignore changed, or the folders did: what git said before is asked again. */
  forget() {
    this.answers.clear();
  }
}

/**
 * Whether a file other than the one being worked on may go along by itself, by what is known
 * now: inside the project, not secret by its name, and known not to be ignored.
 */
function maySend(path, roots, ignored) {
  if (!inside(path, roots) || looksSecret(path)) return false;
  return ignored ? ignored.known(path) === false : true;
}

module.exports = { looksSecret, inside, maySend, Ignored };
