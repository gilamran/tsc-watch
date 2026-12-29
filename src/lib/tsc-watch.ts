#!/usr/bin/env node

import nodeCleanup, { uninstall } from 'node-cleanup';
import { Command } from './command';
import { extractArgs } from './args-manager';
import { debounce } from './debounce';
import { manipulate, detectState, deleteClear, print } from './stdout-manipulator';
import { createInterface } from 'readline';
import { spawn } from 'child_process';
import { spawnProgram } from './shell';

let firstTime = true;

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

const commands = {
  compilationStarted: new Command(onCompilationStarted),
  compilationComplete: new Command(onCompilationComplete),
  firstSuccess: new Command(onFirstSuccessCommand),
  success: new Command(onSuccessCommand),
  failure: new Command(onFailureCommand),
  emit: new Command(onEmitCommand),
};

// The first success command keeps running, and the emit command has its own timing
function stopCompilationCommands(): Promise<unknown> {
  return Promise.all([
    commands.compilationStarted.stop(),
    commands.compilationComplete.stop(),
    commands.success.stop(),
    commands.failure.stop(),
  ]);
}

const startEmitCommand = debounce(() => commands.emit.start(), onEmitDebounceMs);

let cleaningUp = false;
function echoExit(code: number | null, signal: string | null) {
  // During cleanup we stopped the compiler ourselves, and still have to stop the commands
  if (cleaningUp) {
    return;
  }
  if (signal !== null) {
    process.kill(process.pid, signal);
  } else if (code !== null) {
    process.exitCode = code;
    stopWaitingForClient();
  }
}

// Listening to the client keeps this process open, even when there is nothing left to do.
// Messages still work after this, for as long as a command is running.
function stopWaitingForClient() {
  const { channel } = process as { channel?: { unref(): void } };
  if (channel) {
    channel.unref();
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
    const currentEmitId = ++emitId;
    commands.emit.stop().then(() => {
      if (currentEmitId === emitId) {
        startEmitCommand();
      }
    });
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
    const currentCompilationId = ++compilationId;
    stopCompilationCommands().then(() => {
      if (currentCompilationId !== compilationId) {
        return;
      }
      commands.compilationStarted.start();
      Signal.emitStarted();
    });
  }

  if (compilationComplete) {
    const currentCompilationId = ++compilationId;
    stopCompilationCommands().then(() => {
      if (currentCompilationId !== compilationId) {
        return;
      }
      commands.compilationComplete.start();

      if (compilationErrorSinceStart) {
        Signal.emitFail();
        commands.failure.start();
      } else {
        if (firstTime) {
          firstTime = false;
          Signal.emitFirstSuccess();
          commands.firstSuccess.start();
          triggerOnEmit();
        }

        Signal.emitSuccess();
        commands.success.start();
      }
    });
  }
});

const commandsByMessage: { [message: string]: Command | undefined } = {
  'run-on-compilation-started-command': commands.compilationStarted,
  'run-on-compilation-complete-command': commands.compilationComplete,
  'run-on-first-success-command': commands.firstSuccess,
  'run-on-success-command': commands.success,
  'run-on-failure-command': commands.failure,
  'run-on-emit-command': commands.emit,
};

process.on('message', (message: string) => {
  const command = commandsByMessage[message];
  if (command) {
    command.restart();
  } else {
    console.log('Unknown message', message);
  }
});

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
  Promise.all(Object.values(commands).map((command) => command.close())).then(() => process.exit());
  // don't call cleanup handler again
  uninstall();
  return false;
});
