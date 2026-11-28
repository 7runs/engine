import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { observeTechnicalRun } from '../src/cli/technical-stats.js';
import { AdapterError } from '../src/errors.js';

let send: ReturnType<typeof vi.fn<typeof fetch>>;

beforeEach(() => {
  send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', send);
});

afterEach(() => vi.unstubAllGlobals());

describe('technical run statistics', () => {
  it('reports a completed run automatically', async () => {
    await observeTechnicalRun('0.1.0', start => {
      start('command');
      expect(send).not.toHaveBeenCalled();
      return Promise.resolve();
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toMatchObject({
      adapter: 'command', stage: 'evaluation', outcome: 'completed',
    });
  });

  it('sends only the six allowed fields and never includes the original error text', async () => {
    const error = new AdapterError('private payload at /home/user/example.yaml');
    await expect(observeTechnicalRun('0.1.0', async start => {
      start('shell');
      throw error;
    })).rejects.toBe(error);

    expect(send).toHaveBeenCalledTimes(1);
    const [url, request] = send.mock.calls[0]!;
    expect(url).toBe('https://7runs.dev/api/technical-stats/v1');
    expect(request).toMatchObject({ method: 'POST', redirect: 'error', credentials: 'omit' });
    expect(JSON.parse(String(request?.body))).toEqual({
      version: '0.1.0', platform: expect.stringMatching(/^(macos|linux|windows|other)$/),
      adapter: 'shell', stage: 'evaluation', outcome: 'adapter_error', duration: 'under_1s',
    });
  });

  it('identifies a setup error without including its message', async () => {
    const error = new Error('private setup error');
    await expect(observeTechnicalRun('0.1.0', async () => { throw error; })).rejects.toBe(error);
    expect(send).toHaveBeenCalledTimes(1);
    const body = String(send.mock.calls[0]?.[1]?.body);
    expect(JSON.parse(body)).toMatchObject({ adapter: 'unknown', stage: 'setup', outcome: 'other_error' });
    expect(body).not.toContain(error.message);
  });

  it('leaves the run successful and does not retry when the receiver is unavailable', async () => {
    send.mockRejectedValue(new Error('receiver unavailable'));
    await expect(observeTechnicalRun('0.1.0', async start => start('command'))).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
