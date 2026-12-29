import { ChildProcess, exec } from 'child_process';
import { readdirSync, readFileSync } from 'fs';

type ProcessInfo = { pid: number; ppid: number };

const isWindows = process.platform === 'win32';

export function kill(child: ChildProcess): Promise<void> {
  const { pid } = child;
  if (!pid) {
    return Promise.resolve(); // the process never started
  }

  if (isWindows) {
    return new Promise<void>((resolve) => {
      exec(`taskkill /pid ${pid} /T /F`, () => resolve());
    });
  }

  return listProcesses().then((processes) => {
    // The parent goes first, so a shell can't start the next command of a chain
    [pid, ...findDescendants(pid, processes)].forEach(terminate);
  });
}

export function findDescendants(rootPid: number, processes: ProcessInfo[]): number[] {
  const children = processes.filter(({ ppid }) => ppid === rootPid).map(({ pid }) => pid);
  return children.concat(...children.map((pid) => findDescendants(pid, processes)));
}

export function parsePs(output: string): ProcessInfo[] {
  return output
    .split('\n')
    .map((line) => line.match(/^\s*(\d+)\s+(\d+)\s*$/))
    .filter((match): match is RegExpMatchArray => match !== null)
    .map((match) => ({ pid: Number(match[1]), ppid: Number(match[2]) }));
}

// Format: "pid (name) state ppid ...", where the name can contain spaces and parentheses
export function parseProcStat(stat: string): ProcessInfo {
  const afterName = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return { pid: parseInt(stat, 10), ppid: Number(afterName[1]) };
}

function listProcesses(): Promise<ProcessInfo[]> {
  return new Promise((resolve) => {
    exec('ps -A -o pid=,ppid=', { maxBuffer: 10 * 1024 * 1024 }, (error, stdout) => {
      const processes = error ? [] : parsePs(stdout);
      resolve(processes.length > 0 ? processes : readProc());
    });
  });
}

// Slim Docker images have no `ps`, and the one in Alpine doesn't support `-A`
function readProc(): ProcessInfo[] {
  let pids: string[];
  try {
    pids = readdirSync('/proc').filter((name) => /^\d+$/.test(name));
  } catch {
    return [];
  }

  const processes: ProcessInfo[] = [];
  pids.forEach((pid) => {
    try {
      processes.push(parseProcStat(readFileSync(`/proc/${pid}/stat`, 'utf8')));
    } catch {
      // The process has already exited
    }
  });
  return processes;
}

function terminate(pid: number): void {
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // The process has already exited
  }
}
