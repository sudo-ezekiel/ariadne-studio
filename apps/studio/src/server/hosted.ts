// Hosted mode: the studio runs on a server beside its phones, and people reach
// it through a proxy that has signed them in. The studio still has no login of
// its own. It answers only to that proxy, which proves itself with a shared
// secret, and it takes the person's name from the proxy.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { CloudPhoneTools, DeviceInfo } from '@ariadne/core';
import type { HostInfo } from '../shared/api-types.ts';
import { crossSite } from './local-only.ts';
import type { ServerState } from './state.ts';

/** The proxy sends the shared secret in this header, and drops one a browser sent. */
export const PROXY_SECRET_HEADER = 'x-ariadne-proxy-secret';
/** Who is signed in, usually an email address. The proxy sets it, and drops one a browser sent. */
export const USER_HEADER = 'x-ariadne-user';

const MIN_SECRET_LENGTH = 32;
const MAX_USER_LENGTH = 200;
/** Goes into the page's <base>, so only plain path segments. */
const BASE_PATH = /^(\/[A-Za-z0-9_-]+)+$/;
const SERIAL = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export type HostedOptions = {
  proxySecret: string;
  /** Where the proxy serves this studio, such as "/w/claims"; empty for the root of its address. */
  basePath: string;
  /** adb serials of the phones this studio may use. adb on a server can see other customers' phones. */
  phones: string[];
  /** The workspace's name, for the top bar. */
  workspace?: string;
};

export type Hosted = HostedOptions & { tools: CloudPhoneTools };

/** The hosted settings are wrong. Starting anyway could leave the studio open to anyone. */
export class HostedSettingsError extends Error {}

const SETTINGS = ['ARIADNE_PROXY_SECRET', 'ARIADNE_BASE_PATH', 'ARIADNE_PHONES', 'ARIADNE_WORKSPACE'] as const;

/** Hosted settings from the environment; undefined for a studio on someone's own computer. */
export function hostedFromEnv(env: NodeJS.ProcessEnv): HostedOptions | undefined {
  const on = env.ARIADNE_HOSTED?.trim() ?? '';
  if (on !== '1') {
    // A server missing the switch would otherwise start with no check on who is asking.
    const set = SETTINGS.filter((name) => env[name]?.trim());
    if (on || set.length > 0) {
      throw new HostedSettingsError(`Set ARIADNE_HOSTED=1 to run behind a proxy${set.length > 0 ? `, or unset ${set.join(', ')}` : ''}.`);
    }
    return undefined;
  }

  const proxySecret = env.ARIADNE_PROXY_SECRET?.trim() ?? '';
  if (proxySecret.length < MIN_SECRET_LENGTH) {
    throw new HostedSettingsError(`ARIADNE_PROXY_SECRET must be at least ${MIN_SECRET_LENGTH} characters. The proxy sends it in ${PROXY_SECRET_HEADER}.`);
  }
  const basePath = (env.ARIADNE_BASE_PATH?.trim() ?? '').replace(/\/+$/, '');
  if (basePath && !BASE_PATH.test(basePath)) {
    throw new HostedSettingsError(`ARIADNE_BASE_PATH must look like /w/claims, with letters, digits, - and _ only, got "${basePath}".`);
  }
  const phones = (env.ARIADNE_PHONES ?? '').split(',').map((serial) => serial.trim()).filter(Boolean);
  const bad = phones.find((serial) => !SERIAL.test(serial));
  if (phones.length === 0 || bad !== undefined) {
    throw new HostedSettingsError(`ARIADNE_PHONES must list the adb serials this studio may use, such as phone-1:5555${bad === undefined ? '' : `, got "${bad}"`}.`);
  }
  const workspace = env.ARIADNE_WORKSPACE?.trim();
  return { proxySecret, basePath, phones, ...(workspace ? { workspace } : {}) };
}

type Headers = Record<string, string | string[] | undefined>;

const digest = (value: string) => createHash('sha256').update(value).digest();

/** True for a request that carries the proxy's secret. */
export function fromProxy(headers: Headers, proxySecret: string): boolean {
  const sent = headers[PROXY_SECRET_HEADER];
  // Digests have one length, so the comparison takes the same time whatever was sent.
  return typeof sent === 'string' && timingSafeEqual(digest(sent), digest(proxySecret));
}

/**
 * False for a request another site made with the signed-in person's cookies.
 * The proxy passes the browser's Host on, so the studio's own page has an
 * Origin equal to it. A scheduled job sends no Origin at all.
 */
export function fromOwnPage(headers: Headers): boolean {
  if (crossSite(headers)) return false;
  const { origin, host } = headers;
  if (origin === undefined) return true;
  try {
    return new URL(String(origin)).host === String(host).toLowerCase();
  } catch {
    return false;
  }
}

export function userOf(headers: Headers): string | undefined {
  const user = [headers[USER_HEADER]].flat()[0]?.trim();
  return user ? user.slice(0, MAX_USER_LENGTH) : undefined;
}

/** The path inside the studio for a path the proxy was asked for; undefined when it is not under `basePath`. */
export function pathWithin(basePath: string, url: string): string | undefined {
  if (!basePath) return url;
  if (!url.startsWith(basePath)) return undefined;
  const rest = url.slice(basePath.length);
  if (rest === '' || rest.startsWith('?')) return `/${rest}`;
  return rest.startsWith('/') ? rest : undefined;
}

/** True for the base path without its slash, where the page's own relative addresses would go wrong. */
export function lacksSlash(basePath: string, url: string): boolean {
  return basePath !== '' && url.split('?')[0] === basePath;
}

const LOCAL_BASE = '<base href="/" />';

/** The built page, told which path it is served under. */
export function pageUnder(basePath: string, html: string): string {
  if (!html.includes(LOCAL_BASE)) throw new Error('The built UI has no <base href="/" />, so it cannot be served under a path. Build it again.');
  return html.replace(LOCAL_BASE, `<base href="${basePath}/" />`);
}

export function hostInfo(hosted: HostedOptions | undefined, headers: Headers): HostInfo {
  if (!hosted) return { hosted: false };
  const user = userOf(headers);
  return { hosted: true, ...(hosted.workspace ? { workspace: hosted.workspace } : {}), ...(user ? { user } : {}) };
}

/**
 * The phones this studio may use: every one adb sees on a person's own
 * computer, only the workspace's own on a server. adb loses a phone it reaches
 * over the network when that phone restarts, so a missing one is connected again.
 */
export async function usableDevices(state: Pick<ServerState, 'session' | 'hosted'>): Promise<DeviceInfo[]> {
  const { session, hosted } = state;
  if (!hosted) return session.listDevices();
  const ours = async () => (await session.listDevices()).filter((device) => hosted.phones.includes(device.id));
  const listed = await ours();
  const lost = hosted.phones.filter((serial) => serial.includes(':') && !listed.some((device) => device.id === serial));
  if (lost.length === 0) return listed;
  await Promise.all(lost.map((serial) => hosted.tools.connect(serial).catch(() => undefined)));
  return ours();
}
