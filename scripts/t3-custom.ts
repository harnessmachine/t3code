#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off -- Serves apps/web/dist and proxies HTTP/WebSocket upgrades over Node HTTP/TCP sockets.
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import type * as NodeStream from "node:stream";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import { DEV_PROXIED_PATH_PREFIXES, isDevProxiedPath } from "@t3tools/shared/devProxy";
import * as Console from "effect/Console";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 4173;
export const DEFAULT_BACKEND = "http://127.0.0.1:3773";
export const DEFAULT_DESKTOP_BACKEND_PORT = 3773;
export const MAX_TCP_PORT = 65_535;
export const DEFAULT_APP_BIN = "/Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta)";

const DESKTOP_BACKEND_PORT_PROBE_HOSTS = ["127.0.0.1", "0.0.0.0", "::"] as const;
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export const HEX_SPEECH_PREFIX = "/_t3-custom/speech/hex/";
export const HEX_SPEECH_STATUS_PATH = "/_t3-custom/speech/hex/status";
export const HEX_SPEECH_TRANSCRIBE_PATH = "/_t3-custom/speech/hex/transcribe";
export const HEX_MAX_PCM_BYTES = 32 * 1024 * 1024;
const HEX_STATUS_TIMEOUT_MS = 1_500;
const HEX_TRANSCRIBE_TIMEOUT_MS = 60_000;
const HEX_WAV_SAMPLE_RATE = 16_000;

export interface HexSpeechServerOptions {
  readonly configDir?: string | undefined;
  readonly isPidAlive?: ((pid: number) => boolean) | undefined;
  readonly statusTimeoutMs?: number | undefined;
  readonly transcribeTimeoutMs?: number | undefined;
  readonly maxPcmBytes?: number | undefined;
}

interface HexLocalConfig {
  readonly port: number;
  readonly token: string;
  readonly pid: number;
  readonly model: string | null;
  readonly language: string | null;
}

function defaultIsPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

export function encodeFloat32PcmToWav(
  pcmBytes: Uint8Array,
  sampleRate = HEX_WAV_SAMPLE_RATE,
): Buffer {
  const sampleCount = Math.floor(pcmBytes.byteLength / 4);
  const dataByteLength = sampleCount * 2;
  const wav = Buffer.allocUnsafe(44 + dataByteLength);

  wav.write("RIFF", 0, 4, "ascii");
  wav.writeUInt32LE(36 + dataByteLength, 4);
  wav.write("WAVE", 8, 4, "ascii");
  wav.write("fmt ", 12, 4, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, 4, "ascii");
  wav.writeUInt32LE(dataByteLength, 40);

  const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, sampleCount * 4);
  for (let i = 0; i < sampleCount; i += 1) {
    const raw = view.getFloat32(i * 4, true);
    const clamped = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
    const sample = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    wav.writeInt16LE(Math.max(-32_768, Math.min(32_767, sample)), 44 + i * 2);
  }
  return wav;
}

function isAllowedHexRequestOrigin(req: NodeHttp.IncomingMessage): boolean {
  const hostHeader = typeof req.headers.host === "string" ? req.headers.host.trim() : "";
  if (hostHeader.length > 0) {
    try {
      const parsedHost = new URL(`http://${hostHeader}`);
      if (!LOOPBACK_HOSTNAMES.has(parsedHost.hostname.toLowerCase())) {
        return false;
      }
    } catch {
      return false;
    }
  }

  const originHeader = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
  if (originHeader.length === 0) {
    return true;
  }

  try {
    const originUrl = new URL(originHeader);
    if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
      return false;
    }
    if (!LOOPBACK_HOSTNAMES.has(originUrl.hostname.toLowerCase())) {
      return false;
    }
    if (hostHeader.length > 0 && originUrl.host.toLowerCase() !== hostHeader.toLowerCase()) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function writeJsonResponse(res: NodeHttp.ServerResponse, statusCode: number, body: unknown): void {
  if (res.destroyed || res.writableEnded) return;
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(payload.byteLength),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function normalizeHexLanguage(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === "auto") return null;
  const base = trimmed.split("-")[0]?.trim() ?? "";
  return base.length > 0 && base !== "auto" ? base : null;
}

const readHexLocalConfig = Effect.fn("t3Custom.readHexLocalConfig")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  configDir: string,
) {
  const apiRaw = yield* fs
    .readFileString(path.join(configDir, "local-api.json"))
    .pipe(Effect.option);
  if (Option.isNone(apiRaw)) return null;

  let parsedApi: unknown;
  try {
    parsedApi = JSON.parse(apiRaw.value);
  } catch {
    return null;
  }
  if (typeof parsedApi !== "object" || parsedApi === null) return null;

  const record = parsedApi as Record<string, unknown>;
  const port = record.port;
  const token = record.token;
  const pid = record.pid;
  if (
    typeof port !== "number" ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > MAX_TCP_PORT ||
    typeof token !== "string" ||
    token.trim().length === 0 ||
    typeof pid !== "number" ||
    !Number.isInteger(pid) ||
    pid <= 0
  ) {
    return null;
  }

  let model: string | null = null;
  let language: string | null = null;
  const settingsRaw = yield* fs
    .readFileString(path.join(configDir, "settings.json"))
    .pipe(Effect.option);
  if (Option.isSome(settingsRaw)) {
    try {
      const parsedSettings = JSON.parse(settingsRaw.value) as Record<string, unknown>;
      const transcription =
        typeof parsedSettings.transcription === "object" && parsedSettings.transcription !== null
          ? (parsedSettings.transcription as Record<string, unknown>)
          : null;
      if (typeof transcription?.model === "string" && transcription.model.trim().length > 0) {
        model = transcription.model.trim();
      }
      if (typeof transcription?.language === "string" && transcription.language.trim().length > 0) {
        language = transcription.language.trim();
      }
    } catch {
      // Ignore malformed settings.json; status/transcribe can still work without defaults.
    }
  }

  return {
    port,
    token,
    pid,
    model,
    language,
  } satisfies HexLocalConfig;
});

function readRequestBodyWithLimit(
  req: NodeHttp.IncomingMessage,
  maxBytes: number,
): Promise<
  { readonly ok: true; readonly body: Buffer } | { readonly ok: false; readonly status: 413 }
> {
  return new Promise((resolve, reject) => {
    const contentLengthHeader = req.headers["content-length"];
    if (typeof contentLengthHeader === "string") {
      const declared = Number(contentLengthHeader);
      if (Number.isFinite(declared) && declared > maxBytes) {
        req.resume();
        resolve({ ok: false, status: 413 });
        return;
      }
    }

    const chunks: Array<Buffer> = [];
    let total = 0;
    let settled = false;

    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      total += chunk.byteLength;
      if (total > maxBytes) {
        settled = true;
        chunks.length = 0;
        req.resume();
        resolve({ ok: false, status: 413 });
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve({ ok: true, body: Buffer.concat(chunks, total) });
    });
    req.on("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    req.on("aborted", () => {
      if (settled) return;
      settled = true;
      reject(new Error("Request aborted"));
    });
  });
}

function extractHexTranscriptText(rawBody: string, contentType: string | null): string | null {
  if (contentType?.toLowerCase().includes("application/json") || rawBody.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(rawBody) as Record<string, unknown>;
      if (typeof parsed.text === "string") return parsed.text;
      if (typeof parsed.transcript === "string") return parsed.transcript;
      return null;
    } catch {
      return null;
    }
  }
  return rawBody.trim();
}

const handleHexSpeechRequest = Effect.fn("t3Custom.handleHexSpeechRequest")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  req: NodeHttp.IncomingMessage,
  res: NodeHttp.ServerResponse,
  requestUrl: URL,
  options?: HexSpeechServerOptions | undefined,
) {
  if (!isAllowedHexRequestOrigin(req)) {
    writeJsonResponse(res, 403, { error: "Forbidden origin" });
    return;
  }

  const configDir =
    options?.configDir ?? path.join(NodeOS.homedir(), "Library", "Application Support", "hex");
  const isPidAlive = options?.isPidAlive ?? defaultIsPidAlive;
  const statusTimeoutMs = options?.statusTimeoutMs ?? HEX_STATUS_TIMEOUT_MS;
  const transcribeTimeoutMs = options?.transcribeTimeoutMs ?? HEX_TRANSCRIBE_TIMEOUT_MS;
  const maxPcmBytes = options?.maxPcmBytes ?? HEX_MAX_PCM_BYTES;

  if (requestUrl.pathname === HEX_SPEECH_STATUS_PATH) {
    if (req.method !== "GET") {
      writeJsonResponse(res, 405, { error: "Method Not Allowed" });
      return;
    }
    const config = yield* readHexLocalConfig(fs, path, configDir);
    if (!config || !isPidAlive(config.pid)) {
      writeJsonResponse(res, 200, {
        available: false,
        model: config?.model ?? null,
        language: config?.language ?? null,
      });
      return;
    }

    const available = yield* Effect.tryPromise({
      try: async () => {
        const response = await fetch(`http://127.0.0.1:${config.port}/models`, {
          method: "GET",
          headers: { Authorization: `Bearer ${config.token}` },
          signal: AbortSignal.timeout(statusTimeoutMs),
        });
        return response.ok;
      },
      catch: () => false,
    }).pipe(Effect.catch(() => Effect.succeed(false)));

    writeJsonResponse(res, 200, {
      available,
      model: config.model,
      language: config.language,
    });
    return;
  }

  if (requestUrl.pathname === HEX_SPEECH_TRANSCRIBE_PATH) {
    if (req.method !== "POST") {
      writeJsonResponse(res, 405, { error: "Method Not Allowed" });
      return;
    }

    const bodyResult = yield* Effect.tryPromise({
      try: () => readRequestBodyWithLimit(req, maxPcmBytes),
      catch: (error) => error,
    }).pipe(Effect.option);
    if (Option.isNone(bodyResult)) {
      if (!res.destroyed && !res.writableEnded) {
        writeJsonResponse(res, 400, { error: "Could not read audio body." });
      }
      return;
    }
    if (!bodyResult.value.ok) {
      writeJsonResponse(res, 413, { error: "Audio payload exceeds 32 MiB limit." });
      return;
    }
    const pcmBuffer = bodyResult.value.body;
    if (pcmBuffer.byteLength < 4) {
      writeJsonResponse(res, 400, { error: "Audio payload is empty." });
      return;
    }

    const config = yield* readHexLocalConfig(fs, path, configDir);
    if (!config || !isPidAlive(config.pid)) {
      writeJsonResponse(res, 503, {
        error: "Hex is not running on this Mac. Open Hex and try again.",
      });
      return;
    }

    const wav = encodeFloat32PcmToWav(pcmBuffer, HEX_WAV_SAMPLE_RATE);
    const upstreamUrl = new URL(`http://127.0.0.1:${config.port}/transcriptions`);
    if (config.model) {
      upstreamUrl.searchParams.set("model", config.model);
    }
    const language =
      normalizeHexLanguage(requestUrl.searchParams.get("language")) ??
      normalizeHexLanguage(config.language);
    if (language) {
      upstreamUrl.searchParams.set("language", language);
    }
    upstreamUrl.searchParams.set("process", "global");

    const abortController = new AbortController();
    const onDisconnect = () => abortController.abort();
    req.once("aborted", onDisconnect);
    res.once("close", onDisconnect);

    try {
      const upstream = yield* Effect.tryPromise({
        try: async () => {
          const response = await fetch(upstreamUrl, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${config.token}`,
              "Content-Type": "audio/wav",
              "Content-Length": String(wav.byteLength),
            },
            body: new Uint8Array(wav.buffer, wav.byteOffset, wav.byteLength),
            signal: AbortSignal.any([
              abortController.signal,
              AbortSignal.timeout(transcribeTimeoutMs),
            ]),
          });
          const text = await response.text();
          return {
            ok: response.ok,
            status: response.status,
            contentType: response.headers.get("content-type"),
            text,
          };
        },
        catch: (error) => error,
      }).pipe(Effect.option);

      if (abortController.signal.aborted) {
        return;
      }
      if (Option.isNone(upstream)) {
        writeJsonResponse(res, 503, {
          error: "Could not reach Hex on this Mac. Make sure Hex is running.",
        });
        return;
      }
      if (!upstream.value.ok) {
        const status = upstream.value.status === 503 ? 503 : 502;
        writeJsonResponse(res, status, {
          error: `Hex transcription failed (HTTP ${upstream.value.status}).`,
        });
        return;
      }
      const transcript = extractHexTranscriptText(upstream.value.text, upstream.value.contentType);
      if (transcript === null) {
        writeJsonResponse(res, 502, {
          error: "Hex returned an unexpected transcription response.",
        });
        return;
      }
      writeJsonResponse(res, 200, { text: transcript });
    } finally {
      req.off("aborted", onDisconnect);
      res.off("close", onDisconnect);
    }
    return;
  }

  writeJsonResponse(res, 404, { error: "Not Found" });
});

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".otf": "font/otf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
};

export class InvalidBackendUrlError extends Schema.TaggedError<InvalidBackendUrlError>()(
  "InvalidBackendUrlError",
  {
    rawUrl: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Invalid --backend URL "${this.rawUrl}": ${this.reason}`;
  }
}

export class DesktopBackendPortError extends Schema.TaggedError<DesktopBackendPortError>()(
  "DesktopBackendPortError",
  {
    reason: Schema.String,
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export class PortConflictError extends Schema.TaggedError<PortConflictError>()(
  "PortConflictError",
  {
    port: Schema.Int,
    source: Schema.String,
  },
) {
  override get message(): string {
    return `Port conflict: static server --port ${this.port} cannot be the same as Desktop backend port (${this.source}=${this.port}). Pass distinct ports for --port and --backend-port.`;
  }
}

export class LauncherError extends Schema.TaggedError<LauncherError>()("LauncherError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}

export const parseLoopbackHttpBackendUrl = Effect.fn("t3Custom.parseLoopbackHttpBackendUrl")(
  function* (rawUrl: string): Effect.fn.Return<URL, InvalidBackendUrlError> {
    const trimmed = rawUrl.trim();
    if (trimmed.length === 0) {
      return yield* new InvalidBackendUrlError({
        rawUrl,
        reason: "URL must not be empty.",
      });
    }

    const parsed = yield* Effect.try({
      try: () => new URL(trimmed),
      catch: () =>
        new InvalidBackendUrlError({
          rawUrl,
          reason: "must be a valid http:// loopback URL (for example http://127.0.0.1:3773).",
        }),
    });

    if (parsed.protocol !== "http:") {
      return yield* new InvalidBackendUrlError({
        rawUrl,
        reason: `only plain http:// loopback backends are supported (got "${parsed.protocol}"); refusing non-HTTP protocol to avoid raw TCP without TLS.`,
      });
    }

    if (parsed.username.length > 0 || parsed.password.length > 0) {
      return yield* new InvalidBackendUrlError({
        rawUrl,
        reason: "embedded credentials are not allowed in --backend URL.",
      });
    }

    if (!LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
      return yield* new InvalidBackendUrlError({
        rawUrl,
        reason: `host "${parsed.hostname}" is not loopback; only 127.0.0.1, localhost, and [::1] are allowed.`,
      });
    }

    return parsed;
  },
);

const isPortAvailableForDesktop = Effect.fn("t3Custom.isPortAvailableForDesktop")(function* (
  port: number,
) {
  const net = yield* NetService.NetService;
  for (const host of DESKTOP_BACKEND_PORT_PROBE_HOSTS) {
    if (!(yield* net.canListenOnHost(port, host))) {
      return false;
    }
  }
  return true;
});

function parsePortString(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed);
  return Number.isInteger(value) && value >= 1 && value <= MAX_TCP_PORT ? value : null;
}

/**
 * DesktopApp.ts:233 requires `T3CODE_PORT` whenever `VITE_DEV_SERVER_URL` is set.
 * Resolve an explicit `--backend-port` / `T3CODE_PORT` (verifying it is free) or
 * scan sequentially from 3773 across the same probe hosts as DesktopApp.ts.
 */
export const resolveDesktopBackendPort = Effect.fn("t3Custom.resolveDesktopBackendPort")(
  function* (input: {
    readonly configuredPort?: number | undefined;
    readonly envPort?: string | undefined;
    readonly startPort?: number | undefined;
    readonly excludedPorts?: ReadonlySet<number> | undefined;
  }): Effect.fn.Return<
    { readonly port: number; readonly selectedByScan: boolean },
    DesktopBackendPortError | PortConflictError,
    NetService.NetService
  > {
    const excludedPorts = input.excludedPorts;

    if (input.configuredPort !== undefined) {
      if (
        !Number.isInteger(input.configuredPort) ||
        input.configuredPort < 1 ||
        input.configuredPort > MAX_TCP_PORT
      ) {
        return yield* new DesktopBackendPortError({
          reason: `Invalid --backend-port value: ${String(input.configuredPort)} (expected integer 1..${MAX_TCP_PORT}).`,
        });
      }
      if (excludedPorts?.has(input.configuredPort)) {
        return yield* new PortConflictError({
          port: input.configuredPort,
          source: "--backend-port",
        });
      }
      if (!(yield* isPortAvailableForDesktop(input.configuredPort))) {
        return yield* new DesktopBackendPortError({
          reason: `Configured backend port ${input.configuredPort} is already in use. Pass another --backend-port <port> or use --serve-only against the running Desktop server.`,
        });
      }
      return { port: input.configuredPort, selectedByScan: false } as const;
    }

    const trimmedEnv = input.envPort?.trim();
    if (trimmedEnv !== undefined && trimmedEnv.length > 0) {
      const parsedEnvPort = parsePortString(trimmedEnv);
      if (parsedEnvPort === null) {
        return yield* new DesktopBackendPortError({
          reason: `Invalid T3CODE_PORT environment value "${trimmedEnv}" (expected integer 1..${MAX_TCP_PORT}).`,
        });
      }
      if (excludedPorts?.has(parsedEnvPort)) {
        return yield* new PortConflictError({
          port: parsedEnvPort,
          source: "T3CODE_PORT",
        });
      }
      if (!(yield* isPortAvailableForDesktop(parsedEnvPort))) {
        return yield* new DesktopBackendPortError({
          reason: `T3CODE_PORT=${parsedEnvPort} is already in use. Pass --backend-port <port> with a free port or use --serve-only against the running Desktop server.`,
        });
      }
      return { port: parsedEnvPort, selectedByScan: false } as const;
    }

    const startPort = input.startPort ?? DEFAULT_DESKTOP_BACKEND_PORT;
    for (let port = startPort; port <= MAX_TCP_PORT; port += 1) {
      if (excludedPorts?.has(port)) {
        continue;
      }
      if (yield* isPortAvailableForDesktop(port)) {
        return { port, selectedByScan: true } as const;
      }
    }

    return yield* new DesktopBackendPortError({
      reason: `No free desktop backend port available between ${startPort} and ${MAX_TCP_PORT}.`,
    });
  },
);

function getMimeType(path: Path.Path, filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? "application/octet-stream";
}

function safeResolveDistFile(path: Path.Path, distDir: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const relative = decoded.replace(/^\/+/, "");
  const resolved = path.resolve(distDir, relative);
  if (resolved !== distDir && !resolved.startsWith(`${distDir}${path.sep}`)) {
    return null;
  }
  return resolved;
}

function normalizeConnectHostname(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "");
}

function proxyHttpRequest(
  req: NodeHttp.IncomingMessage,
  res: NodeHttp.ServerResponse,
  backendUrl: URL,
): void {
  const connectHost = normalizeConnectHostname(backendUrl.hostname);
  const port = Number(backendUrl.port || 80);
  let upstreamResRef: NodeHttp.IncomingMessage | null = null;
  let cleanedUp = false;

  const destroyUpstream = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    upstream.destroy();
    upstreamResRef?.destroy();
  };

  const upstream = NodeHttp.request(
    {
      protocol: "http:",
      hostname: connectHost,
      port,
      method: req.method,
      path: req.url,
      headers: { ...req.headers },
    },
    (upstreamRes) => {
      upstreamResRef = upstreamRes;
      upstreamRes.on("error", () => {
        if (!res.destroyed) res.destroy();
        destroyUpstream();
      });
      upstreamRes.on("aborted", () => {
        if (!res.destroyed) res.destroy();
        destroyUpstream();
      });
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    },
  );

  req.on("aborted", destroyUpstream);
  req.on("error", destroyUpstream);
  res.on("error", destroyUpstream);
  res.on("close", () => {
    if (!res.writableEnded) {
      destroyUpstream();
    }
  });

  upstream.on("error", (error) => {
    cleanedUp = true;
    if (!res.headersSent) {
      res.writeHead(502, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-cache",
      });
    }
    if (!res.writableEnded) {
      res.end(
        `[t3-custom] Could not reach backend at ${backendUrl.origin} (${error.message}).\n` +
          `Start T3 Code on ${backendUrl.origin} or pass --backend <url>.`,
      );
    } else if (!res.destroyed) {
      res.destroy();
    }
    if (!req.destroyed) {
      req.destroy();
    }
  });

  req.pipe(upstream);
}

function proxyWebSocketUpgrade(
  req: NodeHttp.IncomingMessage,
  clientSocket: NodeStream.Duplex,
  head: Buffer,
  backendUrl: URL,
): void {
  const connectHost = normalizeConnectHostname(backendUrl.hostname);
  const port = Number(backendUrl.port || 80);
  const upstreamSocket = NodeNet.connect(port, connectHost, () => {
    const rawHeaders: Array<string> = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      rawHeaders.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    }
    const requestHead = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n${rawHeaders.join("\r\n")}\r\n\r\n`;
    upstreamSocket.write(requestHead);
    if (head.length > 0) {
      upstreamSocket.write(head);
    }
    upstreamSocket.pipe(clientSocket);
    clientSocket.pipe(upstreamSocket);
  });

  let closed = false;
  const destroyBoth = () => {
    if (closed) return;
    closed = true;
    if (!clientSocket.destroyed) clientSocket.destroy();
    if (!upstreamSocket.destroyed) upstreamSocket.destroy();
  };

  upstreamSocket.on("error", () => {
    if (!clientSocket.destroyed && clientSocket.writable) {
      clientSocket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
    }
    destroyBoth();
  });
  upstreamSocket.on("close", destroyBoth);
  upstreamSocket.on("end", () => {
    if (!clientSocket.destroyed) clientSocket.end();
  });

  clientSocket.on("error", destroyBoth);
  clientSocket.on("close", destroyBoth);
  clientSocket.on("end", () => {
    if (!upstreamSocket.destroyed) upstreamSocket.end();
  });
}

const writeChunkToResponse = (
  res: NodeHttp.ServerResponse,
  chunk: Uint8Array,
): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    if (res.destroyed || res.writableEnded) {
      resume(Effect.void);
      return;
    }
    const canContinue = res.write(chunk);
    if (canContinue) {
      resume(Effect.void);
      return;
    }
    const onDone = () => {
      cleanup();
      resume(Effect.void);
    };
    const cleanup = () => {
      res.off("drain", onDone);
      res.off("close", onDone);
      res.off("error", onDone);
    };
    res.once("drain", onDone);
    res.once("close", onDone);
    res.once("error", onDone);
    return Effect.sync(cleanup);
  });

const awaitResponseDisconnect = (
  req: NodeHttp.IncomingMessage,
  res: NodeHttp.ServerResponse,
): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    if (res.destroyed || res.writableEnded || req.aborted) {
      resume(Effect.void);
      return;
    }
    const onDisconnect = () => {
      if (res.writableFinished) return;
      cleanup();
      resume(Effect.void);
    };
    const cleanup = () => {
      res.off("close", onDisconnect);
      res.off("error", onDisconnect);
      req.off("aborted", onDisconnect);
    };
    res.once("close", onDisconnect);
    res.once("error", onDisconnect);
    req.once("aborted", onDisconnect);
    return Effect.sync(cleanup);
  });

const serveFileEffect = Effect.fn("t3Custom.serveFile")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  req: NodeHttp.IncomingMessage,
  res: NodeHttp.ServerResponse,
  filePath: string,
  statusCode = 200,
) {
  const stat = yield* fs.stat(filePath);
  if (res.destroyed || res.writableEnded) return;
  const writeHeaders = () => {
    if (!res.headersSent && !res.destroyed && !res.writableEnded) {
      res.writeHead(statusCode, {
        "Content-Type": getMimeType(path, filePath),
        "Content-Length": String(stat.size),
        "Cache-Control": "no-cache",
      });
    }
  };
  if (req.method === "HEAD") {
    writeHeaders();
    res.end();
    return;
  }

  const streamToResponse = fs.stream(filePath).pipe(
    Stream.runForEach((chunk) =>
      Effect.sync(writeHeaders).pipe(Effect.andThen(writeChunkToResponse(res, chunk))),
    ),
    Effect.andThen(
      Effect.sync(() => {
        if (!res.destroyed && !res.writableEnded) {
          writeHeaders();
          res.end();
        }
      }),
    ),
  );

  yield* Effect.raceFirst(streamToResponse, awaitResponseDisconnect(req, res));
});

const handleStaticRequest = Effect.fn("t3Custom.handleStaticRequest")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  distDir: string,
  indexHtmlPath: string,
  req: NodeHttp.IncomingMessage,
  res: NodeHttp.ServerResponse,
  pathname: string,
) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-cache",
    });
    res.end("Method Not Allowed");
    return;
  }

  const candidate = safeResolveDistFile(path, distDir, pathname);
  if (candidate === null) {
    res.writeHead(400, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-cache",
    });
    res.end("Bad Request");
    return;
  }

  const candidateStat = yield* fs.stat(candidate).pipe(Effect.option);
  if (Option.isSome(candidateStat)) {
    if (candidateStat.value.type === "File") {
      yield* serveFileEffect(fs, path, req, res, candidate, 200);
      return;
    }
    if (candidateStat.value.type === "Directory") {
      const nestedIndex = path.join(candidate, "index.html");
      const nestedStat = yield* fs.stat(nestedIndex).pipe(Effect.option);
      if (Option.isSome(nestedStat) && nestedStat.value.type === "File") {
        yield* serveFileEffect(fs, path, req, res, nestedIndex, 200);
        return;
      }
    }
  }

  if (pathname.startsWith("/assets/")) {
    res.writeHead(404, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-cache",
    });
    res.end("Not Found");
    return;
  }

  if (!(yield* fs.exists(indexHtmlPath))) {
    res.writeHead(404, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-cache",
    });
    res.end("Not Found");
    return;
  }

  yield* serveFileEffect(fs, path, req, res, indexHtmlPath, 200);
});

export function createStaticServer(
  fs: FileSystem.FileSystem,
  path: Path.Path,
  distDir: string,
  proxyTarget: URL | null,
  hexSpeech?: HexSpeechServerOptions | undefined,
): {
  readonly server: NodeHttp.Server;
  readonly closeServer: Effect.Effect<void>;
} {
  const indexHtmlPath = path.join(distDir, "index.html");
  const server = NodeHttp.createServer((req, res) => {
    const requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = requestUrl.pathname;

    if (pathname.startsWith(HEX_SPEECH_PREFIX)) {
      void Effect.runPromise(
        handleHexSpeechRequest(fs, path, req, res, requestUrl, hexSpeech).pipe(
          Effect.catchCause(() =>
            Effect.sync(() => {
              if (res.destroyed) return;
              if (res.headersSent) {
                res.destroy();
              } else if (!res.writableEnded) {
                writeJsonResponse(res, 500, { error: "Internal Server Error" });
              }
            }),
          ),
        ),
      );
      return;
    }

    if (proxyTarget && isDevProxiedPath(pathname)) {
      proxyHttpRequest(req, res, proxyTarget);
      return;
    }

    void Effect.runPromise(
      handleStaticRequest(fs, path, distDir, indexHtmlPath, req, res, pathname).pipe(
        Effect.catchCause(() =>
          Effect.sync(() => {
            if (res.destroyed) return;
            if (res.headersSent) {
              res.destroy();
            } else if (!res.writableEnded) {
              res.writeHead(500, {
                "Content-Type": "text/plain; charset=utf-8",
                "Cache-Control": "no-cache",
              });
              res.end("Internal Server Error");
            }
          }),
        ),
      ),
    );
  });

  const activeUpgradeSockets = new Set<NodeStream.Duplex>();
  const destroyActiveUpgradeSockets = () => {
    for (const socket of activeUpgradeSockets) {
      if (!socket.destroyed) socket.destroy();
    }
    activeUpgradeSockets.clear();
  };

  if (proxyTarget) {
    server.on("upgrade", (req, socket, head) => {
      const requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      if (isDevProxiedPath(requestUrl.pathname)) {
        activeUpgradeSockets.add(socket);
        socket.once("close", () => {
          activeUpgradeSockets.delete(socket);
        });
        proxyWebSocketUpgrade(req, socket, head, proxyTarget);
      } else {
        socket.destroy();
      }
    });
  }

  server.on("close", destroyActiveUpgradeSockets);

  const closeServer = Effect.callback<void>((resume) => {
    destroyActiveUpgradeSockets();
    server.closeIdleConnections?.();
    server.closeAllConnections?.();
    server.close(() => resume(Effect.void));
  });

  return { server, closeServer };
}

export const startStaticServer = Effect.fn("t3Custom.startStaticServer")(function* (input: {
  readonly distDir: string;
  readonly host: string;
  readonly port: number;
  readonly proxyTarget: URL | null;
  readonly hexSpeech?: HexSpeechServerOptions | undefined;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* Effect.acquireRelease(
    Effect.callback<
      {
        readonly server: NodeHttp.Server;
        readonly port: number;
        readonly url: string;
        readonly closeServer: Effect.Effect<void>;
      },
      LauncherError
    >((resume) => {
      const { server, closeServer } = createStaticServer(
        fs,
        path,
        input.distDir,
        input.proxyTarget,
        input.hexSpeech,
      );
      const onError = (error: Error) => {
        resume(
          Effect.fail(
            new LauncherError({
              reason: `Failed to listen on ${input.host}:${input.port}: ${error.message}`,
            }),
          ),
        );
      };
      server.once("error", onError);
      server.listen(input.port, input.host, () => {
        server.off("error", onError);
        const address = server.address();
        const boundPort =
          typeof address === "object" && address !== null ? address.port : input.port;
        const displayHost = input.host.includes(":") ? `[${input.host}]` : input.host;
        resume(
          Effect.succeed({
            server,
            port: boundPort,
            url: `http://${displayHost}:${boundPort}`,
            closeServer,
          }),
        );
      });
    }),
    ({ closeServer }) => closeServer,
  );
});

const resolveVpExecutable = Effect.fn("t3Custom.resolveVpExecutable")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const candidates = [
    path.join(home, ".local", "share", "vite-plus", "bin", "vp"),
    path.join(home, ".vite-plus", "bin", "vp"),
  ];
  for (const candidate of candidates) {
    if (yield* fs.exists(candidate)) {
      return candidate;
    }
  }
  return "vp";
});

const runWebBuild = Effect.fn("t3Custom.runWebBuild")(function* (repoRoot: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const vpBin = yield* resolveVpExecutable();
  yield* Console.log(`[t3-custom] Building @t3tools/web via ${vpBin}...`);
  const child = yield* spawner.spawn(
    ChildProcess.make(vpBin, ["run", "--filter", "@t3tools/web", "build"], {
      cwd: repoRoot,
      stdout: "inherit",
      stderr: "inherit",
      killSignal: "SIGTERM",
      forceKillAfter: "3000 millis",
    }),
  );
  const exitCode = Number(yield* child.exitCode);
  if (exitCode !== 0) {
    return yield* new LauncherError({
      reason: `@t3tools/web build failed with exit code ${exitCode}.`,
    });
  }
}, Effect.scoped);

export const runDesktopChild = Effect.fn("t3Custom.runDesktopChild")(function* (input: {
  readonly appBin: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly forceKillAfter?: Duration.Input | undefined;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(input.appBin, [], {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      env: input.env,
      extendEnv: false,
      killSignal: "SIGTERM",
      forceKillAfter: input.forceKillAfter ?? "5000 millis",
    }),
  );
  return Number(yield* child.exitCode);
}, Effect.scoped);

export interface RunCustomLauncherInput {
  readonly desktop: boolean;
  readonly serveOnly: boolean;
  readonly build: boolean;
  readonly host: string;
  readonly port: number;
  readonly backend: string;
  readonly backendPort: number | undefined;
  readonly noProxy: boolean;
  readonly t3Home: string | undefined;
  readonly appBin: string;
  readonly distDir?: string | undefined;
  readonly forceKillAfter?: Duration.Input | undefined;
}

export const runCustomLauncher = Effect.fn("t3Custom.runCustomLauncher")(function* (
  input: RunCustomLauncherInput,
) {
  if (input.desktop && input.serveOnly) {
    return yield* new LauncherError({
      reason: "Cannot combine --desktop and --serve-only. Choose one mode.",
    });
  }

  const mode = input.serveOnly ? "serve-only" : "desktop";
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const repoRoot = yield* path.fromFileUrl(new URL("..", import.meta.url));
  const distDir = input.distDir ?? path.join(repoRoot, "apps", "web", "dist");

  // Validate --backend BEFORE binding the server socket.
  const proxyTarget =
    mode === "serve-only" && !input.noProxy
      ? yield* parseLoopbackHttpBackendUrl(input.backend)
      : null;

  if (input.build) {
    yield* runWebBuild(repoRoot);
  }

  const indexHtmlPath = path.join(distDir, "index.html");
  if (!(yield* fs.exists(indexHtmlPath))) {
    return yield* new LauncherError({
      reason: `Missing ${indexHtmlPath}. Run with --build or run "vp run --filter @t3tools/web build" first.`,
    });
  }

  if (mode === "serve-only") {
    const server = yield* startStaticServer({
      distDir,
      host: input.host,
      port: input.port,
      proxyTarget,
    });
    yield* Console.log(
      `[t3-custom] Mode: --serve-only (recommended for daily use with official Desktop)`,
    );
    yield* Console.log(`[t3-custom] Serving ${distDir} at ${server.url}`);
    if (proxyTarget !== null) {
      yield* Console.log(
        `[t3-custom] Proxying ${DEV_PROXIED_PATH_PREFIXES.join(", ")} -> ${proxyTarget.origin}`,
      );
      yield* Console.log(
        `[t3-custom] Open ${server.url} in your browser while T3 Code (Beta).app runs normally (keeps auto-updates, Apple signature, passkeys, and T3 Connect).`,
      );
    } else {
      yield* Console.log(
        `[t3-custom] Proxy disabled (--no-proxy). Open ${server.url} in your browser.`,
      );
    }
    yield* Console.log("[t3-custom] Press Ctrl+C to stop.");
    return yield* Effect.never;
  }

  const resolvedT3Home = input.t3Home?.trim() || env.T3CODE_HOME?.trim() || path.join(home, ".t3");
  const stateDbPath = path.join(resolvedT3Home, "userdata", "statev2.sqlite");
  if (!(yield* fs.exists(stateDbPath))) {
    return yield* new LauncherError({
      reason: `Expected T3 Code state database at ${stateDbPath}. Pass --t3-home <dir> if your state lives elsewhere.`,
    });
  }
  if (!(yield* fs.exists(input.appBin))) {
    return yield* new LauncherError({
      reason: `T3 Code Desktop binary not found at ${input.appBin}. Pass --app <path> to override.`,
    });
  }

  const excludedBackendPorts = input.port > 0 ? new Set([input.port]) : undefined;
  const backendPortSelection = yield* resolveDesktopBackendPort({
    configuredPort: input.backendPort,
    envPort: env.T3CODE_PORT,
    excludedPorts: excludedBackendPorts,
  });

  const server = yield* startStaticServer({
    distDir,
    host: input.host,
    port: input.port,
    proxyTarget: null,
  });

  yield* Console.log(`[t3-custom] Serving ${distDir} at ${server.url}`);
  yield* Console.log(`[t3-custom] Launching Desktop: ${input.appBin}`);
  yield* Console.log(`[t3-custom] T3CODE_HOME=${resolvedT3Home}`);
  yield* Console.log(
    `[t3-custom] T3CODE_PORT=${backendPortSelection.port}${backendPortSelection.selectedByScan ? " (auto-selected free port)" : ""}`,
  );
  yield* Console.log(`[t3-custom] VITE_DEV_SERVER_URL=${server.url}`);
  yield* Console.log(
    "[t3-custom] Warning: official auto-updates are disabled while VITE_DEV_SERVER_URL is set; open T3 Code (Beta).app normally from time to time to receive updates, or use --serve-only.",
  );

  const exitCode = yield* runDesktopChild({
    appBin: input.appBin,
    env: {
      ...env,
      T3CODE_HOME: resolvedT3Home,
      T3CODE_PORT: String(backendPortSelection.port),
      VITE_DEV_SERVER_URL: server.url,
    },
    forceKillAfter: input.forceKillAfter,
  });

  if (exitCode !== 0) {
    return yield* new LauncherError({
      reason: `Desktop process exited with code ${exitCode}.`,
    });
  }
}, Effect.scoped);

const PortSchema = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_TCP_PORT }));

const command = Command.make(
  "t3-custom",
  {
    desktop: Flag.Boolean("desktop").pipe(
      Flag.withDescription(
        "Serve apps/web/dist and launch T3 Code Desktop with VITE_DEV_SERVER_URL and T3CODE_PORT (default).",
      ),
      Flag.withDefault(false),
    ),
    serveOnly: Flag.Boolean("serve-only").pipe(
      Flag.withAlias("web"),
      Flag.withDescription(
        "Serve apps/web/dist at http://127.0.0.1:4173 proxied to the normally running official Desktop backend (keeps 100% auto-updates, Apple signature, passkeys, and T3 Connect).",
      ),
      Flag.withDefault(false),
    ),
    build: Flag.Boolean("build").pipe(
      Flag.withDescription("Rebuild @t3tools/web before starting."),
      Flag.withDefault(false),
    ),
    host: Flag.String("host").pipe(
      Flag.withDescription(`Bind address for the static server (default: ${DEFAULT_HOST}).`),
      Flag.withDefault(DEFAULT_HOST),
    ),
    port: Flag.Int("port").pipe(
      Flag.withSchema(PortSchema),
      Flag.withDescription(`Port for the static server (default: ${DEFAULT_PORT}).`),
      Flag.withDefault(DEFAULT_PORT),
    ),
    backend: Flag.String("backend").pipe(
      Flag.withDescription(
        `Loopback http:// backend URL to proxy API/WS requests in --serve-only mode (default: ${DEFAULT_BACKEND}).`,
      ),
      Flag.withDefault(DEFAULT_BACKEND),
    ),
    backendPort: Flag.Int("backend-port").pipe(
      Flag.withSchema(PortSchema),
      Flag.withDescription(
        "Explicit T3CODE_PORT for --desktop mode (falls back to $T3CODE_PORT or scans from 3773).",
      ),
      Flag.optional,
      Flag.map(Option.getOrUndefined),
    ),
    noProxy: Flag.Boolean("no-proxy").pipe(
      Flag.withDescription("Disable API/WS proxying in --serve-only mode."),
      Flag.withDefault(false),
    ),
    t3Home: Flag.String("t3-home").pipe(
      Flag.withDescription(
        "T3CODE_HOME directory for --desktop mode (default: $T3CODE_HOME or ~/.t3).",
      ),
      Flag.optional,
      Flag.map(Option.getOrUndefined),
    ),
    appBin: Flag.String("app").pipe(
      Flag.withDescription(`Path to T3 Code Desktop binary (default: ${DEFAULT_APP_BIN}).`),
      Flag.withDefault(DEFAULT_APP_BIN),
    ),
  },
  runCustomLauncher,
).pipe(
  Command.withDescription(
    "Serve the custom-shell build of apps/web/dist (--serve-only over official Desktop, or --desktop with T3CODE_PORT).",
  ),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(Layer.mergeAll(NodeServices.layer, NetService.layer)),
    NodeRuntime.runMain,
  );
}
