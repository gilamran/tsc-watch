import { ChildProcess, fork } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import fsExtra from 'fs-extra';
import { run } from '../lib/runner';
import { normalizeWindowsCommand, quoteWindowsArg } from '../lib/shell';
import { waitFor } from './test-utils';

describe('Windows command line', () => {
  it('Should use backslashes only in the program path', () => {
    expect(normalizeWindowsCommand('./bin/tool --url http://a/b')).toBe('.\\bin\\tool --url http://a/b');
    expect(normalizeWindowsCommand('"./my bin/tool" a/b')).toBe('"./my bin/tool" a/b');
  });

  it('Should quote only the arguments that need it', () => {
    expect(quoteWindowsArg('--outDir')).toBe('--outDir');
    expect(quoteWindowsArg('C:\\src\\a.ts')).toBe('C:\\src\\a.ts');
    expect(quoteWindowsArg('my dir\\')).toBe('"my dir\\\\"');
    expect(quoteWindowsArg('a&calc')).toBe('"a&calc"');
    expect(quoteWindowsArg('')).toBe('""');
  });

  it('Should reject arguments that could break out of the quotes', () => {
    expect(() => quoteWindowsArg('a"&calc')).toThrow('Unsupported character');
    expect(() => quoteWindowsArg('a\ncalc')).toThrow('Unsupported character');
  });
});

describe('Running commands', () => {
  let dir: string;
  let out: string;
  let script: string;
  const output = () => (existsSync(out) ? readFileSync(out, 'utf8') : '');
  const lines = () => output().split('\n').filter(Boolean);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tsc-watch shell '));
    out = join(dir, 'out.txt');
    script = join(dir, 'log.js');
    writeFileSync(
      script,
      `require('fs').appendFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
    );
  });

  afterEach(() => fsExtra.removeSync(dir));

  it('Should keep quoted arguments together', async () => {
    run(`node "${script}" "hello world" "a&b" x`);
    await waitFor(() => lines().length === 1, 10000);
    expect(lines()).toEqual(['["hello world","a&b","x"]']);
  });

  it('Should run chained commands', async () => {
    run(`node "${script}" one && node "${script}" two`);
    await waitFor(() => lines().length === 2, 10000);
    expect(lines()).toEqual(['["one"]', '["two"]']);
  });

  it('Should run a program by relative path', async () => {
    const isWindows = process.platform === 'win32';
    const bin = join(process.cwd(), 'tmp-shell-bin');
    mkdirSync(bin, { recursive: true });
    try {
      writeFileSync(
        join(bin, isWindows ? 'tool.cmd' : 'tool'),
        isWindows ? `@node "${script}" %*\r\n` : `#!/bin/sh\nexec node "${script}" "$@"\n`,
        { mode: 0o755 },
      );
      run('./tmp-shell-bin/tool rel');
      await waitFor(() => lines().length === 1, 10000);
      expect(lines()).toEqual(['["rel"]']);
    } finally {
      fsExtra.removeSync(bin);
    }
  });

  it('Should kill every process of a chained command', async () => {
    const server = join(dir, 'server.js');
    writeFileSync(
      server,
      `require('fs').writeFileSync(${JSON.stringify(out)}, String(process.pid)); setInterval(() => {}, 1000);`,
    );
    const kill = run(`node -e "0" && node "${server}"`);
    await waitFor(() => output() !== '', 10000);
    const pid = Number(output());
    expect(() => process.kill(pid, 0)).not.toThrow();

    await kill();
    await waitFor(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    }, 5000);
  });

  describe('tsc-watch', () => {
    let watcher: ChildProcess;
    const start = (...args: string[]) => {
      writeFileSync(join(dir, 'a.ts'), 'export const a = 1;');
      writeFileSync(
        join(dir, 'tsconfig.json'),
        '{ "compilerOptions": { "outDir": "o", "types": [] }, "files": ["a.ts"] }',
      );
      const tscWatch = join(process.cwd(), 'dist', 'lib', 'tsc-watch.js');
      watcher = fork(tscWatch, ['--noClear', '-p', dir, ...args], { stdio: 'inherit' });
    };

    afterEach(async () => {
      const exited = new Promise((resolve) => watcher.on('exit', resolve));
      watcher.kill();
      await exited;
    });

    it('Should run onSuccess', async () => {
      start('--onSuccess', `node "${script}" done`);
      await waitFor(() => lines().length === 1, 20000);
      expect(lines()).toEqual(['["done"]']);
    });

    it('Should support compileCommand, with spaces in the arguments', async () => {
      start('--compileCommand', 'npx tsc', '--onSuccess', `node "${script}" done`);
      await waitFor(() => lines().length === 1, 20000);
      expect(lines()).toEqual(['["done"]']);
    });

    it('Should support a quoted path with spaces in compileCommand', async () => {
      const compiler = join(dir, 'my compiler.js');
      writeFileSync(compiler, `require(${JSON.stringify(require.resolve('typescript/lib/tsc.js'))});`);
      start('--compileCommand', `node "${compiler}"`, '--onSuccess', `node "${script}" done`);
      await waitFor(() => lines().length === 1, 20000);
      expect(lines()).toEqual(['["done"]']);
    });

    it('Should keep watching when the command is not found', async () => {
      const messages: string[] = [];
      start('--onSuccess', 'no-such-command-tsc-watch');
      watcher.on('message', (msg: string) => messages.push(msg));
      await waitFor(() => messages.includes('success'), 20000);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(watcher.exitCode).toBe(null);
    });
  });
});
