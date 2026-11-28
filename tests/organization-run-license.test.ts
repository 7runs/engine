import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type * as Os from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { withAccountRun } from '../src/cli/account.js';

const profile = vi.hoisted(() => ({ path: '' }));
vi.mock('node:os', async importOriginal => ({
  ...await importOriginal<typeof Os>(), homedir: () => profile.path,
}));

beforeEach(async () => {
  const { tmpdir } = await import('node:os');
  profile.path = await mkdtemp(join(tmpdir(), '7runs-license-test-'));
  const dir = join(profile.path, '.7runs-account');
  await mkdir(dir, { mode: 0o700 });
  await writeFile(join(dir, 'sandbox'), 'v2:' + randomBytes(32).toString('hex'), { mode: 0o600 });
  vi.useFakeTimers();
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await rm(profile.path, { recursive: true, force: true });
});

function service(nextStatus: number) {
  const events: string[] = [];
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    if (url.endsWith('/status')) return Response.json({ type: 'organization' });
    events.push(String(options.body));
    if (events.length === 1) return Response.json({ recorded: true });
    return Response.json({ error: 'License check failed.' }, { status: nextStatus });
  });
  return events;
}

it('stops on revocation at the next five-minute check without counting another run', async () => {
  const events = service(403);
  await expect(withAccountRun(async (authorize, signal) => {
    await authorize();
    await vi.advanceTimersByTimeAsync(299_999);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    signal.throwIfAborted();
  })).rejects.toThrow(/Run stopped/);
  expect(events).toHaveLength(2);
  expect(events[1]).toBe(events[0]);
});

it('expires exactly ten minutes after the last grant when verification is unavailable', async () => {
  service(503);
  await expect(withAccountRun(async (authorize, signal) => {
    await authorize();
    await vi.advanceTimersByTimeAsync(599_999);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    signal.throwIfAborted();
  })).rejects.toThrow(/verification expired/);
});
