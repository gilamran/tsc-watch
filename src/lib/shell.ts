import { ChildProcess, spawn, SpawnOptions } from 'child_process';

const isWindows = process.platform === 'win32';

// cmd.exe reads `./dir/program` as the program `.` with the switch `/dir`, so use backslashes
export function normalizeWindowsCommand(command: string): string {
  return command.replace(/^\s*[^\s"&|<>]+/, (program) => program.replace(/\//g, '\\'));
}

export function quoteWindowsArg(arg: string): string {
  if (/["\r\n]/.test(arg)) {
    // There is no reliable way to pass these through cmd.exe
    throw new Error(`Unsupported character in argument: ${JSON.stringify(arg)}`);
  }
  if (/^[\w\-.:\\/=@+]+$/.test(arg)) {
    return arg;
  }
  // A backslash before the closing quote would escape it
  return `"${arg.replace(/\\+$/, '$&$&')}"`;
}

/** Runs a command line exactly as the user wrote it, using the system shell. */
export function spawnCommandLine(commandLine: string, options: SpawnOptions = {}): ChildProcess {
  return spawn(isWindows ? normalizeWindowsCommand(commandLine) : commandLine, {
    ...options,
    shell: true,
  });
}

/** Runs a program that can be a `.cmd` file on Windows, which only cmd.exe can start. */
export function spawnProgram(program: string, args: string[]): ChildProcess {
  if (!isWindows) {
    return spawn(program, args);
  }
  return spawnCommandLine([program, ...args.map(quoteWindowsArg)].join(' '));
}
