import { ChildProcess } from 'child_process';
import { kill } from './killer';
import { spawnCommandLine } from './shell';

export function run(command: string): () => Promise<any> {
  const process: ChildProcess = spawnCommandLine(command, { stdio: 'inherit' });
  const exitPromise = new Promise<void>((resolve) => process.on('exit', () => resolve()));

  return () => Promise.all([kill(process), exitPromise]);
}
