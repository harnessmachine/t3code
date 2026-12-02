// @effect-diagnostics nodeBuiltinImport:off -- Runs real loopback HTTP/TCP servers and sockets to test proxy and shutdown behavior.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import type * as NodeStream from "node:stream";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import * as NetService from "@t3tools/shared/Net";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  DEFAULT_BACKEND,
  HEX_SPEECH_STATUS_PATH,
  HEX_SPEECH_TRANSCRIBE_PATH,
  PortConflictError,
  createStaticServer,
  encodeFloat32PcmToWav,
  parseLoopbackHttpBackendUrl,
  resolveDesktopBackendPort,
  runCustomLauncher,
  startStaticServer,
} from "./t3-custom.ts";

const TestLayer = Layer.mergeAll(NodeServices.layer, NetService.layer);

const isPortConflictError = Schema.is(PortConflictError);

function probeHttpStatus(url: string): Promise<number> {
  return new Promise((resolve) => {
    const req = NodeHttp.get(url, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", () => resolve(0));
  });
}

const httpGet = (url: string) =>
  Effect.callback<
    {
      readonly status: number;
      readonly headers: NodeHttp.IncomingHttpHeaders;
      readonly body: string;
    },
    Error
  >((resume) => {
    const req = NodeHttp.get(url, (res) => {
      const chunks: Array<Buffer> = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        resume(
          Effect.succeed({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      });
      res.on("error", (err) => resume(Effect.fail(err)));
    });
    req.on("error", (err) => resume(Effect.fail(err)));
    return Effect.sync(() => {
      req.destroy();
    });
  });

const createTempDistDir = Effect.fn("test.createTempDistDir")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-custom-test-" });
  const distDir = path.join(root, "dist");
  yield* fs.makeDirectory(path.join(distDir, "assets"), { recursive: true });
  yield* fs.writeFileString(
    path.join(distDir, "index.html"),
    "<!doctype html><html><body>t3-custom-spa</body></html>",
  );
  yield* fs.writeFileString(path.join(distDir, "assets", "app.js"), "console.log('ok');");
  return { root, distDir };
});

const startMockBackend = Effect.fn("test.startMockBackend")(function* () {
  const receivedRequests: Array<{ method: string; url: string }> = [];
  const server = NodeHttp.createServer((req, res) => {
    receivedRequests.push({ method: req.method ?? "GET", url: req.url ?? "/" });
    if (req.url === "/api/auth/session") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ authenticated: false, source: "mock-backend" }));
      return;
    }
    if (req.url === "/.well-known/oauth-authorization-server") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ issuer: "http://127.0.0.1" }));
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
  });

  const upgradeSockets = new Set<NodeStream.Duplex>();
  server.on("upgrade", (_req, socket) => {
    upgradeSockets.add(socket);
    socket.once("close", () => {
      upgradeSockets.delete(socket);
    });
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
    );
    socket.on("data", (chunk) => {
      socket.write(chunk);
    });
    socket.on("end", () => {
      socket.end();
    });
  });

  yield* Effect.acquireRelease(
    Effect.callback<void>((resume) => {
      server.listen(0, "127.0.0.1", () => resume(Effect.void));
    }),
    () =>
      Effect.callback<void>((resume) => {
        for (const socket of upgradeSockets) {
          if (!socket.destroyed) socket.destroy();
        }
        upgradeSockets.clear();
        server.closeAllConnections();
        server.close(() => resume(Effect.void));
      }),
  );

  const address = server.address();
  if (typeof address !== "object" || address === null) {
    throw new Error("Mock backend failed to bind a TCP port.");
  }

  return {
    port: address.port,
    origin: `http://127.0.0.1:${address.port}`,
    receivedRequests,
  };
});

describe("t3-custom launcher", () => {
  describe("parseLoopbackHttpBackendUrl", () => {
    it.effect("accepts loopback http:// URLs", () =>
      Effect.gen(function* () {
        const ipv4 = yield* parseLoopbackHttpBackendUrl("http://127.0.0.1:3773");
        const localhost = yield* parseLoopbackHttpBackendUrl("http://localhost:3773");
        const ipv6 = yield* parseLoopbackHttpBackendUrl("http://[::1]:3773");

        assert.equal(ipv4.origin, "http://127.0.0.1:3773");
        assert.equal(localhost.origin, "http://localhost:3773");
        assert.equal(ipv6.origin, "http://[::1]:3773");
      }),
    );

    it.effect("rejects https://, non-loopback hosts, credentials, and invalid URLs", () =>
      Effect.gen(function* () {
        const invalidCases = [
          "https://127.0.0.1:3773",
          "https://localhost:3773",
          "ws://127.0.0.1:3773",
          "http://example.com:3773",
          "http://192.168.1.50:3773",
          "http://0.0.0.0:3773",
          "http://user:pass@127.0.0.1:3773",
          "not-a-url",
          "",
        ];

        for (const rawUrl of invalidCases) {
          const exit = yield* Effect.exit(parseLoopbackHttpBackendUrl(rawUrl));
          assert.isTrue(Exit.isFailure(exit), `Expected "${rawUrl}" to be rejected`);
        }
      }),
    );

    it.effect("fails runCustomLauncher before binding server when --backend is invalid", () =>
      Effect.gen(function* () {
        const { distDir } = yield* createTempDistDir();
        const exit = yield* Effect.exit(
          runCustomLauncher({
            desktop: false,
            serveOnly: true,
            build: false,
            host: "127.0.0.1",
            port: 0,
            backend: "https://127.0.0.1:3773",
            backendPort: undefined,
            noProxy: false,
            t3Home: undefined,
            appBin: "/nonexistent",
            distDir,
          }),
        );
        assert.isTrue(Exit.isFailure(exit));
      }).pipe(Effect.scoped, Effect.provide(TestLayer)),
    );
  });

  describe("resolveDesktopBackendPort", () => {
    it.effect("uses explicit port when free, rejects when occupied, and scans when omitted", () =>
      Effect.gen(function* () {
        const occupied = NodeNet.createServer();
        yield* Effect.acquireRelease(
          Effect.callback<void>((resume) => {
            occupied.listen(0, "127.0.0.1", () => resume(Effect.void));
          }),
          () =>
            Effect.callback<void>((resume) => {
              occupied.close(() => resume(Effect.void));
            }),
        );
        const occupiedAddr = occupied.address();
        if (typeof occupiedAddr !== "object" || occupiedAddr === null) {
          throw new Error("Expected bound address");
        }
        const occupiedPort = occupiedAddr.port;

        // Occupied explicit port fails fast.
        const occupiedExit = yield* Effect.exit(
          resolveDesktopBackendPort({ configuredPort: occupiedPort }),
        );
        assert.isTrue(Exit.isFailure(occupiedExit));

        // Scan starting at occupiedPort skips it and finds a free port.
        const scanned = yield* resolveDesktopBackendPort({ startPort: occupiedPort });
        assert.isTrue(scanned.selectedByScan);
        assert.notEqual(scanned.port, occupiedPort);
        assert.isAtLeast(scanned.port, occupiedPort + 1);

        // Passing that free port explicitly via envPort succeeds without scan.
        const fromEnv = yield* resolveDesktopBackendPort({ envPort: String(scanned.port) });
        assert.isFalse(fromEnv.selectedByScan);
        assert.equal(fromEnv.port, scanned.port);

        // Invalid T3CODE_PORT env fails.
        const badEnv = yield* Effect.exit(resolveDesktopBackendPort({ envPort: "abc" }));
        assert.isTrue(Exit.isFailure(badEnv));
      }).pipe(Effect.scoped, Effect.provide(TestLayer)),
    );

    it.effect("rejects explicit port conflict and skips excluded static port during scan", () =>
      Effect.gen(function* () {
        // Explicit --backend-port colliding with --port 4173 fails with PortConflictError.
        const explicitConflict = yield* Effect.exit(
          resolveDesktopBackendPort({
            configuredPort: 4173,
            excludedPorts: new Set([4173]),
          }),
        );
        assert.isTrue(Exit.isFailure(explicitConflict));
        if (Exit.isFailure(explicitConflict)) {
          const failure = Cause.findErrorOption(explicitConflict.cause);
          assert.isTrue(
            Option.isSome(failure) && isPortConflictError(failure.value),
            "Expected PortConflictError for explicit --backend-port conflict",
          );
        }

        // Explicit T3CODE_PORT colliding with --port 4173 fails with PortConflictError.
        const envConflict = yield* Effect.exit(
          resolveDesktopBackendPort({
            envPort: "4173",
            excludedPorts: new Set([4173]),
          }),
        );
        assert.isTrue(Exit.isFailure(envConflict));
        if (Exit.isFailure(envConflict)) {
          const failure = Cause.findErrorOption(envConflict.cause);
          assert.isTrue(
            Option.isSome(failure) && isPortConflictError(failure.value),
            "Expected PortConflictError for T3CODE_PORT conflict",
          );
        }

        // Auto-scan when --port is 3773 skips 3773 and picks another free port.
        const scanned = yield* resolveDesktopBackendPort({
          startPort: 3773,
          excludedPorts: new Set([3773]),
        });
        assert.isTrue(scanned.selectedByScan);
        assert.notEqual(scanned.port, 3773);
        assert.isAtLeast(scanned.port, 3774);
      }).pipe(Effect.scoped, Effect.provide(TestLayer)),
    );

    it.effect(
      "rejects --desktop launch when --port and --backend-port are identical before binding",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { root, distDir } = yield* createTempDistDir();
          const t3Home = path.join(root, "t3home");
          yield* fs.makeDirectory(path.join(t3Home, "userdata"), { recursive: true });
          yield* fs.writeFileString(path.join(t3Home, "userdata", "statev2.sqlite"), "");
          const stubBin = path.join(root, "fake-desktop.sh");
          yield* fs.writeFileString(stubBin, "#!/bin/sh\nexit 0\n");

          const exit = yield* Effect.exit(
            runCustomLauncher({
              desktop: true,
              serveOnly: false,
              build: false,
              host: "127.0.0.1",
              port: 4173,
              backend: DEFAULT_BACKEND,
              backendPort: 4173,
              noProxy: false,
              t3Home,
              appBin: stubBin,
              distDir,
            }),
          );
          assert.isTrue(Exit.isFailure(exit));
          if (Exit.isFailure(exit)) {
            const failure = Cause.findErrorOption(exit.cause);
            assert.isTrue(
              Option.isSome(failure) && isPortConflictError(failure.value),
              "Expected PortConflictError from runCustomLauncher when --port === --backend-port",
            );
          }
        }).pipe(Effect.scoped, Effect.provide(TestLayer)),
    );
  });

  describe("static server, SPA fallback, and HTTP/WS proxy", () => {
    it.effect(
      "serves index, SPA routes, static assets, 404 for missing /assets, and proxies HTTP",
      () =>
        Effect.gen(function* () {
          const { distDir } = yield* createTempDistDir();
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* fs.writeFileString(path.join(distDir, "assets", "empty.txt"), "");
          const backend = yield* startMockBackend();
          const proxyTarget = yield* parseLoopbackHttpBackendUrl(backend.origin);
          const server = yield* startStaticServer({
            distDir,
            host: "127.0.0.1",
            port: 0,
            proxyTarget,
          });

          const rootRes = yield* httpGet(`${server.url}/`);
          assert.equal(rootRes.status, 200);
          assert.include(rootRes.body, "t3-custom-spa");

          const spaRes = yield* httpGet(`${server.url}/threads/12345`);
          assert.equal(spaRes.status, 200);
          assert.include(spaRes.body, "t3-custom-spa");

          const assetRes = yield* httpGet(`${server.url}/assets/app.js`);
          assert.equal(assetRes.status, 200);
          assert.include(assetRes.headers["content-type"] ?? "", "text/javascript");

          const emptyRes = yield* httpGet(`${server.url}/assets/empty.txt`);
          assert.equal(emptyRes.status, 200);
          assert.equal(emptyRes.body, "");
          assert.equal(emptyRes.headers["content-length"], "0");

          const missingAssetRes = yield* httpGet(`${server.url}/assets/does-not-exist.js`);
          assert.equal(missingAssetRes.status, 404);

          const apiRes = yield* httpGet(`${server.url}/api/auth/session`);
          assert.equal(apiRes.status, 200);
          const apiJson = JSON.parse(apiRes.body) as { source?: string };
          assert.equal(apiJson.source, "mock-backend");

          const wellKnownRes = yield* httpGet(
            `${server.url}/.well-known/oauth-authorization-server`,
          );
          assert.equal(wellKnownRes.status, 200);
          assert.isAtLeast(backend.receivedRequests.length, 2);
        }).pipe(Effect.scoped, Effect.provide(TestLayer)),
    );

    it.effect("returns 502 cleanly when proxied backend is unreachable", () =>
      Effect.gen(function* () {
        const { distDir } = yield* createTempDistDir();
        const net = yield* NetService.NetService;
        const unusedPort = yield* net.reserveLoopbackPort("127.0.0.1");
        const proxyTarget = yield* parseLoopbackHttpBackendUrl(`http://127.0.0.1:${unusedPort}`);
        const server = yield* startStaticServer({
          distDir,
          host: "127.0.0.1",
          port: 0,
          proxyTarget,
        });

        const res = yield* httpGet(`${server.url}/api/auth/session`);
        assert.equal(res.status, 502);
        assert.include(res.body, "Could not reach backend");
      }).pipe(Effect.scoped, Effect.provide(TestLayer)),
    );

    it.live("proxies WebSocket upgrades and tears down both sockets cleanly on close", () =>
      Effect.gen(function* () {
        const { distDir } = yield* createTempDistDir();
        const backend = yield* startMockBackend();
        const proxyTarget = yield* parseLoopbackHttpBackendUrl(backend.origin);
        const server = yield* startStaticServer({
          distDir,
          host: "127.0.0.1",
          port: 0,
          proxyTarget,
        });

        const upgraded = yield* Effect.promise(
          () =>
            new Promise<string>((resolve, reject) => {
              const socket = NodeNet.connect(server.port, "127.0.0.1", () => {
                socket.write(
                  "GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
                );
              });
              let buf = "";
              socket.on("data", (chunk) => {
                buf += chunk.toString("utf8");
                if (buf.includes("101 Switching Protocols")) {
                  socket.end();
                }
              });
              socket.on("close", () => resolve(buf));
              socket.on("error", reject);
            }),
        );
        assert.include(upgraded, "101 Switching Protocols");
      }).pipe(Effect.scoped, Effect.provide(TestLayer)),
    );

    it.live(
      "shuts down --serve-only quickly (< 1s) and closes client socket while a proxied WebSocket stays open",
      () =>
        Effect.gen(function* () {
          const { distDir } = yield* createTempDistDir();
          const backend = yield* startMockBackend();
          const net = yield* NetService.NetService;
          const servePort = yield* net.reserveLoopbackPort("127.0.0.1");

          const fiber = yield* Effect.forkChild(
            runCustomLauncher({
              desktop: false,
              serveOnly: true,
              build: false,
              host: "127.0.0.1",
              port: servePort,
              backend: backend.origin,
              backendPort: undefined,
              noProxy: false,
              t3Home: undefined,
              appBin: "/nonexistent",
              distDir,
            }),
          );

          // Wait until the --serve-only HTTP server is listening.
          yield* Effect.promise(() =>
            expect
              .poll(() => probeHttpStatus(`http://127.0.0.1:${servePort}/`), { timeout: 5000 })
              .toBe(200),
          );

          // Open a real loopback WebSocket through the --serve-only proxy and leave it open.
          let clientClosed = false;
          let handshakeResolve!: () => void;
          const handshakeReady = new Promise<void>((resolve) => {
            handshakeResolve = resolve;
          });
          const clientClosePromise = new Promise<void>((resolve) => {
            const socket = NodeNet.connect(servePort, "127.0.0.1", () => {
              socket.write(
                "GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
              );
            });
            let handshakeBuf = "";
            let handshakeDone = false;
            socket.on("data", (chunk) => {
              if (handshakeDone) return;
              handshakeBuf += chunk.toString("utf8");
              if (handshakeBuf.includes("101 Switching Protocols")) {
                handshakeDone = true;
                handshakeResolve();
              }
            });
            socket.on("close", () => {
              clientClosed = true;
              resolve();
            });
            socket.on("error", () => {
              // Ignore ECONNRESET when server force-destroys the socket on shutdown.
            });
          });

          yield* Effect.promise(() => handshakeReady);
          assert.isFalse(clientClosed);

          // Interrupt --serve-only WITHOUT disconnecting the client first; must complete in < 1s.
          const interrupted = yield* Fiber.interrupt(fiber).pipe(Effect.timeoutOption("1 second"));
          assert.isTrue(
            Option.isSome(interrupted),
            "Expected --serve-only shutdown with open WS to finish in < 1s",
          );

          const clientClosedInTime = yield* Effect.promise(() => clientClosePromise).pipe(
            Effect.timeoutOption("1 second"),
          );
          assert.isTrue(Option.isSome(clientClosedInTime));
          assert.isTrue(clientClosed);
        }).pipe(Effect.scoped, Effect.provide(TestLayer)),
    );
  });

  describe("desktop launch and graceful shutdown", () => {
    it.live(
      "passes T3CODE_PORT and VITE_DEV_SERVER_URL to Desktop and waits for child exit on interruption",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { root, distDir } = yield* createTempDistDir();
          const t3Home = path.join(root, "t3home");
          yield* fs.makeDirectory(path.join(t3Home, "userdata"), { recursive: true });
          yield* fs.writeFileString(path.join(t3Home, "userdata", "statev2.sqlite"), "");

          const startedFile = path.join(root, "started.txt");
          const exitedFile = path.join(root, "exited.txt");
          const stubBin = path.join(root, "fake-desktop.sh");
          yield* fs.writeFileString(
            stubBin,
            `#!/bin/sh
printf "%s|%s|%s" "$T3CODE_PORT" "$VITE_DEV_SERVER_URL" "$T3CODE_HOME" > "${startedFile}"
trap 'sleep 0.15; printf "clean-exit" > "${exitedFile}"; exit 0' TERM INT
while true; do sleep 0.05; done
`,
          );
          yield* fs.chmod(stubBin, 0o755);

          const net = yield* NetService.NetService;
          const freeBackendPort = yield* net.reserveLoopbackPort("127.0.0.1");

          const fiber = yield* Effect.forkChild(
            runCustomLauncher({
              desktop: true,
              serveOnly: false,
              build: false,
              host: "127.0.0.1",
              port: 0,
              backend: DEFAULT_BACKEND,
              backendPort: freeBackendPort,
              noProxy: false,
              t3Home,
              appBin: stubBin,
              distDir,
              forceKillAfter: "2000 millis",
            }),
          );

          // Wait until the stub Desktop process has started and written its env snapshot.
          yield* Effect.promise(() =>
            expect
              .poll(
                () =>
                  NodeFS.existsSync(startedFile) ? NodeFS.readFileSync(startedFile, "utf8") : "",
                { timeout: 5000 },
              )
              .not.toBe(""),
          );

          const envSnapshot = yield* fs.readFileString(startedFile);
          const [passedPort, passedDevUrl, passedHome] = envSnapshot.split("|");
          assert.equal(passedPort, String(freeBackendPort));
          assert.isTrue(passedDevUrl?.startsWith("http://127.0.0.1:"));
          assert.equal(passedHome, t3Home);

          // Interrupt launcher (same teardown path as SIGINT/SIGTERM) and confirm it waited for child cleanup.
          yield* Fiber.interrupt(fiber);
          assert.isTrue(
            yield* fs.exists(exitedFile),
            "Launcher returned before Desktop child finished handling SIGTERM",
          );
          assert.equal(yield* fs.readFileString(exitedFile), "clean-exit");
        }).pipe(Effect.scoped, Effect.provide(TestLayer)),
    );
  });

  describe("streaming static assets", () => {
    it.live.each([
      { failAfterChunk: false, scenario: "before its first chunk" },
      { failAfterChunk: true, scenario: "after its first chunk" },
    ])("handles a file stream failure $scenario", ({ failAfterChunk }) =>
      Effect.gen(function* () {
        const baseFs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { distDir } = yield* createTempDistDir();
        const assetPath = path.join(distDir, "assets", "app.js");
        const missingPath = path.join(distDir, "missing-stream-file");
        let releaseFailure!: () => void;
        const failureGate = new Promise<void>((resolve) => {
          releaseFailure = resolve;
        });
        const failingFs: FileSystem.FileSystem = {
          ...baseFs,
          stream: (targetPath, options) => {
            if (targetPath !== assetPath) return baseFs.stream(targetPath, options);
            const failure = Stream.fromEffect(Effect.promise(() => failureGate)).pipe(
              Stream.flatMap(() => baseFs.stream(missingPath)),
            );
            return failAfterChunk
              ? Stream.concat(Stream.make(new TextEncoder().encode("partial")), failure)
              : baseFs.stream(missingPath);
          },
        };
        const { server, closeServer } = createStaticServer(failingFs, path, distDir, null);
        yield* Effect.acquireRelease(
          Effect.callback<void>((resume) => {
            server.once("error", (err) => resume(Effect.die(err)));
            server.listen(0, "127.0.0.1", () => resume(Effect.void));
          }),
          () => closeServer,
        );
        const address = server.address();
        if (address === null || typeof address !== "object") throw new Error("No address");
        const result = yield* Effect.promise(
          () =>
            new Promise<{ status: number; body: string; aborted: boolean }>((resolve, reject) => {
              const req = NodeHttp.get(`http://127.0.0.1:${address.port}/assets/app.js`, (res) => {
                let body = "";
                res.on("data", (chunk: Buffer) => {
                  body += chunk.toString("utf8");
                  if (failAfterChunk) releaseFailure();
                });
                res.on("end", () => resolve({ status: res.statusCode ?? 0, body, aborted: false }));
                res.on("aborted", () =>
                  resolve({ status: res.statusCode ?? 0, body, aborted: true }),
                );
                res.on("error", () => {});
              });
              req.on("error", reject);
            }),
        );
        if (failAfterChunk) {
          assert.equal(result.status, 200);
          assert.equal(result.body, "partial");
          assert.isTrue(result.aborted);
          assert.notInclude(result.body, "Internal Server Error");
        } else {
          assert.equal(result.status, 500);
          assert.equal(result.body, "Internal Server Error");
          assert.isFalse(result.aborted);
        }
      }).pipe(Effect.scoped, Effect.provide(TestLayer)),
    );

    it.live(
      "streams static files via fs.stream and stops reading when client disconnects early",
      () =>
        Effect.gen(function* () {
          const baseFs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { distDir } = yield* createTempDistDir();
          const wasmPath = path.join(distDir, "assets", "big.wasm");
          yield* baseFs.writeFile(wasmPath, new Uint8Array(64));

          const TOTAL_CHUNKS = 200;
          const CHUNK_SIZE = 16_384;
          let emittedChunks = 0;
          let readFileCalls = 0;
          const holdSecondChunk = yield* Deferred.make<void>();
          const streamStopped = yield* Deferred.make<void>();

          const streamingFs: FileSystem.FileSystem = {
            ...baseFs,
            stat: (targetPath) =>
              targetPath === wasmPath
                ? baseFs.stat(targetPath).pipe(
                    Effect.map((info) => ({
                      ...info,
                      size: BigInt(TOTAL_CHUNKS * CHUNK_SIZE) as typeof info.size,
                    })),
                  )
                : baseFs.stat(targetPath),
            readFile: (targetPath) => {
              if (targetPath === wasmPath) {
                readFileCalls += 1;
              }
              return baseFs.readFile(targetPath);
            },
            stream: (targetPath, options) => {
              if (targetPath !== wasmPath) {
                return baseFs.stream(targetPath, options);
              }
              return Stream.range(1, TOTAL_CHUNKS).pipe(
                Stream.mapEffect((index) =>
                  Effect.gen(function* () {
                    if (index > 1) {
                      yield* Deferred.await(holdSecondChunk);
                    }
                    emittedChunks += 1;
                    return new Uint8Array(CHUNK_SIZE).fill(0x41);
                  }),
                ),
                Stream.ensuring(Deferred.succeed(streamStopped, undefined).pipe(Effect.ignore)),
              );
            },
          };

          const { server, closeServer } = createStaticServer(streamingFs, path, distDir, null);
          yield* Effect.acquireRelease(
            Effect.callback<void, Error>((resume) => {
              server.once("error", (err) => resume(Effect.fail(err)));
              server.listen(0, "127.0.0.1", () => resume(Effect.void));
            }),
            () => closeServer,
          );

          const address = server.address();
          assert.isTrue(address !== null && typeof address === "object");
          const port = (address as NodeNet.AddressInfo).port;

          // Abort client right after receiving the first data chunk.
          yield* Effect.promise(
            () =>
              new Promise<void>((resolve, reject) => {
                const req = NodeHttp.get(`http://127.0.0.1:${port}/assets/big.wasm`, (res) => {
                  res.once("data", () => {
                    req.destroy();
                    resolve();
                  });
                });
                req.on("error", () => {
                  resolve();
                });
                req.on("timeout", () => reject(new Error("timeout")));
              }),
          );

          const stoppedInTime = yield* Deferred.await(streamStopped).pipe(
            Effect.timeoutOption("1 second"),
          );
          assert.isTrue(
            Option.isSome(stoppedInTime),
            "Expected fs.stream to abort after disconnect",
          );
          assert.equal(readFileCalls, 0, "Expected static file transfer not to call fs.readFile");
          assert.equal(
            emittedChunks,
            1,
            `Expected streaming read to stop after chunk 1 on disconnect, emitted ${emittedChunks}/${TOTAL_CHUNKS}`,
          );
        }).pipe(Effect.scoped, Effect.provide(TestLayer)),
    );
  });

  describe("Hex local speech routes", () => {
    it("encodes 16 kHz mono Float32 PCM into a valid 44-byte RIFF/WAVE 16-bit PCM buffer", () => {
      const samples = new Float32Array([-1.5, -1, 0, 0.5, 1, 1.5, Number.NaN]);
      const pcm = new Uint8Array(samples.buffer);
      const wav = encodeFloat32PcmToWav(pcm, 16_000);

      expect(wav.byteLength).toBe(44 + samples.length * 2);
      expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
      expect(wav.readUInt32LE(4)).toBe(36 + samples.length * 2);
      expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
      expect(wav.toString("ascii", 12, 16)).toBe("fmt ");
      expect(wav.readUInt32LE(16)).toBe(16);
      expect(wav.readUInt16LE(20)).toBe(1);
      expect(wav.readUInt16LE(22)).toBe(1);
      expect(wav.readUInt32LE(24)).toBe(16_000);
      expect(wav.readUInt32LE(28)).toBe(32_000);
      expect(wav.readUInt16LE(32)).toBe(2);
      expect(wav.readUInt16LE(34)).toBe(16);
      expect(wav.toString("ascii", 36, 40)).toBe("data");
      expect(wav.readUInt32LE(40)).toBe(samples.length * 2);

      expect(wav.readInt16LE(44)).toBe(-32_768);
      expect(wav.readInt16LE(46)).toBe(-32_768);
      expect(wav.readInt16LE(48)).toBe(0);
      expect(wav.readInt16LE(50)).toBe(16_384);
      expect(wav.readInt16LE(52)).toBe(32_767);
      expect(wav.readInt16LE(54)).toBe(32_767);
      expect(wav.readInt16LE(56)).toBe(0);
    });

    it.effect(
      "serves /status with mock Hex without leaking token and transcribes PCM via WAV",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { distDir } = yield* createTempDistDir();
          const hexDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-custom-hex-" });
          const secretToken = "hex-super-secret-token-xyz";

          const receivedHexRequests: Array<{
            readonly method: string;
            readonly url: string;
            readonly auth: string | undefined;
            readonly contentType: string | undefined;
            readonly body: Buffer;
          }> = [];

          const mockHex = yield* Effect.acquireRelease(
            Effect.callback<{ readonly server: NodeHttp.Server; readonly port: number }, Error>(
              (resume) => {
                const server = NodeHttp.createServer((req, res) => {
                  const chunks: Array<Buffer> = [];
                  req.on("data", (chunk: Buffer) => chunks.push(chunk));
                  req.on("end", () => {
                    const body = Buffer.concat(chunks);
                    receivedHexRequests.push({
                      method: req.method ?? "GET",
                      url: req.url ?? "/",
                      auth: req.headers.authorization,
                      contentType: req.headers["content-type"],
                      body,
                    });
                    if (req.headers.authorization !== `Bearer ${secretToken}`) {
                      res.writeHead(401, { "Content-Type": "application/json" });
                      res.end(JSON.stringify({ error: "unauthorized" }));
                      return;
                    }
                    if (req.url === "/models") {
                      res.writeHead(200, { "Content-Type": "application/json" });
                      res.end(JSON.stringify([{ id: "gigaam_v3", installed: true }]));
                      return;
                    }
                    if (req.url?.startsWith("/transcriptions")) {
                      res.writeHead(200, { "Content-Type": "application/json" });
                      res.end(JSON.stringify({ text: "Привет мир" }));
                      return;
                    }
                    res.writeHead(404);
                    res.end();
                  });
                });
                server.once("error", (err) => resume(Effect.fail(err)));
                server.listen(0, "127.0.0.1", () => {
                  const addr = server.address() as NodeNet.AddressInfo;
                  resume(Effect.succeed({ server, port: addr.port }));
                });
              },
            ),
            ({ server }) =>
              Effect.callback<void>((resume) => {
                server.closeIdleConnections?.();
                server.closeAllConnections?.();
                server.close(() => resume(Effect.void));
              }),
          );

          yield* fs.writeFileString(
            path.join(hexDir, "local-api.json"),
            JSON.stringify({
              port: mockHex.port,
              token: secretToken,
              apiVersion: "2",
              pid: process.pid,
            }),
          );
          yield* fs.writeFileString(
            path.join(hexDir, "settings.json"),
            JSON.stringify({
              transcription: { model: "gigaam_v3", language: "ru" },
            }),
          );

          const staticServer = yield* startStaticServer({
            distDir,
            host: "127.0.0.1",
            port: 0,
            proxyTarget: null,
            hexSpeech: {
              configDir: hexDir,
              isPidAlive: () => true,
              maxPcmBytes: 1024,
            },
          });

          // 1. /status returns available:true and never leaks token
          const statusRes = yield* Effect.promise(() =>
            fetch(`${staticServer.url}${HEX_SPEECH_STATUS_PATH}`),
          );
          expect(statusRes.status).toBe(200);
          const statusRaw = yield* Effect.promise(() => statusRes.text());
          expect(statusRaw).not.toContain(secretToken);
          const statusJson = JSON.parse(statusRaw) as Record<string, unknown>;
          expect(statusJson).toEqual({
            available: true,
            model: "gigaam_v3",
            language: "ru",
          });

          // 2. /transcribe sends WAV to Hex and returns { text }
          const pcmSamples = new Float32Array([0.1, -0.2, 0.3, -0.4]);
          const transcribeRes = yield* Effect.promise(() =>
            fetch(`${staticServer.url}${HEX_SPEECH_TRANSCRIBE_PATH}?language=ru-RU`, {
              method: "POST",
              headers: {
                Origin: staticServer.url,
                "Content-Type": "application/octet-stream",
              },
              body: new Uint8Array(pcmSamples.buffer),
            }),
          );
          expect(transcribeRes.status).toBe(200);
          expect(yield* Effect.promise(() => transcribeRes.json())).toEqual({
            text: "Привет мир",
          });

          const transcribeReq = receivedHexRequests.find((r) =>
            r.url.startsWith("/transcriptions"),
          );
          expect(transcribeReq).toBeDefined();
          expect(transcribeReq?.auth).toBe(`Bearer ${secretToken}`);
          expect(transcribeReq?.contentType).toBe("audio/wav");
          expect(transcribeReq?.url).toBe(
            "/transcriptions?model=gigaam_v3&language=ru&process=global",
          );
          expect(transcribeReq?.body.toString("ascii", 0, 4)).toBe("RIFF");
          expect(transcribeReq?.body.toString("ascii", 8, 12)).toBe("WAVE");
          expect(transcribeReq?.body.byteLength).toBe(44 + pcmSamples.length * 2);

          // 3. Foreign Origin -> 403
          const foreignStatusRes = yield* Effect.promise(() =>
            fetch(`${staticServer.url}${HEX_SPEECH_STATUS_PATH}`, {
              headers: { Origin: "https://evil.example" },
            }),
          );
          expect(foreignStatusRes.status).toBe(403);

          const foreignTranscribeRes = yield* Effect.promise(() =>
            fetch(`${staticServer.url}${HEX_SPEECH_TRANSCRIBE_PATH}`, {
              method: "POST",
              headers: { Origin: "https://evil.example" },
              body: new Uint8Array(pcmSamples.buffer),
            }),
          );
          expect(foreignTranscribeRes.status).toBe(403);

          // 4. Payload exceeding maxPcmBytes -> 413
          const oversizedRes = yield* Effect.promise(() =>
            fetch(`${staticServer.url}${HEX_SPEECH_TRANSCRIBE_PATH}`, {
              method: "POST",
              headers: { Origin: staticServer.url },
              body: new Uint8Array(2048),
            }),
          );
          expect(oversizedRes.status).toBe(413);
        }).pipe(Effect.scoped, Effect.provide(TestLayer)),
    );

    it.effect(
      "returns available:false on /status and 503 on /transcribe when Hex is not running",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const { distDir } = yield* createTempDistDir();
          const emptyHexDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-custom-no-hex-" });

          const staticServer = yield* startStaticServer({
            distDir,
            host: "127.0.0.1",
            port: 0,
            proxyTarget: null,
            hexSpeech: {
              configDir: emptyHexDir,
              isPidAlive: () => false,
            },
          });

          const statusRes = yield* Effect.promise(() =>
            fetch(`${staticServer.url}${HEX_SPEECH_STATUS_PATH}`),
          );
          expect(statusRes.status).toBe(200);
          expect(yield* Effect.promise(() => statusRes.json())).toEqual({
            available: false,
            model: null,
            language: null,
          });

          const pcm = new Uint8Array(new Float32Array([0.1, 0.2]).buffer);
          const transcribeRes = yield* Effect.promise(() =>
            fetch(`${staticServer.url}${HEX_SPEECH_TRANSCRIBE_PATH}`, {
              method: "POST",
              body: pcm,
            }),
          );
          expect(transcribeRes.status).toBe(503);
        }).pipe(Effect.scoped, Effect.provide(TestLayer)),
    );
  });
});
