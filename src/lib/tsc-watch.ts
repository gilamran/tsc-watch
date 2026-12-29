#!/usr/bin/env node

import nodeCleanup, { uninstall } from 'node-cleanup';
import { run } from './runner';
import { extractArgs } from './args-manager';
import { debounce } from './debounce';
import { manipulate, detectState, deleteClear, print } from './stdout-manipulator';
import { createInterface } from 'readline';
import { spawn } from 'child_process';
import { spawnProgram } from './shell';

let firstTime = true;
let firstSuccessKiller: (() => Promise<void>) | null = null;
let successKiller: (() => Promise<void>) | null = null;
let failureKiller: (() => Promise<void>) | null = null;
let emitKiller: (() => Promise<void>) | null = null;
let compilationStartedKiller: (() => Promise<void>) | null = null;
let compilationCompleteKiller: (() => Promise<void>) | null = null;

const {
  onFirstSuccessCommand,
  onSuccessCommand,
  onFailureCommand,
  onEmitCommand,
  onEmitDebounceMs,
  onCompilationStarted,
  onCompilationComplete,
  noColors,
  noClear,
  requestedToListEmittedFiles,
  signalEmittedFiles,
  silent,
  compilationRunner,
  compilationRunnerArgs,
  compileCommand,
  args,
} = extractArgs(process.argv);

let runningKillProcessesPromise: Promise<number> | null = null;
function killProcesses(currentCompilationId: number, killAll: boolean): Promise<number> {
  if (runningKillProcessesPromise) {
    return runningKillProcessesPromise.then(() => currentCompilationId);
  }

  const promisesToWaitFor: Promise<any>[] = [];
  if (killAll && firstSuccessKiller) {
    promisesToWaitFor.push(firstSuccessKiller());
    firstSuccessKiller = null;
  }

  if (successKiller) {
    promisesToWaitFor.push(successKiller());
    successKiller = null;
  }

  if (failureKiller) {
    promisesToWaitFor.push(failureKiller());
    failureKiller = null;
  }

  if (compilationStartedKiller) {
    promisesToWaitFor.push(compilationStartedKiller());
    compilationStartedKiller = null;
  }

  if (compilationCompleteKiller) {
    promisesToWaitFor.push(compilationCompleteKiller());
    compilationCompleteKiller = null;
  }

  runningKillProcessesPromise = Promise.all(promisesToWaitFor).then(() => {
    runningKillProcessesPromise = null;
    return currentCompilationId;
  });

  return runningKillProcessesPromise;
}

let runningKillEmitProcessesPromise: Promise<number> | null = null;
// The same as `killProcesses`, but we separate it to avoid canceling each other
function killEmitProcesses(currentEmitId: number): Promise<number> {
  if (runningKillEmitProcessesPromise) {
    return runningKillEmitProcessesPromise.then(() => currentEmitId);
  }

  let emitKilled = Promise.resolve();
  if (emitKiller) {
    emitKilled = emitKiller();
    emitKiller = null;
  }

  runningKillEmitProcessesPromise = emitKilled.then(() => {
    runningKillEmitProcessesPromise = null;
    return currentEmitId;
  });

  return runningKillEmitProcessesPromise;
}

function runOnCompilationStarted(): void {
  if (onCompilationStarted) {
    compilationStartedKiller = run(onCompilationStarted);
  }
}

function runOnCompilationComplete(): void {
  if (onCompilationComplete) {
    compilationCompleteKiller = run(onCompilationComplete);
  }
}

function runOnFailureCommand(): void {
  if (onFailureCommand) {
    failureKiller = run(onFailureCommand);
  }
}

function runOnFirstSuccessCommand(): void {
  if (onFirstSuccessCommand) {
    firstSuccessKiller = run(onFirstSuccessCommand);
  }
}

function runOnSuccessCommand(): void {
  if (onSuccessCommand) {
    successKiller = run(onSuccessCommand);
  }
}

const debouncedEmit = onEmitCommand
  ? debounce(() => {
      emitKiller = run(onEmitCommand);
    }, onEmitDebounceMs)
  : undefined;

function runOnEmitCommand(): void {
  debouncedEmit?.();
}

let cleaningUp = false;
function echoExit(code: number | null, signal: string | null) {
  // During cleanup we stopped the compiler ourselves, and still have to stop the commands
  if (signal !== null && !cleaningUp) {
    process.kill(process.pid, signal);
  }
}

let compilationErrorSinceStart = false;
const tscArgs = [...compilationRunnerArgs, ...args];
const tscProcess = compileCommand
  ? spawnProgram(compilationRunner, tscArgs)
  : spawn(compilationRunner, tscArgs);
if (!tscProcess.stdout) {
  throw new Error('Unable to read Typescript stdout');
}
if (!tscProcess.stderr) {
  throw new Error('Unable to read Typescript stderr');
}

tscProcess.on('exit', echoExit);
tscProcess.stderr.pipe(process.stderr);

const rl = createInterface({ input: tscProcess.stdout });

let compilationId = 0;
let emitId = 0;

function triggerOnEmit() {
  if (onEmitCommand) {
    killEmitProcesses(++emitId).then(
      (previousEmitId) => previousEmitId === emitId && runOnEmitCommand(),
    );
  }
}

rl.on('line', function (input) {
  if (noClear) {
    input = deleteClear(input);
  }

  const line = manipulate(input);
  if (!silent) {
    print(line, { noColors, noClear, signalEmittedFiles, requestedToListEmittedFiles });
  }
  const state = detectState(line);
  const compilationStarted = state.compilationStarted;
  const compilationError = state.compilationError;
  const compilationComplete = state.compilationComplete;

  compilationErrorSinceStart =
    (!compilationStarted && compilationErrorSinceStart) || compilationError;

  if (state.fileEmitted !== null) {
    Signal.emitFile(state.fileEmitted);
    triggerOnEmit();
  }

  if (compilationStarted) {
    compilationId++;
    killProcesses(compilationId, false).then((previousCompilationId) => {
      if (previousCompilationId !== compilationId) {
        return;
      }
      runOnCompilationStarted();
      Signal.emitStarted();
    });
  }

  if (compilationComplete) {
    compilationId++;
    killProcesses(compilationId, false).then((previousCompilationId) => {
      if (previousCompilationId !== compilationId) {
        return;
      }
      runOnCompilationComplete();

      if (compilationErrorSinceStart) {
        Signal.emitFail();
        runOnFailureCommand();
      } else {
        if (firstTime) {
          firstTime = false;
          Signal.emitFirstSuccess();
          runOnFirstSuccessCommand();
          triggerOnEmit();
        }

        Signal.emitSuccess();
        runOnSuccessCommand();
      }
    });
  }
});

if (typeof process.on === 'function') {
  process.on('message', (msg: string) => {
    switch (msg) {
      case 'run-on-compilation-started-command':
        if (compilationStartedKiller) {
          compilationStartedKiller().then(runOnCompilationStarted);
        }
        break;

      case 'run-on-compilation-complete-command':
        if (compilationCompleteKiller) {
          compilationCompleteKiller().then(runOnCompilationComplete);
        }
        break;

      case 'run-on-first-success-command':
        if (firstSuccessKiller) {
          firstSuccessKiller().then(runOnFirstSuccessCommand);
        }
        break;

      case 'run-on-failure-command':
        if (failureKiller) {
          failureKiller().then(runOnFailureCommand);
        }
        break;

      case 'run-on-success-command':
        if (successKiller) {
          successKiller().then(runOnSuccessCommand);
        }
        break;

      case 'run-on-emit-command':
        if (emitKiller) {
          emitKiller().then(runOnEmitCommand);
        }
        break;

      default:
        console.log('Unknown message', msg);
    }
  });
}

const sendSignal = (msg: string) => {
  if (process.send) {
    process.send(msg);
  }
};

const Signal = {
  emitStarted: () => sendSignal('started'),
  emitFirstSuccess: () => sendSignal('first_success'),
  emitSuccess: () => sendSignal('success'),
  emitFail: () => sendSignal('compile_errors'),
  emitFile: (path: string) => sendSignal(`file_emitted:${path}`),
};

nodeCleanup((_exitCode: number | null, signal: string | null) => {
  cleaningUp = true;
  if (signal) {
    tscProcess.kill(signal as NodeJS.Signals);
  }
  Promise.all([killProcesses(0, true), killEmitProcesses(0)]).then(() => process.exit());
  // don't call cleanup handler again
  uninstall();
  return false;
});
