// Helpers for the hosted studio tests. No adb anywhere: the device session is
// in memory and every cloud phone tool is replaced.
import type { CloudPhoneTools } from '@ariadne/core';
import type { HostedOptions } from '../src/server/hosted.ts';
import { PHONE } from './fake-device.ts';

export { FakeDevice, PHONE, phone } from './fake-device.ts';

export const SECRET = 'proxy-secret-0123456789-0123456789';
/** A phone adb can see that belongs to another workspace. */
export const FOREIGN = 'other-customer:5555';

/** What the proxy adds to a request it passes on. */
export const PROXIED = { 'x-ariadne-proxy-secret': SECRET, host: 'studio.example' };

export const hostedOptions = (extra: Partial<HostedOptions> = {}): HostedOptions => ({ proxySecret: SECRET, basePath: '', phones: [PHONE], ...extra });

/** Cloud phone tools that do nothing; a test replaces the one it looks at. */
export const idleTools = (extra: Partial<CloudPhoneTools> = {}): CloudPhoneTools => ({
  connect: async () => {},
  install: async () => {},
  installedApps: async () => [],
  ...extra,
});
