// Where this studio runs: on the person's own computer, or on a server under a
// path of somebody's address, where they signed in before they got here.
import { createContext, useContext } from 'react';
import type { HostInfo } from '../shared/api-types.ts';

/** The address of an API path or of a link the server sent, both of which start at the studio's root. */
export function appUrl(path: string): string {
  return new URL(document.baseURI).pathname.replace(/\/$/, '') + path;
}

export const HostContext = createContext<HostInfo>({ hosted: false });

/** Where the project and its saved values are, for a sentence such as "Saved on this computer". */
export const savedPlace = (host: HostInfo): string => (host.hosted ? 'in this workspace' : 'on this computer');

export const useHost = (): HostInfo => useContext(HostContext);
