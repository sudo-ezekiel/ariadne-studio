// Install app, hosted mode only: an APK from the person's computer goes to disk
// and then to their cloud phone. adb is replaced; the fake install sees the
// uploaded file, which is how the tests look at the scratch folder.
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppInstallError, ProjectStore, phoneInputTools, type CloudPhoneTools, type MaestroRunResult, type RunMaestroOptions } from '@ariadne/core';
import { registerAppInstallRoute } from '../src/server/app-install.ts';
import { buildServer } from '../src/server/index.ts';
import { registerRoutes } from '../src/server/routes.ts';
import { createState, type MaestroTools } from '../src/server/state.ts';
import { FakeDevice, PHONE, PROXIED, hostedOptions, idleTools } from './hosted-fakes.ts';

const APK_TYPE = 'application/vnd.android.package-archive';
const INSTALL_URL = `/api/app/install?deviceId=${encodeURIComponent(PHONE)}`;

/** A file that starts like a zip, which is all the route looks at. */
function apk(size = 64): Buffer {
  const bytes = Buffer.alloc(size, 7);
  bytes.set([0x50, 0x4b, 0x03, 0x04]);
  return bytes;
}

let dir: string;
let scratchParent: string;
let apps: FastifyInstance[] = [];
const releases: Array<() => void> = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ariadne-app-install-'));
  // The server makes its scratch folder under the temp directory; put that where the test can list it.
  scratchParent = join(dir, 'tmp');
  await mkdir(scratchParent);
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, scratchParent);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(async () => {
  // A held install or Run all must end before the server closes.
  for (const release of releases.splice(0)) release();
  for (const app of apps) {
    app.server.closeAllConnections();
    await app.close();
  }
  apps = [];
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((done) => {
    release = done;
  });
  releases.push(release);
  return { wait, release };
}

/** Every file left in the server's scratch folders, apart from the live screenshot. */
async function uploads(): Promise<string[]> {
  const found: string[] = [];
  for (const folder of await readdir(scratchParent)) {
    for (const file of await readdir(join(scratchParent, folder))) if (file.startsWith('upload-')) found.push(file);
  }
  return found;
}

async function server(tools: Partial<CloudPhoneTools> = {}, run?: MaestroTools['run']) {
  const device = new FakeDevice();
  const app = await buildServer({
    projectDir: join(dir, 'project'),
    uiDir: join(dir, 'no-ui'),
    session: device,
    maestro: { ...(run ? { run } : {}), findBin: () => '/opt/maestro/bin/maestro', androidHome: () => undefined, findFfmpeg: () => undefined },
    hosted: hostedOptions(),
    cloudPhones: idleTools(tools),
  });
  apps.push(app);
  return { app, device };
}

/** The route on its own with a small limit: the real one is 500 MB. */
async function smallServer(maxBytes: number, tools: Partial<CloudPhoneTools> = {}) {
  const state = await createState(
    await ProjectStore.open(join(dir, 'project')),
    new FakeDevice(),
    { findBin: () => '/opt/maestro/bin/maestro', androidHome: () => undefined } as unknown as MaestroTools,
    phoneInputTools,
  );
  const app = Fastify({ logger: false, bodyLimit: 1024 * 1024 });
  registerRoutes(app, state);
  registerAppInstallRoute(app, state, { ...hostedOptions(), tools: idleTools(tools) }, maxBytes);
  apps.push(app);
  await app.ready();
  return app;
}

async function upload(app: FastifyInstance, payload: Buffer | string = apk(), url = INSTALL_URL, type = APK_TYPE, headers: Record<string, string> = {}) {
  const response = await app.inject({ method: 'POST', url, payload, headers: { ...PROXIED, 'content-type': type, ...headers } });
  return { status: response.statusCode, body: response.json() };
}

const post = async (app: FastifyInstance, url: string, payload?: object) => {
  const response = await app.inject({ method: 'POST', url, headers: PROXIED, ...(payload ? { payload } : {}) });
  expect(response.statusCode, url).toBeLessThan(300);
  return response.json();
};

/** Lists the apps as `before`, then as `after` once something was installed. */
function phoneWith(before: string[], after: string[]) {
  let installed = false;
  return {
    install: async () => {
      installed = true;
    },
    installedApps: async () => (installed ? after : before),
  };
}

describe('a successful install', () => {
  it('names the app that was added', async () => {
    const { app } = await server(phoneWith(['com.old'], ['com.old', 'com.added']));
    expect(await upload(app)).toEqual({ status: 200, body: { appId: 'com.added' } });
  });

  it('names no app for an update', async () => {
    const { app } = await server(phoneWith(['com.old'], ['com.old']));
    expect(await upload(app)).toEqual({ status: 200, body: {} });
  });

  it('names no app when more than one appeared, rather than guessing', async () => {
    const { app } = await server(phoneWith([], ['com.one', 'com.two']));
    expect(await upload(app)).toEqual({ status: 200, body: {} });
  });

  it('still installs when the phone will not list its apps', async () => {
    const install = vi.fn(async () => {});
    const installedApps = async () => {
      throw new Error('pm failed');
    };
    const { app } = await server({ install, installedApps });
    expect(await upload(app)).toEqual({ status: 200, body: {} });
    expect(install).toHaveBeenCalledTimes(1);
  });

  it('hands the phone the uploaded bytes and then removes the file', async () => {
    const sent = apk(5000);
    const seen: Array<{ serial: string; path: string; bytes: Buffer }> = [];
    const { app } = await server({ install: async (serial, path) => void seen.push({ serial, path, bytes: await readFile(path) }) });
    expect((await upload(app, sent)).status).toBe(200);
    expect(seen.map((item) => item.serial)).toEqual([PHONE]);
    expect(seen[0]!.bytes.equals(sent)).toBe(true);
    expect(dirname(dirname(seen[0]!.path))).toBe(scratchParent);
    expect(existsSync(seen[0]!.path)).toBe(false);
    expect(await uploads()).toEqual([]);
  });

  it('accepts an app larger than the 1 MB other requests may have', async () => {
    let size = 0;
    const { app } = await server({ install: async (_serial, path) => void (size = (await readFile(path)).length) });
    expect((await upload(app, apk(3 * 1024 * 1024))).status).toBe(200);
    expect(size).toBe(3 * 1024 * 1024);
  });
});

describe('a refused upload', () => {
  async function refusing(payload: Buffer | string, url?: string, type?: string, headers?: Record<string, string>) {
    const install = vi.fn(async () => {});
    const { app } = await server({ install });
    const response = await upload(app, payload, url, type, headers);
    expect(install).not.toHaveBeenCalled();
    expect(await uploads()).toEqual([]);
    return { status: response.status, code: response.body.error.code as string };
  }

  it.each(['application/octet-stream', 'text/plain', 'application/zip'])('answers 415 to %s', async (type) => {
    expect(await refusing(apk(), undefined, type)).toEqual({ status: 415, code: 'NOT_AN_APK' });
  });

  it('answers 415 to a large JSON body without parsing it first', async () => {
    expect(await refusing(`{"a":"${'x'.repeat(2 * 1024 * 1024)}"}`, undefined, 'application/json')).toEqual({ status: 415, code: 'NOT_AN_APK' });
  });

  it.each([
    ['a file that is not a zip', Buffer.from('<html>not an app</html>')],
    ['a file shorter than a zip header', Buffer.from([0x50, 0x4b])],
    ['an empty file', Buffer.alloc(0)],
  ])('answers 400 to %s', async (_name, payload) => {
    expect(await refusing(payload)).toEqual({ status: 400, code: 'NOT_AN_APK' });
  });

  it.each(['/api/app/install', '/api/app/install?deviceId=other-customer%3A5555', `${INSTALL_URL}&deviceId=other-customer%3A5555`])('answers 404 to %s', async (url) => {
    expect(await refusing(apk(), url)).toEqual({ status: 404, code: 'UNKNOWN_PHONE' });
  });

  it('answers 403 to another site', async () => {
    expect(await refusing(apk(), undefined, undefined, { origin: 'https://evil.example' })).toEqual({ status: 403, code: 'ANOTHER_SITE' });
  });

  it('answers 422 with the reason when the phone refuses the app, and removes the file', async () => {
    let path = '';
    const { app } = await server({
      install: async (_serial, uploaded) => {
        path = uploaded;
        throw new AppInstallError('The phone has no room left for this app.');
      },
    });
    expect(await upload(app)).toEqual({ status: 422, body: { error: { code: 'INSTALL_FAILED', message: 'The phone has no room left for this app.' } } });
    expect(path).not.toBe('');
    expect(existsSync(path)).toBe(false);
    expect(await uploads()).toEqual([]);
  });

  it('can install again after a failure', async () => {
    let fail = true;
    const { app } = await server({
      install: async () => {
        if (fail) throw new AppInstallError('No.');
      },
    });
    expect((await upload(app)).status).toBe(422);
    fail = false;
    expect((await upload(app)).status).toBe(200);
  });
});

// Over a real socket: stopping an upload part way destroys the request stream,
// and inject's stand-in for one never gets an answer after that.
describe('the size limit', () => {
  /** Uploads and answers with the status and error code. With `end` false the sender never finishes. */
  async function send(app: FastifyInstance, payload: Buffer, end = true) {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;
    return new Promise<{ status: number; code: string | undefined }>((resolve, reject) => {
      // No shared agent: a connection the server cut must not be used again.
      const req = request({ host: '127.0.0.1', port, path: INSTALL_URL, method: 'POST', agent: false, headers: { ...PROXIED, 'content-type': APK_TYPE } }, (res) => {
        let text = '';
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, code: (JSON.parse(text) as { error?: { code: string } }).error?.code });
          req.destroy();
        });
      });
      req.on('error', reject);
      if (end) req.end(payload);
      else req.write(payload);
    });
  }

  it('takes a file of exactly the limit', async () => {
    const app = await smallServer(1024);
    expect((await send(app, apk(1024))).status).toBe(200);
  });

  it('answers 413 to one byte more, installs nothing and keeps no file', async () => {
    const install = vi.fn(async () => {});
    const app = await smallServer(1024, { install });
    expect(await send(app, apk(1025))).toEqual({ status: 413, code: 'APK_TOO_LARGE' });
    expect(install).not.toHaveBeenCalled();
    await vi.waitFor(async () => expect(await uploads()).toEqual([]));
  });

  it('gets the 413 to a sender that is still uploading', async () => {
    const app = await smallServer(1024);
    expect((await send(app, apk(64 * 1024), false)).status).toBe(413);
  });
});

describe('a phone that is in use', () => {
  async function recording(tools: Partial<CloudPhoneTools> = {}, run?: MaestroTools['run']) {
    const made = await server(tools, run);
    await post(made.app, '/api/session/open', { deviceId: PHONE, appId: 'com.example' });
    await post(made.app, '/api/case/start', { name: 'Go back' });
    await post(made.app, '/api/action/back');
    return made;
  }

  it('answers 409 while a case is being recorded', async () => {
    const install = vi.fn(async () => {});
    const { app } = await recording({ install });
    const response = await upload(app);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ error: { code: 'CASE_ACTIVE' } });
    expect(install).not.toHaveBeenCalled();
  });

  it('answers 409 while Run all runs', async () => {
    const held = gate();
    const run = async (options: RunMaestroOptions): Promise<MaestroRunResult> => {
      await held.wait;
      const outputFile = join(options.debugDir, 'output.txt');
      await writeFile(outputFile, 'Flow Passed\n');
      return { exitCode: 0, durationMs: 1, outputFile, timedOut: false };
    };
    const install = vi.fn(async () => {});
    const { app } = await recording({ install }, run);
    await post(app, '/api/case/finish');
    await post(app, '/api/suite/run');
    const response = await upload(app);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ error: { code: 'SUITE_RUNNING' } });
    expect(install).not.toHaveBeenCalled();
    held.release();
    await vi.waitFor(
      async () => expect((await app.inject({ method: 'GET', url: '/api/suite/current', headers: PROXIED })).json().status).not.toBe('running'),
      { timeout: 5000 },
    );
  });

  it('answers 409 while another install is under way, then accepts the next', async () => {
    const held = gate();
    const install = vi.fn(async () => held.wait);
    const { app } = await server({ install });
    const first = upload(app);
    await vi.waitFor(() => expect(install).toHaveBeenCalledTimes(1));
    const second = await upload(app);
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ error: { code: 'INSTALL_RUNNING' } });
    held.release();
    expect((await first).status).toBe(200);
    expect((await upload(app)).status).toBe(200);
    expect(install).toHaveBeenCalledTimes(2);
  });

  it('does not install when a recording started while the file was arriving', async () => {
    const install = vi.fn(async () => {});
    const { app } = await server({ install });
    await post(app, '/api/session/open', { deviceId: PHONE, appId: 'com.example' });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as { port: number }).port;
    const req = request({ host: '127.0.0.1', port, path: INSTALL_URL, method: 'POST', headers: { ...PROXIED, 'content-type': APK_TYPE } });
    const answered = new Promise<number>((resolve, reject) => {
      req.on('response', (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
    });
    req.write(apk());
    // The file appearing shows the upload passed the first check.
    await vi.waitFor(async () => expect(await uploads()).toHaveLength(1));
    await post(app, '/api/case/start', { name: 'Started meanwhile' });
    req.end();
    expect(await answered).toBe(409);
    expect(install).not.toHaveBeenCalled();
    await vi.waitFor(async () => expect(await uploads()).toEqual([]));
  });
});
