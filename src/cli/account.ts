import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { UsageError } from '../errors.js';

const SANDBOX = 'https://7runs-auth-sandbox.78vr48jn8m.workers.dev';
const LIVE = 'https://account.7runs.dev';
type Endpoint = { origin: typeof SANDBOX | typeof LIVE; token?: string };
type Connection = Endpoint & { token: string };
const CREDENTIAL = /^[a-f0-9]{64}$/;
type Account = { email: string; workspace: string; type: 'personal' | 'organization' };
type Pairing = { code: string; interval: number; expiresIn: number };
type Method = 'POST' | 'GET';

class AccountServiceError extends UsageError {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function statePaths(): { directory: string; file: string } {
  const directory = join(homedir(), '.7runs-account');
  // Keep one exclusive connection slot across CLI versions and both environments.
  return { directory, file: join(directory, 'sandbox') };
}

async function inspectDirectory(path: string): Promise<void> {
  const directory = await lstat(path);
  if (!directory.isDirectory() || (process.platform !== 'win32' && (directory.mode & 0o077) !== 0)) {
    throw new UsageError('The 7runs account directory must be private and must not be a symlink.');
  }
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

async function connection(allowLegacy = false): Promise<Connection | null> {
  const { file, directory } = statePaths();
  try {
    await inspectDirectory(directory);
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || ![64, 67].includes(stat.size) || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) {
        throw new UsageError('The 7runs account credential file is invalid or has unsafe permissions.');
      }
      const buffer = Buffer.alloc(68);
      const { bytesRead } = await handle.read(buffer);
      const value = buffer.subarray(0, bytesRead).toString('ascii');
      if (CREDENTIAL.test(value.slice(3))) {
        if (value.startsWith('v2:')) return { origin: SANDBOX, token: value.slice(3) };
        if (value.startsWith('L2:')) return { origin: LIVE, token: value.slice(3) };
      }
      if (CREDENTIAL.test(value) && !allowLegacy) {
        throw new UsageError('This device uses a legacy connection. Run 7runs logout and 7runs login --sandbox to reconnect.');
      }
      if (!CREDENTIAL.test(value)) throw new UsageError('The 7runs account credential file is invalid.');
      return { origin: SANDBOX, token: value };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}

async function requireConnection(): Promise<Connection> {
  const value = await connection();
  if (!value) throw new UsageError('Connect your account with 7runs login.');
  return value;
}

async function request<T>(path: string, method: Method, target: Endpoint, body?: string): Promise<T> {
  const headers = new Headers();
  if (target.token) headers.set('Authorization', 'Bearer ' + target.token);
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  let response: Response;
  try {
    response = await fetch(target.origin + '/api/engine/' + path, {
      method, headers, ...(body === undefined ? {} : { body }),
      redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new AccountServiceError('Could not reach the 7runs account service.', 503);
  }
  const result = await response.json().catch(() => null) as T | { error?: string } | null;
  if (!response.ok || result === null) {
    const error = result as { error?: string } | null;
    throw new AccountServiceError(error?.error || 'The 7runs account service is unavailable.', response.status);
  }
  return result as T;
}

function displayAccount(account: Account): string {
  return account.email + ' · ' + account.workspace + ' (' + account.type + ')';
}

export async function login(sandbox: boolean): Promise<void> {
  const origin = sandbox ? SANDBOX : LIVE;
  if (await connection()) throw new UsageError('An account is already connected. Run 7runs logout to change workspace.');
  const bearer = randomBytes(32).toString('hex');
  const target = { origin, token: bearer } as const;
  const challenge = createHash('sha256').update(bearer).digest('hex');
  const pairing = await request<Pairing>('pair/start', 'POST', { origin }, JSON.stringify({ challenge }));
  process.stdout.write(
    'Connected runs count toward your chosen workspace and require active coverage for organization use.\n' +
    `Open ${origin}/, sign in, and choose Connect an engine.\n` +
    `Enter this code only for a connection you started: ${pairing.code}\n`,
  );
  const deadline = performance.now() + pairing.expiresIn * 1000;
  while (performance.now() < deadline) {
    await delay(pairing.interval * 1000);
    const result = await request<Account | { pending: true }>('pair/poll', 'POST', target);
    if ('pending' in result) continue;
    const { directory, file } = statePaths();
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await inspectDirectory(directory);
      await writeFile(file, (sandbox ? 'v2:' : 'L2:') + bearer, { mode: 0o600, flag: 'wx' });
    } catch (error) {
      await request('logout', 'POST', target).catch(() => undefined);
      throw error;
    }
    process.stdout.write((sandbox ? 'Connected to the sandbox as ' : 'Connected as ') + displayAccount(result) + '\n');
    return;
  }
  throw new UsageError('The connection code expired. Run the login command again.');
}

export async function accountStatus(): Promise<void> {
  const result = await request<Account>('status', 'GET', await requireConnection());
  process.stdout.write('7runs account · ' + displayAccount(result) + '\n');
}

export async function logout(): Promise<void> {
  const bearer = await connection(true);
  if (!bearer) return;
  try {
    await request('logout', 'POST', bearer);
  } catch (error) {
    if (!(error instanceof AccountServiceError) || error.status !== 401) throw error;
  }
  await unlink(statePaths().file);
  process.stdout.write('7runs account disconnected.\n');
}

async function postWithRetry(path: string, bearer: Connection, body: string): Promise<void> {
  try {
    await request(path, 'POST', bearer, body);
  } catch (error) {
    if (!(error instanceof AccountServiceError) || error.status < 500) throw error;
    await request(path, 'POST', bearer, body);
  }
}

/** Rechecking the same run ID validates its license without counting another run. */
export async function withAccountRun<T>(
  work: (authorize: () => Promise<void>, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const checkInterval = 5 * 60_000;
  const lifetime = 10 * 60_000;
  let heartbeat: NodeJS.Timeout | undefined;
  let expiry: NodeJS.Timeout | undefined;
  let closed = false;
  async function authorize(): Promise<void> {
    const bearer = await connection();
    if (!bearer) return;
    const account = await request<Account>('status', 'GET', bearer);
    const body = JSON.stringify({ id: randomUUID() });
    const began = performance.now();
    await postWithRetry('runs', bearer, body);
    if (account.type === 'organization') {
      function schedule(since: number) {
        if (closed || controller.signal.aborted) return;
        clearTimeout(expiry);
        const elapsed = performance.now() - since;
        expiry = setTimeout(() => controller.abort(new UsageError('Run stopped: organization license verification expired.')), lifetime - elapsed);
        heartbeat = setTimeout(recheck, checkInterval - elapsed);
      }
      async function recheck() {
        const since = performance.now();
        try {
          await request('runs', 'POST', bearer!, body);
          schedule(since);
        } catch (error) {
          if (closed || controller.signal.aborted) return;
          if (error instanceof AccountServiceError && [401,403].includes(error.status)) {
            controller.abort(new UsageError('Run stopped: ' + error.message));
          } else {
            heartbeat = setTimeout(recheck, 30_000);
          }
        }
      }
      schedule(began);
    }
  }
  try {
    return await work(authorize, controller.signal);
  } catch (error) {
    controller.signal.throwIfAborted();
    throw error;
  } finally {
    closed = true;
    clearTimeout(heartbeat);
    clearTimeout(expiry);
  }
}
