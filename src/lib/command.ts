import { run } from './runner';

/** A command line from the arguments, such as `--onSuccess`. Runs at most one process at a time. */
export class Command {
  private stopProcess: (() => Promise<unknown>) | null = null;
  private stopping: Promise<void> | null = null;
  private startAfterStop = false;
  private closed = false;

  constructor(private readonly commandLine: string | null) {}

  /** Runs the command, after stopping the previous process if there is one. */
  start(): void {
    if (!this.commandLine || this.closed) {
      return;
    }

    if (!this.stopProcess && !this.stopping) {
      this.stopProcess = run(this.commandLine);
      return;
    }

    const stopped = this.stop();
    this.startAfterStop = true;
    stopped.then(() => {
      if (this.startAfterStop) {
        this.startAfterStop = false;
        this.start();
      }
    });
  }

  /** Runs the command again, only if it was started and not stopped since. */
  restart(): void {
    if (this.stopProcess) {
      this.start();
    }
  }

  /** Stops the process, and cancels a start that is waiting for it to stop. */
  stop(): Promise<void> {
    this.startAfterStop = false;

    if (this.stopProcess) {
      const stopped = this.stopProcess();
      this.stopProcess = null;
      this.stopping = stopped.then(() => {
        this.stopping = null;
      });
    }

    return this.stopping || Promise.resolve();
  }

  /** Stops the process, and never runs the command again. */
  close(): Promise<void> {
    this.closed = true;
    return this.stop();
  }
}
