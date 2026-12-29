import { Driver } from './driver';
import { waitFor } from './test-utils';

describe('TSC-Watch child process messages', () => {
  let driver: Driver;

  beforeEach(() => (driver = new Driver()));
  afterEach(() => driver.dispose());

  // Changing a file before the first compilation is done doesn't cause a second one
  it('Should send "started" on compilation start', async () => {
    const started = jest.fn();
    const success = jest.fn();
    driver.subscribe('started', started).subscribe('success', success).startWatch();
    await waitFor(() => success.mock.calls.length === 1);
    expect(started).toHaveBeenCalledTimes(1);
    driver.modifyToAValidChange();
    await waitFor(() => started.mock.calls.length === 2);
  });

  it('Should send "first_success" only on first success', async () => {
    const firstSuccess = jest.fn();
    const success = jest.fn();
    driver.subscribe('first_success', firstSuccess).subscribe('success', success).startWatch();
    await waitFor(() => success.mock.calls.length === 1);
    driver.modifyToAValidChange();
    await waitFor(() => success.mock.calls.length === 2);
    expect(firstSuccess).toHaveBeenCalledTimes(1);
  });

  it('Should send "success" on subsequent successes', async () => {
    const listener = jest.fn();
    driver.subscribe('success', listener).startWatch();
    await waitFor(() => listener.mock.calls.length === 1);
    driver.modifyToAValidChange();
    await waitFor(() => listener.mock.calls.length === 2);
  });

  it('Should send "compile_errors" when tsc compile errors occur', async () => {
    const listener = jest.fn();
    driver.subscribe('compile_errors', listener).startWatch({ failFirst: true });
    await waitFor(() => listener.mock.calls.length === 1);
    driver.modifyToAnInvalidChange();
    await waitFor(() => listener.mock.calls.length === 2);
  });

  it('Should send "compile_errors" when pretty param was set', async () => {
    const listener = jest.fn();
    driver.subscribe('compile_errors', listener).startWatch({ failFirst: true, pretty: true });
    return waitFor(() => listener.mock.calls.length === 1);
  });
});
