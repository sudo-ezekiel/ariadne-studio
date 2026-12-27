// A studio on a server answers only to its sign-in proxy and drives only its
// own workspace's phones. The pure checks are tried with plain values; the
// server tests send headers through the real hook, with a fake device session.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudPhoneTools, MaestroRunResult, RunMaestroOptions } from '@ariadne/core';
import {
  HostedSettingsError,
  fromOwnPage,
  fromProxy,
  hostedFromEnv,
  lacksSlash,
  pageUnder,
  pathWithin,
  userOf,
  type HostedOptions,
} from '../src/server/hosted.ts';
import { buildServer, startStudio, type BuildServerOptions, type RunningStudio } from '../src/server/index.ts';
import { FOREIGN, FakeDevice, PHONE, PROXIED, SECRET, hostedOptions, idleTools, phone } from './hosted-fakes.ts';

const ENV = { ARIADNE_HOSTED: '1', ARIADNE_PROXY_SECRET: SECRET, ARIADNE_PHONES: PHONE };

describe('hostedFromEnv', () => {
  it('is undefined for a studio with no hosted settings', () => {
    expect(hostedFromEnv({})).toBeUndefined();
    expect(hostedFromEnv({ PORT: '8123', ARIADNE_HOSTED: '  ', ARIADNE_PHONES: ' ' })).toBeUndefined();
  });

  it('reads every setting, trimming spaces and the trailing slash of the base path', () => {
    const env = { ...ENV, ARIADNE_PROXY_SECRET: ` ${SECRET} `, ARIADNE_BASE_PATH: '/w/claims//', ARIADNE_PHONES: ` ${PHONE}, emulator-5554 ,`, ARIADNE_WORKSPACE: ' Claims ' };
    expect(hostedFromEnv(env)).toEqual({ proxySecret: SECRET, basePath: '/w/claims', phones: [PHONE, 'emulator-5554'], workspace: 'Claims' });
  });

  it.each([undefined, '', '/'])('serves from the root for base path %j, with no workspace key', (basePath) => {
    expect(hostedFromEnv({ ...ENV, ARIADNE_BASE_PATH: basePath })).toStrictEqual({ proxySecret: SECRET, basePath: '', phones: [PHONE] });
  });

  it('accepts a secret of exactly 32 characters', () => {
    expect(hostedFromEnv({ ...ENV, ARIADNE_PROXY_SECRET: 'x'.repeat(32) })?.proxySecret).toHaveLength(32);
  });

  it.each(['ARIADNE_PROXY_SECRET', 'ARIADNE_BASE_PATH', 'ARIADNE_PHONES', 'ARIADNE_WORKSPACE'])('refuses %s set without ARIADNE_HOSTED=1', (name) => {
    expect(() => hostedFromEnv({ [name]: 'anything' })).toThrow(HostedSettingsError);
    expect(() => hostedFromEnv({ [name]: 'anything' })).toThrow(name);
  });

  it.each(['true', 'yes', '0'])('refuses ARIADNE_HOSTED=%s instead of starting open', (value) => {
    expect(() => hostedFromEnv({ ...ENV, ARIADNE_HOSTED: value })).toThrow(HostedSettingsError);
    expect(() => hostedFromEnv({ ARIADNE_HOSTED: value })).toThrow(HostedSettingsError);
  });

  it.each([
    ['no secret', { ARIADNE_PROXY_SECRET: undefined }],
    ['a secret of 31 characters', { ARIADNE_PROXY_SECRET: 'x'.repeat(31) }],
    ['a short secret padded with spaces', { ARIADNE_PROXY_SECRET: `short${' '.repeat(40)}` }],
    ['a base path with a quote', { ARIADNE_BASE_PATH: '/w/"><script>alert(1)</script>' }],
    ['a base path with a space', { ARIADNE_BASE_PATH: '/w/claims onload=x' }],
    ['a base path with no leading slash', { ARIADNE_BASE_PATH: 'w/claims' }],
    ['a protocol-relative base path', { ARIADNE_BASE_PATH: '//evil.example' }],
    ['a base path that climbs', { ARIADNE_BASE_PATH: '/w/..' }],
    ['no phones', { ARIADNE_PHONES: undefined }],
    ['a list of only commas', { ARIADNE_PHONES: ' , ,' }],
    ['a serial adb would read as an option', { ARIADNE_PHONES: `${PHONE},-s` }],
    ['a serial with a space', { ARIADNE_PHONES: 'phone one' }],
  ])('refuses %s', (_name, extra) => {
    expect(() => hostedFromEnv({ ...ENV, ...extra })).toThrow(HostedSettingsError);
  });
});

describe('fromProxy', () => {
  it('accepts the secret and nothing else', () => {
    expect(fromProxy({ 'x-ariadne-proxy-secret': SECRET }, SECRET)).toBe(true);
    for (const sent of [undefined, '', 'wrong', SECRET.slice(0, -1), `${SECRET}x`, [SECRET]]) {
      expect(fromProxy({ 'x-ariadne-proxy-secret': sent }, SECRET), String(sent)).toBe(false);
    }
  });
});

describe('fromOwnPage', () => {
  it.each([
    ['a request with no Origin, as a scheduled job sends', { host: 'studio.example' }],
    ['the studio\'s own page', { host: 'studio.example', origin: 'https://studio.example', 'sec-fetch-site': 'same-origin' }],
    ['a Host written in capitals', { host: 'Studio.Example', origin: 'https://studio.example' }],
    ['its own page on another port', { host: 'studio.example:8443', origin: 'https://studio.example:8443' }],
  ])('allows %s', (_name, headers) => {
    expect(fromOwnPage(headers)).toBe(true);
  });

  it.each([
    ['another site', { host: 'studio.example', origin: 'https://evil.example' }],
    ['a sibling subdomain', { host: 'studio.example', origin: 'https://other.studio.example' }],
    ['the same name on another port', { host: 'studio.example', origin: 'https://studio.example:9999' }],
    ['Origin null', { host: 'studio.example', origin: 'null' }],
    ['a loopback Origin, which locally would pass', { host: 'studio.example', origin: 'http://localhost:5173' }],
    ['cross-site fetch metadata with no Origin', { host: 'studio.example', 'sec-fetch-site': 'cross-site' }],
  ])('refuses %s', (_name, headers) => {
    expect(fromOwnPage(headers)).toBe(false);
  });
});

describe('pathWithin', () => {
  it.each([
    ['/w/claims', '/'],
    ['/w/claims/', '/'],
    ['/w/claims?x=1', '/?x=1'],
    ['/w/claims/api/devices?x=/w/claims', '/api/devices?x=/w/claims'],
  ])('turns %s into %s', (url, inside) => {
    expect(pathWithin('/w/claims', url)).toBe(inside);
  });

  it.each(['/', '/api/devices', '/w', '/w/claimsx', '/w/claimsx/api/devices', '/W/claims/', '/x?next=/w/claims/'])('has nothing for %s', (url) => {
    expect(pathWithin('/w/claims', url)).toBeUndefined();
  });

  it('leaves every path alone at the root', () => {
    expect(pathWithin('', '/api/devices?a=1')).toBe('/api/devices?a=1');
  });
});

describe('lacksSlash', () => {
  it('is true only for the base path itself without its slash', () => {
    expect(lacksSlash('/w/claims', '/w/claims')).toBe(true);
    expect(lacksSlash('/w/claims', '/w/claims?x=1')).toBe(true);
    expect(lacksSlash('/w/claims', '/w/claims/')).toBe(false);
    expect(lacksSlash('/w/claims', '/w/claims/?x=1')).toBe(false);
    expect(lacksSlash('', '')).toBe(false);
  });
});

describe('pageUnder', () => {
  it('fills the base path into the page the UI is built from', async () => {
    const source = await readFile(new URL('../index.html', import.meta.url), 'utf8');
    const page = pageUnder('/w/claims', source);
    expect(page).toContain('<base href="/w/claims/" />');
    expect(page).not.toContain('<base href="/" />');
  });

  it('refuses a page with no base tag, which would load its files from the root', () => {
    expect(() => pageUnder('/w/claims', '<!doctype html><title>old build</title>')).toThrow(/no <base href="\/" \/>/);
  });
});

describe('userOf', () => {
  it('takes the trimmed name the proxy sent, the first if there are several', () => {
    expect(userOf({ 'x-ariadne-user': ' maria@example.gr ' })).toBe('maria@example.gr');
    expect(userOf({ 'x-ariadne-user': ['a@example.gr', 'b@example.gr'] })).toBe('a@example.gr');
  });

  it('is undefined with no name, and cuts a very long one at 200 characters', () => {
    expect(userOf({})).toBeUndefined();
    expect(userOf({ 'x-ariadne-user': '   ' })).toBeUndefined();
    expect(userOf({ 'x-ariadne-user': 'u'.repeat(500) })).toHaveLength(200);
  });
});

// ------------------------------------------------------------------ server

const PAGE = '<!doctype html><head><base href="/" /><title>Ariadne test UI</title></head>';

let dir: string;
let uiDir: string;
let apps: FastifyInstance[] = [];
let studio: RunningStudio | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ariadne-hosted-'));
  uiDir = join(dir, 'ui');
  await mkdir(join(uiDir, 'assets'), { recursive: true });
  await writeFile(join(uiDir, 'index.html'), PAGE);
  await writeFile(join(uiDir, 'assets', 'app.js'), 'console.log(1);');
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const app of apps) await app.close();
  apps = [];
  await studio?.close();
  studio = undefined;
  await rm(dir, { recursive: true, force: true });
});

type Setup = {
  /** null for a studio on someone's own computer. */
  hosted?: Partial<HostedOptions> | null;
  tools?: Partial<CloudPhoneTools>;
  options?: Partial<BuildServerOptions>;
};

async function server({ hosted = {}, tools = {}, options = {} }: Setup = {}) {
  const device = new FakeDevice();
  const app = await buildServer({
    projectDir: dir,
    uiDir,
    session: device,
    maestro: { findBin: () => '/opt/maestro/bin/maestro', androidHome: () => undefined, findFfmpeg: () => undefined },
    ...(hosted ? { hosted: hostedOptions(hosted) } : {}),
    cloudPhones: idleTools(tools),
    ...options,
  });
  apps.push(app);
  await app.ready();
  return { app, device };
}

type Method = 'GET' | 'POST' | 'PUT' | 'OPTIONS';

async function call(app: FastifyInstance, method: Method, url: string, payload?: object, headers: Record<string, string> = PROXIED) {
  const response = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
  const json = response.headers['content-type']?.includes('json');
  return { status: response.statusCode, body: json ? response.json() : response.body, headers: response.headers };
}

describe('a hosted server without the proxy\'s secret', () => {
  const paths = [
    '/',
    '/index.html',
    '/w/claims',
    '/w/claims/',
    '/w/claims/assets/app.js',
    '/w/claims/api/devices',
    '/w/claims/%61pi/devices',
    '/w/claims/a%70i/session',
    '/%77/claims/api/devices',
    '/api/host',
    '/elsewhere',
  ];

  it.each([
    ['no secret', { host: 'studio.example' }],
    ['a wrong secret', { host: 'studio.example', 'x-ariadne-proxy-secret': 'x'.repeat(SECRET.length) }],
  ])('refuses every path with %s, and leaves the phone alone', async (_name, headers) => {
    const connect = vi.fn(async () => {});
    const { app, device } = await server({ hosted: { basePath: '/w/claims' }, tools: { connect } });
    device.devices = [];
    for (const url of paths) {
      const response = await call(app, 'GET', url, undefined, headers);
      expect(response.status, url).toBe(403);
      expect(response.body, url).toMatchObject({ error: { code: 'NOT_THE_PROXY' } });
    }
    const opened = await call(app, 'POST', '/w/claims/api/session/open', { deviceId: PHONE, appId: 'com.example' }, headers);
    expect(opened.status).toBe(403);
    expect(device.calls).toEqual([]);
    expect(connect).not.toHaveBeenCalled();
  });

  it('answers the same paths when the secret is there', async () => {
    const { app } = await server({ hosted: { basePath: '/w/claims' } });
    for (const url of ['/w/claims/', '/w/claims/assets/app.js', '/w/claims/api/devices', '/w/claims/%61pi/devices']) {
      expect((await call(app, 'GET', url)).status, url).toBe(200);
    }
  });
});

describe('a hosted server under a base path', () => {
  const under = () => server({ hosted: { basePath: '/w/claims' } });

  it('redirects the path without its slash to the one with it', async () => {
    const { app } = await under();
    for (const url of ['/w/claims', '/w/claims?from=mail']) {
      const response = await call(app, 'GET', url);
      expect(response.status, url).toBe(308);
      expect(response.headers.location, url).toBe('/w/claims/');
    }
  });

  it('serves the page told its base path, at the root, as index.html and for deeper paths', async () => {
    const { app } = await under();
    for (const url of ['/w/claims/', '/w/claims/index.html', '/w/claims/cases/some-case']) {
      const response = await call(app, 'GET', url);
      expect(response.status, url).toBe(200);
      expect(response.body, url).toContain('<base href="/w/claims/" />');
      expect(response.headers['content-type'], url).toMatch(/text\/html/);
    }
  });

  it('serves assets under the base path', async () => {
    const { app } = await under();
    expect((await call(app, 'GET', '/w/claims/assets/app.js')).body).toBe('console.log(1);');
  });

  it('has nothing outside the base path, the API included, and leaves the phone alone', async () => {
    const { app, device } = await under();
    for (const url of ['/', '/index.html', '/assets/app.js', '/api/devices', '/w/claimsx/api/devices', '/w/other/']) {
      const response = await call(app, 'GET', url);
      expect(response.status, url).toBe(404);
      expect(response.body, url).toMatchObject({ error: { code: 'NOT_FOUND' } });
    }
    expect(device.calls).toEqual([]);
  });

  it('serves the page as built when there is no base path', async () => {
    const { app } = await server();
    expect((await call(app, 'GET', '/')).body).toBe(PAGE);
  });

  it('does not start with a built page that cannot be told its path', async () => {
    await writeFile(join(uiDir, 'index.html'), '<!doctype html><title>old build</title>');
    await expect(under()).rejects.toThrow(/Build it again/);
  });

  it('works the same over a real socket through startStudio', async () => {
    studio = await startStudio({ projectDir: dir, uiDir, session: new FakeDevice(), hosted: hostedOptions({ basePath: '/w/claims' }), cloudPhones: idleTools(), port: 0 });
    const headers = { 'x-ariadne-proxy-secret': SECRET };
    expect((await fetch(`${studio.url}/w/claims/api/host`)).status).toBe(403);
    expect((await fetch(`${studio.url}/w/claims/api/host`, { headers })).status).toBe(200);
    expect(await (await fetch(`${studio.url}/w/claims/`, { headers })).text()).toContain('<base href="/w/claims/" />');
  });
});

describe('a hosted server and another site', () => {
  async function opened() {
    const made = await server({ hosted: { basePath: '/w/claims' } });
    expect((await call(made.app, 'POST', '/w/claims/api/session/open', { deviceId: PHONE, appId: 'com.example' })).status).toBe(200);
    made.device.calls.length = 0;
    return made;
  }

  it.each(['/w/claims/api/session/close', '/w/claims/%61pi/session/close', '/w/claims/a%70i/session/close'])('refuses POST %s from another Origin or marked cross-site', async (url) => {
    const { app, device } = await opened();
    const marks: Array<Record<string, string>> = [{ origin: 'https://evil.example' }, { 'sec-fetch-site': 'cross-site' }];
    for (const mark of marks) {
      const response = await call(app, 'POST', url, undefined, { ...PROXIED, ...mark });
      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({ error: { code: 'ANOTHER_SITE' } });
    }
    expect(device.calls).toEqual([]);
    expect(device.isOpen).toBe(true);
  });

  it('does the same POST for its own page', async () => {
    const { app, device } = await opened();
    const response = await call(app, 'POST', '/w/claims/api/session/close', undefined, { ...PROXIED, origin: 'https://studio.example' });
    expect(response.status).toBe(200);
    expect(device.isOpen).toBe(false);
  });

  it('lets a request with no Origin through, as a scheduled job sends', async () => {
    const { app, device } = await opened();
    expect((await call(app, 'POST', '/w/claims/api/session/close')).status).toBe(200);
    expect(device.isOpen).toBe(false);
  });
});

describe('GET /api/host', () => {
  it('says who is signed in and which workspace this is', async () => {
    const { app } = await server({ hosted: { workspace: 'Claims' } });
    const response = await call(app, 'GET', '/api/host', undefined, { ...PROXIED, 'x-ariadne-user': 'maria@example.gr' });
    expect(response.body).toEqual({ hosted: true, workspace: 'Claims', user: 'maria@example.gr' });
  });

  it('leaves out a workspace and a user it was not given', async () => {
    const { app } = await server();
    expect((await call(app, 'GET', '/api/host')).body).toStrictEqual({ hosted: true });
  });

  it('says a studio on someone\'s own computer is not hosted, whatever headers arrive', async () => {
    const { app } = await server({ hosted: null });
    const response = await call(app, 'GET', '/api/host', undefined, { host: '127.0.0.1:4711', 'x-ariadne-user': 'maria@example.gr' });
    expect(response.body).toStrictEqual({ hosted: false });
  });

  it('names the signed-in person in the request log', async () => {
    const { app } = await server();
    await call(app, 'GET', '/api/host', undefined, { ...PROXIED, 'x-ariadne-user': 'maria@example.gr' });
    await vi.waitFor(() => expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/^\[studio\] maria@example\.gr GET \/api\/host 200 /)));
  });
});

describe('routes that differ between hosted and local', () => {
  const machineRoutes = [
    ['GET', '/api/setup'],
    ['GET', '/api/setup/install'],
    ['POST', '/api/setup/install'],
    ['POST', '/api/setup/emulator'],
    ['GET', '/api/diagnostics'],
  ] as const;

  it('has no device setup or diagnostics when hosted, since they describe the server', async () => {
    const { app } = await server();
    for (const [method, url] of machineRoutes) {
      expect(app.hasRoute({ method, url }), `${method} ${url}`).toBe(false);
      expect((await call(app, method, url)).status, `${method} ${url}`).toBe(404);
    }
    expect(app.hasRoute({ method: 'POST', url: '/api/app/install' })).toBe(true);
  });

  it('has them on someone\'s own computer, and no app upload', async () => {
    // Only asked whether the routes exist: running them would look at this machine.
    const { app } = await server({ hosted: null });
    for (const [method, url] of machineRoutes) expect(app.hasRoute({ method, url }), `${method} ${url}`).toBe(true);
    expect(app.hasRoute({ method: 'POST', url: '/api/app/install' })).toBe(false);
    expect((await call(app, 'POST', `/api/app/install?deviceId=${PHONE}`, {}, { host: '127.0.0.1:4711' })).status).toBe(404);
  });
});

describe('the phones of a hosted workspace', () => {
  const ids = async (app: FastifyInstance) => {
    const response = await call(app, 'GET', '/api/devices');
    expect(response.status).toBe(200);
    return (response.body as Array<{ id: string }>).map((device) => device.id);
  };

  it('lists only its own, not every phone adb sees', async () => {
    const connect = vi.fn(async () => {});
    const { app, device } = await server({ tools: { connect } });
    device.devices = [phone(FOREIGN), phone(PHONE), phone('emulator-5554')];
    expect(await ids(app)).toEqual([PHONE]);
    expect(connect).not.toHaveBeenCalled();
  });

  it('lists every phone on someone\'s own computer', async () => {
    const { app, device } = await server({ hosted: null });
    device.devices = [phone(FOREIGN), phone(PHONE)];
    const response = await call(app, 'GET', '/api/devices', undefined, { host: '127.0.0.1:4711' });
    expect(response.body).toHaveLength(2);
  });

  it('connects a network phone adb lost, then lists it', async () => {
    const device = new FakeDevice();
    device.devices = [];
    const connect = vi.fn(async (serial: string) => {
      device.devices = [phone(serial)];
    });
    const { app } = await server({ tools: { connect }, options: { session: device } });
    expect(await ids(app)).toEqual([PHONE]);
    expect(connect.mock.calls).toEqual([[PHONE]]);
  });

  it('does not try to connect a serial that is not a network address', async () => {
    const connect = vi.fn(async () => {});
    const { app, device } = await server({ hosted: { phones: ['emulator-5554'] }, tools: { connect } });
    device.devices = [];
    expect(await ids(app)).toEqual([]);
    expect(connect).not.toHaveBeenCalled();
  });

  it('still lists the others when one cannot be connected', async () => {
    const connect = vi.fn(async () => {
      throw new Error('failed to connect to phone-2:5555');
    });
    const { app } = await server({ hosted: { phones: [PHONE, 'phone-2:5555'] }, tools: { connect } });
    expect(await ids(app)).toEqual([PHONE]);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it('will not open a phone outside its list', async () => {
    const { app, device } = await server();
    device.devices = [phone(PHONE), phone(FOREIGN)];
    const response = await call(app, 'POST', '/api/session/open', { deviceId: FOREIGN, appId: 'com.example' });
    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ error: { code: 'UNKNOWN_PHONE' } });
    expect(device.calls).not.toContain('open');
  });

  it('will not prepare a phone outside its list', async () => {
    const xiaomi = vi.fn(async () => undefined);
    const { app } = await server({ options: { phoneTools: { xiaomi } } });
    const response = await call(app, 'POST', '/api/phone/prepare', { deviceId: FOREIGN });
    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ error: { code: 'UNKNOWN_PHONE' } });
    expect(xiaomi).not.toHaveBeenCalled();
  });
});

describe('Run all when the phone used last is gone', () => {
  const SECOND = 'phone-2:5555';

  /** Records one case on PHONE, which makes it the last used one, then closes the session. */
  async function recorded(hosted: boolean) {
    const ran: string[] = [];
    const run = async (options: RunMaestroOptions): Promise<MaestroRunResult> => {
      ran.push(options.deviceId);
      const outputFile = join(options.debugDir, 'output.txt');
      await writeFile(outputFile, 'Flow Passed\n');
      return { exitCode: 0, durationMs: 1, outputFile, timedOut: false };
    };
    const made = await server({
      hosted: hosted ? { phones: [PHONE, SECOND] } : null,
      options: { maestro: { run, findBin: () => '/opt/maestro/bin/maestro', androidHome: () => undefined, findFfmpeg: () => undefined } },
    });
    const headers: Record<string, string> = hosted ? PROXIED : { host: '127.0.0.1:4711' };
    const send = async (url: string, payload?: object) => {
      const response = await call(made.app, 'POST', url, payload, headers);
      expect(response.status, url).toBeLessThan(300);
      return response;
    };
    await send('/api/session/open', { deviceId: PHONE, appId: 'com.example' });
    await send('/api/case/start', { name: 'Go back' });
    await send('/api/action/back');
    await send('/api/case/finish');
    await send('/api/session/close');
    return { ...made, headers, ran };
  }

  const finished = (app: FastifyInstance, headers: Record<string, string>) =>
    vi.waitFor(async () => expect((await call(app, 'GET', '/api/suite/current', undefined, headers)).body.status).not.toBe('running'), { timeout: 5000 });

  it('runs on the workspace\'s own phone when hosted, never another customer\'s', async () => {
    const { app, device, headers, ran } = await recorded(true);
    device.devices = [phone(FOREIGN), phone(SECOND)];
    const response = await call(app, 'POST', '/api/suite/run', {}, headers);
    expect(response.status).toBe(202);
    expect(response.body.deviceId).toBe(SECOND);
    await finished(app, headers);
    expect(new Set(ran)).toEqual(new Set([SECOND]));
  });

  it('says there is no device when none of its phones is connected', async () => {
    const { app, device, headers, ran } = await recorded(true);
    device.devices = [phone(FOREIGN)];
    const response = await call(app, 'POST', '/api/suite/run', {}, headers);
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ error: { code: 'NO_DEVICE' } });
    expect(ran).toEqual([]);
  });

  it('still asks for the phone on someone\'s own computer', async () => {
    const { app, device, headers, ran } = await recorded(false);
    device.devices = [phone('emulator-5558')];
    const response = await call(app, 'POST', '/api/suite/run', {}, headers);
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ error: { code: 'NO_DEVICE' } });
    expect(ran).toEqual([]);
  });
});
