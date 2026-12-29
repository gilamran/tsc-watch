import { spawn } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import fsExtra from 'fs-extra';
import { TscWatchClient } from '../client';
import { wait, waitFor } from './test-utils';

const TSC_WATCH = join(process.cwd(), 'dist', 'lib', 'tsc-watch.js');
const VALID = 'export const a = 1;\n';
const INVALID = 'export const a: string = 1;\n';
const TIMEOUT = 20000;

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('Commands', () => {
  let dir: string;
  let client: TscWatchClient;
  let exited: Promise<void>;
  let pids: number[];

  const source = (code: string) => writeFileSync(join(dir, 'a.ts'), code);
  const read = (name: string) => {
    const file = join(dir, `${name}.txt`);
    return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  };
  const runs = (name: string) => read(name).map(Number);
  const waitForRuns = (name: string, count: number) =>
    waitFor(() => runs(name).length >= count, TIMEOUT);

  // Both write their pid to NAME.txt. `once` exits right away, `server` keeps running
  const once = (name: string) => `node "${join(dir, 'once.js')}" ${name}`;
  const server = (name: string) => `node "${join(dir, 'server.js')}" ${name}`;

  const start = (...args: string[]) => {
    client.start('--noClear', '-p', dir, ...args);
    exited = new Promise((resolve) => client.on('exit', () => resolve()));
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tsc-watch commands '));
    const log = `require('fs').appendFileSync(require('path').join(__dirname, process.argv[2] + '.txt'), process.pid + '\\n');`;
    writeFileSync(join(dir, 'once.js'), log);
    writeFileSync(join(dir, 'server.js'), `${log} setInterval(() => {}, 1000);`);
    writeFileSync(
      join(dir, 'tsconfig.json'),
      '{ "compilerOptions": { "outDir": "out", "types": [] }, "files": ["a.ts"] }',
    );
    source(VALID);
    client = new TscWatchClient(TSC_WATCH);
    pids = [];
  });

  afterEach(async () => {
    ['server', 'first', 'success', 'failure', 'emit'].forEach((name) => pids.push(...runs(name)));
    (client as any).tsc.kill();
    await exited;
    client.kill();
    pids.filter(isAlive).forEach((pid) => process.kill(pid, 'SIGKILL'));
    await wait(200);
    fsExtra.removeSync(dir);
  });

  const commands: [string, () => string][] = [
    ['a single command', () => server('server')],
    ['a chained command', () => `${once('before')} && ${server('server')}`],
  ];

  it.each(commands)('Should restart %s after a rebuild', async (_name, command) => {
    start('--onSuccess', command());
    await waitForRuns('server', 1);
    source(VALID + VALID.replace('a', 'b'));
    await waitForRuns('server', 2);

    const [first, second] = runs('server');
    expect(isAlive(first)).toBe(false);
    expect(isAlive(second)).toBe(true);
  });

  it('Should run onFirstSuccess once and keep it running', async () => {
    start('--onFirstSuccess', server('first'), '--onSuccess', once('success'));
    await waitForRuns('success', 1);
    await waitForRuns('first', 1);
    source(VALID + 'export const b = 2;\n');
    await waitForRuns('success', 2);

    expect(runs('first')).toHaveLength(1);
    expect(isAlive(runs('first')[0])).toBe(true);
  });

  it('Should run onFailure on errors, and onSuccess once they are fixed', async () => {
    source(INVALID);
    start('--onSuccess', once('success'), '--onFailure', server('failure'));
    await waitForRuns('failure', 1);
    expect(runs('success')).toHaveLength(0);

    source(VALID);
    await waitForRuns('success', 1);
    expect(isAlive(runs('failure')[0])).toBe(false);
  });

  it('Should run onCompilationStarted, onCompilationComplete and onEmit', async () => {
    start(
      '--listEmittedFiles',
      '--onCompilationStarted',
      once('started'),
      '--onCompilationComplete',
      once('complete'),
      '--onEmit',
      once('emit'),
    );
    await Promise.all(['started', 'complete', 'emit'].map((name) => waitForRuns(name, 1)));
  });

  it('Should run onSuccess again when the client asks for it', async () => {
    start('--onSuccess', server('server'));
    await waitForRuns('server', 1);
    client.runOnSuccessCommand();
    await waitForRuns('server', 2);

    const [first, second] = runs('server');
    expect(isAlive(first)).toBe(false);
    expect(isAlive(second)).toBe(true);
  });

  it('Should leave one process running when asked to run again twice in a row', async () => {
    start('--onSuccess', server('server'));
    await waitForRuns('server', 1);
    client.runOnSuccessCommand();
    client.runOnSuccessCommand();
    await waitForRuns('server', 2);
    await wait(1500); // time for an extra process to show up
    expect(runs('server').filter(isAlive)).toHaveLength(1);
  });

  it('Should emit exit with the exit code of the compiler, with --noWatch', async () => {
    source(INVALID);
    const onExit = jest.fn();
    client.on('exit', onExit);
    start('--noWatch');
    await waitFor(() => onExit.mock.calls.length === 1, TIMEOUT);
    expect(onExit).toHaveBeenCalledWith(2, null);
  });

  // Windows has no signals: killing tsc-watch ends it before it can clean up
  const itWithSignals = process.platform === 'win32' ? it.skip : it;
  const options: [string, string][] = [
    ['--onFirstSuccess', 'first'],
    ['--onSuccess', 'success'],
    ['--onEmit', 'emit'],
  ];

  itWithSignals.each(options)('Should stop %s when tsc-watch is stopped', async (option, name) => {
    start(option, `${once('before')} && ${server(name)}`);
    await waitForRuns(name, 1);
    const [pid] = runs(name);
    expect(isAlive(pid)).toBe(true);

    (client as any).tsc.kill('SIGTERM');
    await exited;
    await waitFor(() => !isAlive(pid), 3000).catch(() => {});
    expect(isAlive(pid)).toBe(false);
  });
});

describe('Exit code with --noWatch', () => {
  const exitCodes: [string, string, number][] = [
    ['0 when the compilation succeeds', VALID, 0],
    ['the exit code of the compiler when it fails', INVALID, 2],
  ];

  it.each(exitCodes)('Should be %s', async (_name, code, expected) => {
    const dir = mkdtempSync(join(tmpdir(), 'tsc-watch exit '));
    writeFileSync(join(dir, 'a.ts'), code);
    writeFileSync(
      join(dir, 'tsconfig.json'),
      '{ "compilerOptions": { "outDir": "out", "types": [] }, "files": ["a.ts"] }',
    );
    const child = spawn(process.execPath, [TSC_WATCH, '--noWatch', '-p', dir]);
    const exitCode = await new Promise((resolve) => child.on('exit', resolve));
    fsExtra.removeSync(dir);
    expect(exitCode).toBe(expected);
  });
});
