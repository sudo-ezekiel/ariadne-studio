// The router decodes a path before it finds a route, so /%61pi/project reaches
// /api/project. The Run all lock and the request log have to see it that way
// too. Sent through the real hooks, with a fake device session and Maestro.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MaestroRunResult, RunMaestroOptions } from '@ariadne/core';
import { buildServer } from '../src/server/index.ts';
import { FakeDevice, PHONE, PROXIED, hostedOptions, idleTools } from './hosted-fakes.ts';

let dir: string;
let apps: FastifyInstance[] = [];
let release: () => void = () => undefined;
let lines: string[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ariadne-encoded-path-'));
  lines = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void lines.push(String(line)));
});

afterEach(async () => {
  // A held Run all must end before the server closes.
  release();
  for (const app of apps) {
    await vi.waitFor(async () => expect((await app.inject({ method: 'GET', url: '/api/suite/current' })).body).not.toContain('"status":"running"'), { timeout: 5000 });
    await app.close();
  }
  apps = [];
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

async function server(hosted = false) {
  const held = new Promise<void>((done) => {
    release = done;
  });
  const run = async (options: RunMaestroOptions): Promise<MaestroRunResult> => {
    await held;
    const outputFile = join(options.debugDir, 'output.txt');
    await writeFile(outputFile, 'Flow Passed\n');
    return { exitCode: 0, durationMs: 1, outputFile, timedOut: false };
  };
  const app = await buildServer({
    projectDir: dir,
    uiDir: join(dir, 'no-ui'),
    session: new FakeDevice(),
    maestro: { run, findBin: () => '/opt/maestro/bin/maestro', androidHome: () => undefined, findFfmpeg: () => undefined },
    ...(hosted ? { hosted: hostedOptions(), cloudPhones: idleTools() } : {}),
  });
  apps.push(app);
  return app;
}

async function send(app: FastifyInstance, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, headers: Record<string, string> = {}) {
  const response = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
  return { status: response.statusCode, body: response.headers['content-type']?.includes('json') ? response.json() : response.body };
}

describe('Run all and a percent-encoded path', () => {
  async function running() {
    const app = await server();
    for (const [url, payload] of [
      ['/api/session/open', { deviceId: PHONE, appId: 'com.example' }],
      ['/api/case/start', { name: 'Go back' }],
      ['/api/action/back', undefined],
      ['/api/case/finish', undefined],
      ['/api/suite/run', undefined],
    ] as const) {
      expect((await send(app, 'POST', url, payload)).status, url).toBeLessThan(300);
    }
    return app;
  }

  it('refuses a change sent to an encoded path and leaves the project as it was', async () => {
    const app = await running();
    const response = await send(app, 'PUT', '/%61pi/project', { appId: 'com.other' });
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ error: { code: 'SUITE_RUNNING' } });
    expect((await send(app, 'GET', '/api/project')).body.appId).toBe('com.example');
  });

  // The stop is the one change Run all lets through, however its path is written.
  it.each(['/api/suite/stop', '/%61pi/suite/stop', '/api/suite/%73top'])('still stops Run all for POST %s while other changes are refused', async (url) => {
    const app = await running();
    expect((await send(app, 'PUT', '/%61pi/project', { appId: 'com.other' })).status).toBe(409);
    expect((await send(app, 'POST', url)).status).toBe(200);
  });
});

describe('the request log and a percent-encoded path', () => {
  const studioLines = () => lines.filter((line) => /^\[studio\] .*(GET|POST|PUT) \//.test(line));

  it('has a line for an encoded API path', async () => {
    const app = await server();
    await send(app, 'GET', '/%61pi/devices');
    await vi.waitFor(() => expect(studioLines()).toEqual([expect.stringMatching(/^\[studio\] GET \/%61pi\/devices 200 \d+ms$/)]));
  });

  it('names the signed-in person on that line when hosted', async () => {
    const app = await server(true);
    await send(app, 'GET', '/%61pi/devices', undefined, { ...PROXIED, 'x-ariadne-user': 'maria@example.gr' });
    await vi.waitFor(() => expect(studioLines()).toEqual([expect.stringMatching(/^\[studio\] maria@example\.gr GET \/%61pi\/devices 200 \d+ms$/)]));
  });

  it.each([
    ['GET', 'screen/image'],
    ['POST', 'screen/refresh'],
    ['GET', 'evidence/some-case/step-001.png'],
    ['GET', 'runs/some-run'],
  ] as const)('has no line for %s %s, encoded or not', async (method, path) => {
    const app = await server();
    await send(app, method, `/api/${path}`);
    await send(app, method, `/%61pi/${path}`);
    // A request that is logged, to show the log was listening.
    await send(app, 'GET', '/%61pi/devices');
    await vi.waitFor(() => expect(studioLines()).toEqual([expect.stringContaining('/%61pi/devices')]));
  });
});
