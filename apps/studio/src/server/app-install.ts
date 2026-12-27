// Install app: puts an APK from the person's computer on their cloud phone.
// Only in hosted mode. On your own computer the phone or emulator is yours, and
// you install apps on it the way you always do.
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppInstallError } from '@ariadne/core';
import { APK_TYPE, type AppInstallResponse } from '../shared/api-types.ts';
import { HttpError } from './common.ts';
import type { Hosted } from './hosted.ts';
import { enqueue, suiteRunning, type ServerState } from './state.ts';

export const MAX_APK_BYTES = 500 * 1024 * 1024;
/** An APK is a zip file. */
const ZIP_START = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

/** Passes data through until there is more of it than an APK may have. */
function limited(maxBytes: number): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      seen += chunk.length;
      if (seen > maxBytes) done(new HttpError(413, 'APK_TOO_LARGE', `The app is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`));
      else done(null, chunk);
    },
  });
}

async function startsLikeZip(path: string): Promise<boolean> {
  const file = await open(path);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(ZIP_START.length), 0, ZIP_START.length, 0);
    return bytesRead === ZIP_START.length && buffer.equals(ZIP_START);
  } finally {
    await file.close();
  }
}

function refuseWhileInUse(state: ServerState): void {
  if (suiteRunning(state)) throw new HttpError(409, 'SUITE_RUNNING', 'Run all is running. Wait for it to finish, or stop it.');
  if (state.recorder?.active) throw new HttpError(409, 'CASE_ACTIVE', 'Finish or discard the case being recorded before installing an app.');
}

function phoneOf(request: FastifyRequest): string {
  const { deviceId } = request.query as { deviceId?: unknown };
  return typeof deviceId === 'string' ? deviceId : '';
}

export function registerAppInstallRoute(app: FastifyInstance, state: ServerState, hosted: Hosted, maxBytes = MAX_APK_BYTES): void {
  let installing = false;

  // Its own scope: only this route takes an APK, and it is written to disk as it arrives, never held in memory.
  void app.register(async (scope) => {
    scope.addContentTypeParser(APK_TYPE, (_request, payload, done) => done(null, payload));

    // Before the body is read: a JSON body this size would otherwise be parsed in memory first.
    const onRequest = async (request: FastifyRequest) => {
      if (!hosted.phones.includes(phoneOf(request))) throw new HttpError(404, 'UNKNOWN_PHONE', 'That phone is not part of this workspace.');
      if (request.headers['content-type'] !== APK_TYPE) throw new HttpError(415, 'NOT_AN_APK', 'Choose an APK file.');
      refuseWhileInUse(state);
      if (installing) throw new HttpError(409, 'INSTALL_RUNNING', 'Another app is being installed. Wait for it to finish.');
    };

    scope.post('/api/app/install', { bodyLimit: maxBytes, onRequest }, async (request): Promise<AppInstallResponse> => {
      if (!request.body) throw new HttpError(400, 'NOT_AN_APK', 'This file is empty.');
      // Checked again: two uploads can both pass the check above before either gets here.
      if (installing) throw new HttpError(409, 'INSTALL_RUNNING', 'Another app is being installed. Wait for it to finish.');
      installing = true;
      const deviceId = phoneOf(request);
      const path = join(state.scratchDir, `upload-${randomUUID()}.apk`);
      try {
        await pipeline(request.body as Readable, limited(maxBytes), createWriteStream(path));
        if (!(await startsLikeZip(path))) throw new HttpError(400, 'NOT_AN_APK', 'This file is not an APK.');
        // The upload can take minutes, and a recording or Run all may have started meanwhile.
        refuseWhileInUse(state);
        return await enqueue(state, async () => {
          refuseWhileInUse(state);
          const before = await hosted.tools.installedApps(deviceId).catch(() => undefined);
          await hosted.tools.install(deviceId, path);
          const after = before ? await hosted.tools.installedApps(deviceId).catch(() => []) : [];
          // An update adds no app, and then the id in the App id field is most likely right already.
          const added = after.filter((id) => !before?.includes(id));
          return added.length === 1 ? { appId: added[0]! } : {};
        });
      } catch (error) {
        if (error instanceof AppInstallError) throw new HttpError(422, 'INSTALL_FAILED', error.message);
        throw error;
      } finally {
        installing = false;
        await rm(path, { force: true }).catch(() => undefined);
      }
    });
  });
}
