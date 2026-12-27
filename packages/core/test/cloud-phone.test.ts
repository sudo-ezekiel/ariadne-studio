// What a studio on a server tells someone whose APK did not install, and how it
// reads the list of apps on a cloud phone. Both work on text adb prints.
import { describe, expect, it } from 'vitest';
import { installProblem, parsePackages } from '../src/device/cloud-phone.ts';

/** What `adb install` prints, on its two streams, when Android refuses an app. */
const refused = (reason: string) => `Performing Streamed Install\nadb: failed to install x.apk: Failure [${reason}]`;

describe('installProblem', () => {
  it.each([
    ['an app with no build for the phone\'s processor', refused('INSTALL_FAILED_NO_MATCHING_ABIS: Failed to extract native libraries, res=-113'), /built only for ARM phones/],
    ['another signing key', refused('INSTALL_FAILED_UPDATE_INCOMPATIBLE: Existing package com.example.app signatures do not match newer version; ignoring!'), /signed with a different key/],
    ['a signature mismatch reported in words only', refused('Package com.example.app signatures do not match previously installed version'), /signed with a different key/],
    ['a downgrade', refused('INSTALL_FAILED_VERSION_DOWNGRADE: Downgrade detected: Update version code 3 is older than current 7'), /newer version of this app/],
    ['a full phone', refused('INSTALL_FAILED_INSUFFICIENT_STORAGE'), /no room left/],
    ['an Android that is too old', refused('INSTALL_FAILED_OLDER_SDK: Requires newer sdk version #36 (current version is #34)'), /newer version of Android/],
    ['one split of a split app', refused('INSTALL_FAILED_MISSING_SPLIT: Missing split for com.example.app'), /single APK/],
    ['a file that does not parse', refused('INSTALL_PARSE_FAILED_NOT_APK: Failed to parse /data/app/vmdl1.tmp/base.apk'), /has to be an APK/],
    ['an invalid APK', refused('INSTALL_FAILED_INVALID_APK: Split lib_slice was defined multiple times'), /has to be an APK/],
    ['a phone adb cannot find', "adb: device 'phone-1:5555' not found", /does not answer/],
    ['an offline phone', 'adb: device offline', /does not answer/],
    ['no phone at all', 'adb: no devices/emulators found', /does not answer/],
  ])('explains %s', (_name, output, sentence) => {
    expect(installProblem(output)).toMatch(sentence);
  });

  it('names a reason it has no sentence for, so it can be looked up', () => {
    expect(installProblem(refused('INSTALL_FAILED_USER_RESTRICTED: Install canceled by user'))).toBe('Android refused the app (INSTALL_FAILED_USER_RESTRICTED).');
  });

  it.each(['', 'Performing Streamed Install\nadb: something else went wrong'])('still says the install failed for output %j', (output) => {
    expect(installProblem(output)).toBe('The app could not be installed.');
  });
});

describe('parsePackages', () => {
  it('reads one id per line, with Windows line endings', () => {
    expect(parsePackages('package:com.example.app\r\npackage:gr.gov.wallet\r\n')).toEqual(['com.example.app', 'gr.gov.wallet']);
  });

  it('skips blank lines and lines that are not a package', () => {
    const output = '\nWARNING: linker: unused DT entry\npackage:com.example.app\n\n   \npackage:\nnot package:com.other\npackage:com.two words\n  package:com.padded  \n';
    expect(parsePackages(output)).toEqual(['com.example.app', 'com.padded']);
  });

  it('is empty for no output', () => {
    expect(parsePackages('')).toEqual([]);
  });
});
