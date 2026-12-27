// What a studio on a server asks of adb for the phones beside it: reaching one
// over the network, and putting an app on it. On a person's own computer they
// do both themselves, with their own phone or emulator.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { adbPath } from './session.ts';

const execFileAsync = promisify(execFile);

const CONNECT_TIMEOUT_MS = 5_000;
const LIST_TIMEOUT_MS = 10_000;
/** A large app on a busy server takes minutes to install. */
const INSTALL_TIMEOUT_MS = 5 * 60_000;

/** Android refused the app, or adb could not reach the phone. The message is for the person who chose the file. */
export class AppInstallError extends Error {}

export type CloudPhoneTools = {
  /** Connects adb to a phone reached over the network, such as phone-1:5555. */
  connect: (serial: string) => Promise<void>;
  /** Installs an APK, over the app that is there when it is signed the same way. Throws AppInstallError. */
  install: (serial: string, apkPath: string) => Promise<void>;
  /** Ids of the apps that did not come with the phone. */
  installedApps: (serial: string) => Promise<string[]>;
};

/** What Android's reasons mean to someone who has only an APK and a cloud phone. */
const REASONS: Array<[RegExp, string]> = [
  [/INSTALL_FAILED_NO_MATCHING_ABIS/, 'This app is built only for ARM phones, and this cloud phone cannot run it. Ask the developer for a build that includes x86_64.'],
  [
    /INSTALL_FAILED_UPDATE_INCOMPATIBLE|signatures do not match/i,
    'Another build of this app, signed with a different key, is already on the phone. It has to be removed before this one can be installed.',
  ],
  [/INSTALL_FAILED_VERSION_DOWNGRADE/, 'The phone already has a newer version of this app.'],
  [/INSTALL_FAILED_INSUFFICIENT_STORAGE/, 'The phone has no room left for this app.'],
  [/INSTALL_FAILED_OLDER_SDK/, 'This app needs a newer version of Android than this phone has.'],
  [/INSTALL_FAILED_MISSING_SPLIT/, 'This is one part of an app that comes in several files. Ask the developer for a single APK.'],
  [/INSTALL_PARSE_FAILED|INSTALL_FAILED_INVALID_APK|failed to parse|not an apk/i, 'This file is not an app the phone can install. It has to be an APK: an .aab or .xapk file does not work.'],
  [/device .*(not found|offline)|no devices/i, 'The phone does not answer. Reload the device list and try again.'],
];

/** A sentence for what `adb install` printed when it failed. */
export function installProblem(output: string): string {
  const known = REASONS.find(([pattern]) => pattern.test(output));
  if (known) return known[1];
  const code = /INSTALL_[A-Z_]+/.exec(output)?.[0];
  return code ? `Android refused the app (${code}).` : 'The app could not be installed.';
}

/** `pm list packages` prints one "package:com.example.app" per line. */
export function parsePackages(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((line) => /^package:(\S+)$/.exec(line.trim())?.[1])
    .filter((id): id is string => id !== undefined);
}

export const cloudPhoneTools: CloudPhoneTools = {
  connect: async (serial) => {
    await execFileAsync(adbPath(), ['connect', serial], { timeout: CONNECT_TIMEOUT_MS, windowsHide: true });
  },
  install: async (serial, apkPath) => {
    try {
      // -t: builds from Android Studio's Run button are marked test-only, and adb refuses them without it.
      await execFileAsync(adbPath(), ['-s', serial, 'install', '-r', '-t', apkPath], { timeout: INSTALL_TIMEOUT_MS, windowsHide: true });
    } catch (error) {
      const { stdout, stderr, killed } = error as { stdout?: string; stderr?: string; killed?: boolean };
      if (killed) throw new AppInstallError('The install took more than 5 minutes and was stopped.');
      const output = `${stdout ?? ''}\n${stderr ?? ''}`.trim();
      console.error(`[studio] adb install on ${serial} failed: ${output || String(error)}`);
      throw new AppInstallError(installProblem(output));
    }
  },
  installedApps: async (serial) =>
    parsePackages((await execFileAsync(adbPath(), ['-s', serial, 'shell', 'pm', 'list', 'packages', '-3'], { timeout: LIST_TIMEOUT_MS, windowsHide: true })).stdout),
};
