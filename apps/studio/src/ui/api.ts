import type { ScrollDirection } from '@ariadne/core/types';
import { APK_TYPE } from '../shared/api-types.ts';
import type {
  ActionResponse,
  AddCaseStepRequest,
  ApiErrorBody,
  AppInstallResponse,
  BlockDetail,
  BlockRecordingResponse,
  BlockSaveRequest,
  CaseBlockDraft,
  CaseBlockRequest,
  CandidatesResponse,
  CaseDetailResponse,
  CaseFinishResponse,
  CasePatch,
  CaseStartResponse,
  CurrentCaseView,
  DeviceInfo,
  PhonePrepareResponse,
  PhoneStatus,
  EditRequest,
  FileContent,
  FileListResponse,
  FileRootsResponse,
  HostInfo,
  KeyRequest,
  PinchRequest,
  ProjectInfo,
  RotateRequest,
  RunView,
  ScreenPick,
  ScreenState,
  SessionInfo,
  SetupInfo,
  StepPatch,
  SuiteView,
  SwipeRequest,
  ToolInstallStatus,
  WaitForRequest,
  WaitRequest,
} from '../shared/api-types.ts';
import { appUrl } from './host.ts';

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

async function request<T>(method: Method, url: string, body?: unknown): Promise<T> {
  const file = body instanceof Blob;
  const response = await fetch(appUrl(url), {
    method,
    headers: body === undefined ? {} : { 'content-type': file ? APK_TYPE : 'application/json' },
    body: body === undefined ? undefined : file ? body : JSON.stringify(body),
  });
  const text = await response.text();
  const data: unknown = text ? JSON.parse(text) : null;
  if (!response.ok) {
    const error = (data as ApiErrorBody | null)?.error;
    throw new ApiError(error?.code ?? 'HTTP_ERROR', error?.message ?? `${method} ${url} failed (${response.status})`, response.status);
  }
  return data as T;
}

const blockUrl = (file: string) => `/api/blocks/detail?file=${encodeURIComponent(file)}`;
const caseUrl = (caseId: string) => `/api/cases/${encodeURIComponent(caseId)}`;

export type ExportFormat = 'md' | 'html' | 'xlsx';

/** What the person making an evidence pack writes in; empty texts are left out. */
export type EvidenceDetails = {
  release: string;
  testedBy: string;
  signoffRole: string;
  knownIssues: string;
  conclusion: string;
  screens: 'all' | 'checks';
};

export const api = {
  host: () => request<HostInfo>('GET', '/api/host'),
  installApp: (deviceId: string, apk: File) => request<AppInstallResponse>('POST', `/api/app/install?deviceId=${encodeURIComponent(deviceId)}`, apk),
  project: () => request<ProjectInfo>('GET', '/api/project'),
  fileRoots: () => request<FileRootsResponse>('GET', '/api/files'),
  fileList: (path: string) => request<FileListResponse>('GET', `/api/files/list?path=${encodeURIComponent(path)}`),
  fileContent: (path: string) => request<FileContent>('GET', `/api/files/content?path=${encodeURIComponent(path)}`),
  setAppId: (appId: string) => request<ProjectInfo>('PUT', '/api/project', { appId }),
  setRunVideo: (on: boolean) => request<ProjectInfo>('PUT', '/api/project/run-video', { on }),
  setEvidencePack: (on: boolean) => request<ProjectInfo>('PUT', '/api/project/evidence-pack', { on }),
  devices: () => request<DeviceInfo[]>('GET', '/api/devices'),
  session: () => request<SessionInfo>('GET', '/api/session'),
  open: (deviceId: string, appId: string) => request<ScreenState>('POST', '/api/session/open', { deviceId, appId }),
  close: () => request<{ ok: true }>('POST', '/api/session/close'),
  screen: () => request<ScreenState>('GET', '/api/screen'),
  tap: (x: number, y: number) => request<ActionResponse>('POST', '/api/action/tap', { x, y }),
  type: (text: string) => request<ActionResponse>('POST', '/api/action/type', { text }),
  back: () => request<ActionResponse>('POST', '/api/action/back'),
  scroll: (direction: ScrollDirection) => request<ActionResponse>('POST', '/api/action/scroll', { direction }),
  relaunch: () => request<ActionResponse>('POST', '/api/action/relaunch'),
  openLink: (url: string) => request<ActionResponse>('POST', '/api/action/open-link', { url }),
  hideKeyboard: () => request<ActionResponse>('POST', '/api/action/hide-keyboard'),
  longPress: (x: number, y: number) => request<ActionResponse>('POST', '/api/action/long-press', { x, y }),
  doubleTap: (x: number, y: number) => request<ActionResponse>('POST', '/api/action/double-tap', { x, y }),
  swipe: (swipe: SwipeRequest) => request<ActionResponse>('POST', '/api/action/swipe', swipe),
  pressKey: (key: KeyRequest['key']) => request<ActionResponse>('POST', '/api/action/key', { key }),
  rotate: (orientation: RotateRequest['orientation']) => request<ActionResponse>('POST', '/api/action/rotate', { orientation }),
  pinch: (zoom: PinchRequest['zoom']) => request<ActionResponse>('POST', '/api/action/pinch', { zoom }),
  expect: (x: number, y: number) => request<ActionResponse>('POST', '/api/case/expect', { x, y }),
  waitFor: (x: number, y: number) => request<ActionResponse>('POST', '/api/case/wait-for', { x, y } satisfies WaitForRequest),
  /** A wait put after step `after` of the recording; nothing is captured from the phone. */
  insertWait: (seconds: number, after: number) => request<ActionResponse>('POST', '/api/case/wait', { seconds, after } satisfies WaitRequest),
  removeStep: (index: number) => request<CurrentCaseView>('DELETE', `/api/case/steps/${index}`),
  restoreStep: () => request<CurrentCaseView>('POST', '/api/case/steps/restore'),
  setStepSeconds: (index: number, seconds: number) => request<CurrentCaseView>('PATCH', `/api/case/steps/${index}`, { seconds }),
  startCase: (name: string, start: { blocks: CaseBlockRequest[] } | { startFrom: string }) =>
    request<CaseStartResponse>('POST', '/api/case/start', { name, ...start }),
  runBlock: (use: CaseBlockRequest) => request<ActionResponse>('POST', '/api/case/block', use),
  addTestUser: (name: string, values: Record<string, string>) => request<ProjectInfo>('POST', '/api/project/test-users', { name, values }),
  addSavedValues: (values: Record<string, string>) => request<ProjectInfo>('POST', '/api/project/saved-values', { values }),
  blockDetail: (file: string) => request<BlockDetail>('GET', blockUrl(file)),
  createBlock: (block: BlockSaveRequest) => request<BlockDetail>('POST', '/api/blocks', block),
  saveBlock: (file: string, block: BlockSaveRequest) => request<BlockDetail>('PUT', blockUrl(file), block),
  deleteBlock: (file: string) => request<{ ok: true }>('DELETE', blockUrl(file)),
  tryBlock: (use: CaseBlockRequest) => request<ScreenState>('POST', '/api/blocks/try', use),
  recordBlock: (name: string) => request<CaseStartResponse>('POST', '/api/blocks/record', { name }),
  finishBlockRecording: (picks: number[], file: string | undefined) =>
    request<BlockRecordingResponse>('POST', '/api/blocks/record/finish', file === undefined ? { picks } : { picks, file }),
  caseBlockDraft: (caseId: string) => request<CaseBlockDraft>('GET', `${caseUrl(caseId)}/block-draft`),
  pick: (x: number, y: number) => request<ScreenPick>('POST', '/api/screen/pick', { x, y }),
  candidates: () => request<CandidatesResponse>('GET', '/api/case/candidates'),
  finishCase: (picks: number[]) => request<CaseFinishResponse>('POST', '/api/case/finish', { picks }),
  discardCase: () => request<{ ok: true; restored?: boolean }>('POST', '/api/case/discard'),
  currentCase: () => request<CurrentCaseView | null>('GET', '/api/case/current'),
  diagnosticsUrl: (screenshots: boolean) => appUrl(`/api/diagnostics${screenshots ? '?screenshots=1' : ''}`),
  phone: () => request<PhoneStatus>('GET', '/api/phone'),
  phoneStart: () => request<PhoneStatus>('POST', '/api/phone/start'),
  phoneStop: () => request<PhoneStatus>('POST', '/api/phone/stop'),
  preparePhone: (deviceId: string) => request<PhonePrepareResponse>('POST', '/api/phone/prepare', { deviceId }),
  caseDetail: (caseId: string) => request<CaseDetailResponse>('GET', caseUrl(caseId)),
  patchCase: (caseId: string, patch: CasePatch) => request<CaseDetailResponse>('PATCH', caseUrl(caseId), patch),
  patchStep: (caseId: string, index: number, patch: StepPatch) =>
    request<CaseDetailResponse>('PATCH', `${caseUrl(caseId)}/steps/${index}`, patch),
  deleteStep: (caseId: string, index: number) => request<CaseDetailResponse>('DELETE', `${caseUrl(caseId)}/steps/${index}`),
  addCaseWait: (caseId: string, after: number, seconds: number) =>
    request<CaseDetailResponse>('POST', `${caseUrl(caseId)}/steps`, { after, kind: 'wait', seconds } satisfies AddCaseStepRequest),
  deleteExpectation: (caseId: string, position: number) =>
    request<CaseDetailResponse>('DELETE', `${caseUrl(caseId)}/expectations/${position}`),
  splitCase: (caseId: string, atStep: number) => request<CaseDetailResponse>('POST', `${caseUrl(caseId)}/split`, { atStep }),
  duplicateCase: (caseId: string) => request<CaseDetailResponse>('POST', `${caseUrl(caseId)}/duplicate`, {}),
  editCase: (caseId: string, edit: EditRequest) => request<CaseStartResponse>('POST', `${caseUrl(caseId)}/edit`, edit),
  replayCase: (caseId: string) => request<RunView>('POST', `${caseUrl(caseId)}/replay`),
  deleteCase: (caseId: string) => request<{ ok: true }>('DELETE', caseUrl(caseId)),
  runAll: (retryFailed: boolean) => request<SuiteView>('POST', '/api/suite/run', { retryFailed }),
  stopSuite: () => request<SuiteView>('POST', '/api/suite/stop'),
  currentSuite: () => request<SuiteView | null>('GET', '/api/suite/current'),
  refreshScreen: () => request<ScreenState>('POST', '/api/screen/refresh'),
  setup: () => request<SetupInfo>('GET', '/api/setup'),
  installStatus: () => request<ToolInstallStatus>('GET', '/api/setup/install'),
  startInstall: () => request<ToolInstallStatus>('POST', '/api/setup/install', { acceptTerms: true }),
  startEmulator: (name: string) => request<{ ok: true; name: string }>('POST', '/api/setup/emulator', { name }),
  caseExportUrl: (caseId: string, format: ExportFormat) => appUrl(`${caseUrl(caseId)}/export?format=${format}`),
  projectExportUrl: (format: ExportFormat) => appUrl(`/api/export?format=${format}`),
  evidenceUrl: (suiteId: string, details: EvidenceDetails) => {
    const query = new URLSearchParams();
    for (const key of ['release', 'testedBy', 'signoffRole', 'knownIssues', 'conclusion'] as const) {
      const value = details[key].trim();
      if (value) query.set(key, value);
    }
    if (details.screens !== 'all') query.set('screens', details.screens);
    const search = query.toString();
    return appUrl(`/api/suites/${encodeURIComponent(suiteId)}/evidence${search ? `?${search}` : ''}`);
  },
};
