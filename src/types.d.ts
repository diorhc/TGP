declare module "*.css" {
  const css: string;
  export default css;
}

type TelDownloadLocation = "browser" | "picker" | "tab" | "auto";
type TelUiStyle = "convex" | "island";
type TelUiTheme = "auto" | "dark" | "light";
type TelUiSurface = "native" | "acrylic";

type TelSettings = {
  _schemaVersion?: number;
  enableNotifications: boolean;
  enableKeyboardShortcuts: boolean;
  enableAdBlocking: boolean;
  enableExperimentalStreamCapture: boolean;
  enableResumeCache: boolean;
  hasSeenOnboarding: boolean;
  downloadLocation: TelDownloadLocation;
  maxActiveDownloads: number;
  fileNameTemplate: string;
  rememberFileNames: boolean;
  seekStep: number;
  rememberPlayback: boolean;
  confirmSend: boolean;
  messageDetails: boolean;
  hideStories: boolean;
  hideReactions: boolean;
  streamerMode: boolean;
  messageFilters: string;
  uiLanguage: string;
  uiStyle: TelUiStyle;
  uiTheme: TelUiTheme;
  uiSurface: TelUiSurface;
};

interface TelThemeOverrides {
  uiStyle?: string | null;
  uiTheme?: string | null;
  uiSurface?: string | null;
}

interface TelResumeRecord {
  key: string;
  url: string;
  mediaKind: "video" | "audio" | string;
  mime: string;
  etag: string | null;
  totalSize: number;
  nextOffset: number;
  chunks: Blob[];
  updatedAt: number;
}

interface TelBatchSummary {
  total: number;
  queued: number;
  active: number;
  retrying: number;
  savedToDisk: number;
  handedToBrowser: number;
  failed: number;
  aborted: number;
  finished: number;
  outstanding: number;
  done: number;
}

interface TelProgressCard {
  id: string;
  element: HTMLElement;
  nameText: HTMLElement;
  metaText: HTMLElement;
  retryBtn: HTMLButtonElement;
  cancelBtn: HTMLButtonElement;
  barFill: HTMLElement;
  actionsRow: HTMLElement;
  url: string;
  fileName: string;
  status: string;
  delivery: string;
  errorText: string;
  retrySeconds: number | null;
  progress: number;
  bytesDone: number;
  totalBytes: number;
  createdAt: number;
}

interface TelErrorLike {
  name?: unknown;
  message?: unknown;
  retryAfterMs?: unknown;
  code?: unknown;
}

declare const __TEL_TEST_BUILD__: boolean;
declare const SCRIPT_VERSION: string;
declare const TELEGRAM_PLUS_LOCALES: Record<string, Record<string, string>>;
declare const PAGE_WINDOW: Window & typeof globalThis;
declare const unsafeWindow:
  | (Window & typeof globalThis & { wrappedJSObject?: Window & typeof globalThis })
  | undefined;
declare const GM:
  | {
      download?: (details: Record<string, unknown>) => { abort?: () => void } | Promise<void>;
    }
  | undefined;
declare const GM_info: { script?: { version?: string } } | undefined;
declare function GM_getValue(key: string, defaultValue?: unknown): unknown;
declare function GM_setValue(key: string, value: unknown): void;
declare function GM_download(
  details: Record<string, unknown>,
): { abort?: () => void } | Promise<void>;
declare function GM_xmlhttpRequest(details: {
  method?: string;
  url: string;
  timeout?: number;
  anonymous?: boolean;
  headers?: Record<string, string>;
  onload?: (response: { status: number; responseText: string }) => void;
  onerror?: (error: unknown) => void;
  ontimeout?: () => void;
}): { abort?: () => void } | undefined;

interface Window {
  showDirectoryPicker?: (options?: Record<string, unknown>) => Promise<FileSystemDirectoryHandle>;
  showSaveFilePicker?: (options?: Record<string, unknown>) => Promise<FileSystemFileHandle>;
  __TEL_TEST_HOOK__?: (api: Record<string, unknown>) => void;
  __TEL_PLUS_LOADED__?: boolean;
  __TEL_PROFILE__?: {
    snapshot: () => Record<string, unknown>;
    reset: () => void;
  };
  __TEL_SELFTEST__?: () => boolean;
}

interface HTMLVideoElement {
  captureStream?: () => MediaStream;
  mozCaptureStream?: () => MediaStream;
  webkitSetPresentationMode?: (mode: string) => void;
  webkitPresentationMode?: string;
}

interface Document {
  webkitFullscreenElement?: Element | null;
}

interface FileSystemWritableFileStream {
  write(data: Blob | BufferSource | string): Promise<void>;
  close(): Promise<void>;
  abort(reason?: unknown): Promise<void>;
}

interface FileSystemFileHandle {
  createWritable(options?: { keepExistingData?: boolean }): Promise<FileSystemWritableFileStream>;
  getFile(): Promise<File>;
}

interface FileSystemDirectoryHandle {
  readonly name: string;
  queryPermission?: (options: { mode: string }) => Promise<string>;
  requestPermission?: (options: { mode: string }) => Promise<string>;
  values?: () => AsyncIterable<FileSystemHandle & { name: string }>;
  keys?: () => AsyncIterable<string> | Iterable<string>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileSystemFileHandle>;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<FileSystemDirectoryHandle>;
  removeEntry(name: string): Promise<void>;
}

interface TelStagingWriter {
  write(chunk: Blob | BufferSource | string): Promise<void>;
  truncate(size: number): Promise<void>;
  seek(position: number): Promise<void>;
  finalize(): Promise<File>;
  abort(): Promise<void>;
  cleanup(): Promise<void>;
}

interface TelBatchRenderData {
  id: string;
  title: string;
  status: string;
  delivery: string;
  percent: number;
  outcome: string;
  canCancel: boolean;
  canRetry: boolean;
}

interface TelDownloadTask {
  id: string;
  url: string;
  fileName: string;
  handle: FileSystemFileHandle | null;
  strategy: string;
  mediaKind: string;
  defaultExtension: string;
  resumeKey: string;
  status: string;
  retryCount: number;
  /** Furthest byte kept across dropped connections; progress past it renews the retries. */
  retryOffset?: number;
  delivery?: string;
  committing?: boolean;
  ownerBatchId?: string | null;
  batchIds?: Set<string>;
  abortController?: AbortController | null;
  retryTimer?: ReturnType<typeof setTimeout> | null;
  resumeState?: import("./download/transport.js").TelTransferPart | null;
  lastProgressTime?: number;
  lastProgressBytes?: number;
  progressStartTime?: number;
  progressStartBytes?: number;
  pauseRequested?: boolean;
  pausedSink?: {
    writable: FileSystemWritableFileStream | TelStagingWriter;
    opfsWriter: TelStagingWriter | null;
    part: import("./download/transport.js").TelTransferPart;
  } | null;
  execute(task: TelDownloadTask): Promise<void>;
  /** Receives 0..1 instead of drawing on this task's own card. */
  onProgress?: (fraction: number) => void;
  clearResume?: () => void;
  onComplete?: () => void;
  release?: () => void;
}

type TelMediaHandler = "downloadVideo" | "downloadImage" | "downloadAudio" | "downloadDocument";
