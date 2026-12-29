import { Command } from '../lib/command';
import { run } from '../lib/runner';

jest.mock('../lib/runner');

describe('Command', () => {
  // Every started process, with a function that completes its stop
  let processes: { stop: jest.Mock; stopped: () => void }[];
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  beforeEach(() => {
    processes = [];
    (run as jest.Mock).mockImplementation(() => {
      let stopped = () => {};
      const promise = new Promise<void>((resolve) => (stopped = resolve));
      const stop = jest.fn(() => promise);
      processes.push({ stop, stopped });
      return stop;
    });
  });

  it('Should do nothing without a command line', async () => {
    const command = new Command(null);
    command.start();
    command.restart();
    await command.stop();
    expect(processes).toHaveLength(0);
  });

  it('Should wait for the previous process to stop before starting again', async () => {
    const command = new Command('cmd');
    command.start();
    command.start();
    await flush();
    expect(processes).toHaveLength(1);

    processes[0].stopped();
    await flush();
    expect(processes).toHaveLength(2);
  });

  it('Should start one process for many restarts in a row', async () => {
    const command = new Command('cmd');
    command.start();
    command.restart();
    command.restart();
    command.start();
    processes[0].stopped();
    await flush();
    expect(processes).toHaveLength(2);
    expect(processes[0].stop).toHaveBeenCalledTimes(1);
    expect(processes[1].stop).not.toHaveBeenCalled();
  });

  it('Should not restart when it is not running', async () => {
    const command = new Command('cmd');
    command.restart();
    expect(processes).toHaveLength(0);
  });

  it('Should cancel a waiting restart when stopped', async () => {
    const command = new Command('cmd');
    command.start();
    command.restart();
    const stop = command.stop();
    processes[0].stopped();
    await stop;
    await flush();
    expect(processes).toHaveLength(1);
  });

  it('Should never start again after close', async () => {
    const command = new Command('cmd');
    command.start();
    command.restart();
    const closed = command.close();
    processes[0].stopped();
    await closed;
    command.start();
    await flush();
    expect(processes).toHaveLength(1);
  });
});
