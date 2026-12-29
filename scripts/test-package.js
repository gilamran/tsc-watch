// Installs a packed tsc-watch in an empty project and runs it, the way a user would.
// Plain JavaScript without dependencies, so it runs on the oldest supported Node.js.
// Usage: node scripts/test-package.js TARBALL TYPESCRIPT_VERSION
const { execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tarball = path.resolve(process.argv[2]);
const typescript = `typescript@${process.argv[3]}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsc-watch package '));
const out = path.join(dir, 'out.txt');
const lines = () => (fs.existsSync(out) ? fs.readFileSync(out, 'utf8').split('\n').filter(Boolean) : []);
const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return false;
  }
};

async function waitFor(what, condition) {
  const end = Date.now() + 30000;
  while (!condition()) {
    if (Date.now() > end) {
      throw new Error(`Timeout: ${what}. Output: ${JSON.stringify(lines())}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  console.log(`ok - ${what}`);
}

async function main() {
  console.log(`Node ${process.version}, ${typescript}, ${process.platform}`);
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "name": "app", "version": "1.0.0" }');
  execSync(`npm install --no-audit --no-fund "${tarball}" ${typescript}`, { cwd: dir, stdio: 'inherit' });

  const source = path.join(dir, 'a.ts');
  fs.writeFileSync(source, 'export const a = 1;\n');
  fs.writeFileSync(
    path.join(dir, 'server.js'),
    `require('fs').appendFileSync('out.txt', process.pid + '\\n'); setInterval(() => {}, 1000);`,
  );

  const { TscWatchClient } = require(path.join(dir, 'node_modules', 'tsc-watch', 'client'));
  process.chdir(dir);
  const client = new TscWatchClient();
  const noWatchClient = new TscWatchClient();
  let successes = 0;
  client.on('success', () => successes++);
  try {
    client.start('--noClear', '--outDir', 'out dir', '--onSuccess', 'node -e "0" && node server.js', 'a.ts');
    await waitFor('the client gets the success event', () => successes === 1);
    await waitFor('onSuccess runs a chained command', () => lines().length === 1);
    fs.appendFileSync(source, 'export const b = 2;\n');
    await waitFor('onSuccess runs again after a change', () => lines().length === 2);
    await waitFor('the old process is stopped', () => !isAlive(Number(lines()[0])));

    fs.writeFileSync(source, 'export const a: string = 1;\n');
    let exitCode;
    noWatchClient.on('exit', (code) => (exitCode = code));
    noWatchClient.start('--noWatch', '--outDir', 'out dir', 'a.ts');
    await waitFor('a failed --noWatch compilation exits with 2', () => exitCode === 2);
  } finally {
    client.kill();
    noWatchClient.kill();
    lines().map(Number).filter(isAlive).forEach((pid) => process.kill(pid, 'SIGKILL'));
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
