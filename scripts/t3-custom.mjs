#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const __filename = NodeURL.fileURLToPath(import.meta.url);
const __dirname = NodePath.dirname(__filename);
const REPO_ROOT = NodePath.resolve(__dirname, "..");
const WEB_DIST_DIR = NodePath.join(REPO_ROOT, "apps", "web", "dist");
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 4173;
const DEFAULT_BACKEND = "http://127.0.0.1:3773";
const DEFAULT_APP_BIN = "/Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta)";

const PROXIED_PREFIXES = ["/api", "/oauth", "/.well-known", "/ws", "/mcp"];

const MIME_TYPES = {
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

function printHelp() {
  console.log(`Usage: node scripts/t3-custom.mjs [options]

Serve the custom-shell build of apps/web/dist and optionally launch T3 Code Desktop against it.

Modes:
  --desktop          Serve apps/web/dist on 127.0.0.1:4173 and launch signed T3 Code Desktop (default)
  --serve-only       Only serve apps/web/dist for browser usage (alias: --web)
  --web              Alias for --serve-only

Options:
  --build            Rebuild apps/web before starting
  --host <host>      Bind address for static server (default: ${DEFAULT_HOST})
  --port <port>      Port for static server (default: ${DEFAULT_PORT})
  --backend <url>    Backend URL to proxy API/WS requests in --serve-only mode (default: ${DEFAULT_BACKEND})
  --no-proxy         Disable API/WS proxying in --serve-only mode
  --t3-home <dir>    T3CODE_HOME directory for --desktop mode (default: $T3CODE_HOME or ~/.t3)
  --app <path>       Path to T3 Code Desktop binary (default: ${DEFAULT_APP_BIN})
  -h, --help         Show this help
`);
}

function parseArgs(argv) {
  const options = {
    mode: "desktop",
    build: false,
    host: DEFAULT_HOST,
    port: DEFAULT_PORT,
    backend: DEFAULT_BACKEND,
    proxy: true,
    t3Home: process.env.T3CODE_HOME?.trim() || NodePath.join(NodeOS.homedir(), ".t3"),
    appBin: DEFAULT_APP_BIN,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--desktop") {
      options.mode = "desktop";
    } else if (arg === "--serve-only" || arg === "--web") {
      options.mode = "serve-only";
    } else if (arg === "--build") {
      options.build = true;
    } else if (arg === "--no-proxy") {
      options.proxy = false;
    } else if (arg === "-h" || arg === "--help") {
      options.help = true;
    } else if (arg === "--host" && argv[i + 1]) {
      options.host = argv[++i];
    } else if (arg === "--port" && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
        throw new Error(`Invalid --port value: ${argv[i]}`);
      }
      options.port = parsed;
    } else if (arg === "--backend" && argv[i + 1]) {
      options.backend = argv[++i];
    } else if (arg === "--t3-home" && argv[i + 1]) {
      options.t3Home = argv[++i];
    } else if (arg === "--app" && argv[i + 1]) {
      options.appBin = argv[++i];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return options;
}

function resolveVpExecutable() {
  const candidates = [
    NodePath.join(NodeOS.homedir(), ".local", "share", "vite-plus", "bin", "vp"),
    NodePath.join(NodeOS.homedir(), ".vite-plus", "bin", "vp"),
    "vp",
  ];
  for (const candidate of candidates) {
    if (candidate === "vp" || NodeFS.existsSync(candidate)) {
      return candidate;
    }
  }
  return "vp";
}

function runBuild() {
  const vpBin = resolveVpExecutable();
  console.log(`[t3-custom] Building @t3tools/web via ${vpBin}...`);
  const result = NodeChildProcess.spawnSync(vpBin, ["run", "--filter", "@t3tools/web", "build"], {
    cwd: REPO_ROOT,
    stdio: "inherit",
    env: process.env,
  });
  if (result.error) {
    throw new Error(`Failed to execute ${vpBin}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`@t3tools/web build failed with exit code ${result.status}`);
  }
}

function isProxiedPath(pathname) {
  return PROXIED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function getMimeType(filePath) {
  const ext = NodePath.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? "application/octet-stream";
}

function safeResolveDistFile(distDir, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const relative = decoded.replace(/^\/+/, "");
  const resolved = NodePath.resolve(distDir, relative);
  if (resolved !== distDir && !resolved.startsWith(distDir + NodePath.sep)) {
    return null;
  }
  return resolved;
}

function proxyHttpRequest(req, res, backendUrl) {
  const upstream = NodeHttp.request(
    {
      protocol: backendUrl.protocol,
      hostname: backendUrl.hostname,
      port: backendUrl.port || (backendUrl.protocol === "https:" ? 443 : 80),
      method: req.method,
      path: req.url,
      headers: { ...req.headers },
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    },
  );

  upstream.on("error", (error) => {
    if (!res.headersSent) {
      res.writeHead(502, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-cache",
      });
    }
    res.end(
      `[t3-custom] Could not reach backend at ${backendUrl.origin} (${error.message}).\n` +
        `Start a T3 Code server on ${backendUrl.origin} or pass --backend <url>.`,
    );
  });

  req.pipe(upstream);
}

function proxyWebSocketUpgrade(req, clientSocket, head, backendUrl) {
  const port = Number(backendUrl.port || (backendUrl.protocol === "https:" ? 443 : 80));
  const upstreamSocket = NodeNet.connect(port, backendUrl.hostname, () => {
    const rawHeaders = [];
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

  const destroyBoth = () => {
    clientSocket.destroy();
    upstreamSocket.destroy();
  };

  upstreamSocket.on("error", () => {
    clientSocket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
    destroyBoth();
  });
  clientSocket.on("error", destroyBoth);
}

function serveFile(req, res, filePath, statusCode = 200) {
  const stat = NodeFS.statSync(filePath);
  res.writeHead(statusCode, {
    "Content-Type": getMimeType(filePath),
    "Content-Length": stat.size,
    "Cache-Control": "no-cache",
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = NodeFS.createReadStream(filePath);
  stream.on("error", () => {
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    }
    res.end("Internal Server Error");
  });
  stream.pipe(res);
}

function createStaticServer(distDir, proxyTarget) {
  const indexHtmlPath = NodePath.join(distDir, "index.html");
  const server = NodeHttp.createServer((req, res) => {
    const requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = requestUrl.pathname;

    if (proxyTarget && isProxiedPath(pathname)) {
      proxyHttpRequest(req, res, proxyTarget);
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-cache",
      });
      res.end("Method Not Allowed");
      return;
    }

    const candidate = safeResolveDistFile(distDir, pathname);
    if (candidate === null) {
      res.writeHead(400, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-cache",
      });
      res.end("Bad Request");
      return;
    }

    if (NodeFS.existsSync(candidate)) {
      const stat = NodeFS.statSync(candidate);
      if (stat.isFile()) {
        serveFile(req, res, candidate, 200);
        return;
      }
      const nestedIndex = NodePath.join(candidate, "index.html");
      if (stat.isDirectory() && NodeFS.existsSync(nestedIndex)) {
        serveFile(req, res, nestedIndex, 200);
        return;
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

    serveFile(req, res, indexHtmlPath, 200);
  });

  if (proxyTarget) {
    server.on("upgrade", (req, socket, head) => {
      const requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      if (isProxiedPath(requestUrl.pathname)) {
        proxyWebSocketUpgrade(req, socket, head, proxyTarget);
      } else {
        socket.destroy();
      }
    });
  }

  return server;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  if (options.build) {
    runBuild();
  }

  const indexHtmlPath = NodePath.join(WEB_DIST_DIR, "index.html");
  if (!NodeFS.existsSync(indexHtmlPath)) {
    throw new Error(
      `Missing ${indexHtmlPath}. Run with --build or run "vp run --filter @t3tools/web build" first.`,
    );
  }

  let proxyTarget = null;
  if (options.mode === "serve-only" && options.proxy) {
    proxyTarget = new URL(options.backend);
  }

  if (options.mode === "desktop") {
    const stateDbPath = NodePath.join(options.t3Home, "userdata", "statev2.sqlite");
    if (!NodeFS.existsSync(stateDbPath)) {
      throw new Error(
        `Expected T3 Code state database at ${stateDbPath}. Pass --t3-home <dir> if your state lives elsewhere.`,
      );
    }
    if (!NodeFS.existsSync(options.appBin)) {
      throw new Error(
        `T3 Code Desktop binary not found at ${options.appBin}. Pass --app <path> to override.`,
      );
    }
  }

  const server = createStaticServer(WEB_DIST_DIR, proxyTarget);

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const serverUrl = `http://${options.host}:${options.port}`;
  console.log(`[t3-custom] Serving ${WEB_DIST_DIR} at ${serverUrl}`);

  let desktopChild = null;
  let shuttingDown = false;

  const shutdown = (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;

    if (desktopChild && desktopChild.exitCode === null && !desktopChild.killed) {
      desktopChild.kill("SIGTERM");
    }

    server.close(() => {
      process.exit(exitCode);
    });
    setTimeout(() => process.exit(exitCode), 1500).unref();
  };

  process.on("SIGINT", () => shutdown(0));
  process.on("SIGTERM", () => shutdown(0));

  if (options.mode === "serve-only") {
    if (proxyTarget) {
      console.log(`[t3-custom] Proxying ${PROXIED_PREFIXES.join(", ")} -> ${proxyTarget.origin}`);
    } else {
      console.log(
        `[t3-custom] Proxy disabled. Point your browser to ${serverUrl} or enable proxying to ${DEFAULT_BACKEND}.`,
      );
    }
    console.log("[t3-custom] Press Ctrl+C to stop.");
    return;
  }

  console.log(`[t3-custom] Launching Desktop: ${options.appBin}`);
  console.log(`[t3-custom] T3CODE_HOME=${options.t3Home}`);
  console.log(`[t3-custom] VITE_DEV_SERVER_URL=${serverUrl}`);

  desktopChild = NodeChildProcess.spawn(options.appBin, [], {
    stdio: "inherit",
    env: {
      ...process.env,
      T3CODE_HOME: options.t3Home,
      VITE_DEV_SERVER_URL: serverUrl,
    },
  });

  desktopChild.on("error", (error) => {
    console.error(`[t3-custom] Failed to launch Desktop: ${error.message}`);
    shutdown(1);
  });

  desktopChild.on("exit", (code, signal) => {
    const exitCode = code ?? (signal ? 1 : 0);
    shutdown(exitCode);
  });
}

main().catch((error) => {
  console.error(`[t3-custom] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
