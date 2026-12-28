// plugins/dsh-combo-kit/features/restart/index.js
import { spawn as nodeSpawn } from "node:child_process";
import {
  appendFileSync as nodeAppendFileSync,
  existsSync as existsSync2,
  readFileSync as readFileSync3,
  statSync as statSync2,
  writeFileSync as nodeWriteFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join as join4 } from "node:path";

// plugins/dsh-combo-kit/features/restart/lib/environment.js
function detectEnvironment(ctx) {
  try {
    const marker = ctx && typeof ctx.get === "function" ? ctx.get("desktopProfiles") : void 0;
    if (marker !== void 0 && marker !== null) {
      return "desktop";
    }
  } catch {
  }
  try {
    const pc = ctx && typeof ctx.get === "function" ? ctx.get("profileContext") : void 0;
    const launchedByCli = Array.isArray(process.argv) && process.argv.includes("--profile");
    if (!launchedByCli && pc !== void 0 && pc !== null && typeof pc === "object" && String(pc.name ?? "").toLowerCase() === "desktop") {
      return "desktop";
    }
  } catch {
  }
  return "web";
}
var SUPPORTED_PLATFORMS = Object.freeze(["win32"]);
function supportedPlatform(platform = process.platform) {
  return SUPPORTED_PLATFORMS.includes(platform);
}

// plugins/dsh-combo-kit/features/restart/lib/guard.js
var LOOPBACK = /* @__PURE__ */ new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
var FORWARDED_HEADERS = ["forwarded", "x-forwarded-for", "x-forwarded-proto", "x-forwarded-host", "x-real-ip"];
function loopbackAuthority(host) {
  if (typeof host !== "string") return false;
  const lower = host.toLowerCase();
  const name2 = lower.startsWith("[") ? lower.slice(0, lower.indexOf("]") + 1) : lower.split(":")[0];
  return name2 === "127.0.0.1" || name2 === "localhost" || name2 === "[::1]";
}
function inspectRequest(req) {
  const headers = req.headers ?? {};
  const detail = {
    peer: req.socket?.remoteAddress ?? "",
    host: headers.host,
    origin: headers.origin,
    forwarded: []
  };
  const notes = [];
  if (!LOOPBACK.has(detail.peer)) {
    return { trusted: false, notes: ["peer-not-loopback"], detail };
  }
  for (const k of FORWARDED_HEADERS) {
    if (headers[k] !== void 0) detail.forwarded.push(k);
  }
  if (detail.forwarded.length > 0) notes.push("forwarded-headers");
  if (detail.host === void 0) {
    notes.push("host-absent");
  } else if (!loopbackAuthority(detail.host)) {
    return { trusted: false, notes: ["host-not-loopback"], detail };
  }
  if (detail.origin === void 0) {
    notes.push("origin-absent");
  } else {
    let ok = false;
    try {
      const u = new URL(detail.origin);
      if (u.protocol === "http:" || u.protocol === "https:") {
        ok = detail.host !== void 0 ? u.host === detail.host : loopbackAuthority(u.host);
      }
    } catch {
      ok = false;
    }
    if (!ok) return { trusted: false, notes: ["origin-mismatch"], detail };
  }
  return { trusted: true, notes, detail };
}

// plugins/dsh-combo-kit/features/restart/lib/platform-auth.js
function resolveConnection(ctx) {
  try {
    const connection = ctx && typeof ctx.get === "function" ? ctx.get("connection") : void 0;
    return connection && typeof connection === "object" ? connection : void 0;
  } catch {
    return void 0;
  }
}
function resolveAdmissionCall(connection) {
  if (!connection) return null;
  if (typeof connection.requestRejection === "function") {
    return { style: "rejection", invoke: (req) => connection.requestRejection(req) };
  }
  if (typeof connection.admit === "function") {
    return { style: "admission", invoke: (req) => connection.admit(req) };
  }
  return null;
}
async function inspectPlatformAuth(ctx, req, options = {}) {
  const enforced = options.enforced !== false;
  const connection = resolveConnection(ctx);
  const call = resolveAdmissionCall(connection);
  const available = Boolean(call);
  if (!enforced) return { enforced: false, available, verdict: "skipped" };
  if (!available) return { enforced: true, available: false, verdict: "bypassed" };
  let rejection;
  try {
    const outcome = await call.invoke(req);
    rejection = call.style === "admission" && outcome && typeof outcome === "object" ? "rejection" in outcome ? outcome.rejection : void 0 : outcome;
  } catch (error) {
    return {
      enforced: true,
      available: false,
      verdict: "error",
      error: String(error?.message ?? error)
    };
  }
  if (rejection === void 0 || rejection === null) {
    return { enforced: true, available: true, verdict: "ok" };
  }
  const raw = typeof rejection === "object" ? rejection.status ?? rejection.rejection : rejection;
  const status = Number(raw);
  const code = Number.isFinite(status) && status > 0 ? status : 0;
  if (code === 401) return { enforced: true, available: true, verdict: "unauthorized", status: 401 };
  if (code === 403) return { enforced: true, available: true, verdict: "forbidden", status: 403 };
  return { enforced: true, available: true, verdict: "rejected", status: code };
}

// plugins/dsh-combo-kit/features/restart/lib/tasks.js
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
function resolveProfileDir(ctx, env = process.env) {
  try {
    const profileContext = ctx && typeof ctx.get === "function" ? ctx.get("profileContext") : void 0;
    if (profileContext && typeof profileContext.dir === "string" && profileContext.dir) return profileContext.dir;
  } catch (error) {
  }
  if (env && env.DSH_PROFILE_DIR) return env.DSH_PROFILE_DIR;
  if (env && env.DSH_HOME) return join(env.DSH_HOME, "profiles", env.DSH_PROFILE || "desktop");
  if (env && env.USERPROFILE) return join(env.USERPROFILE, ".dsh", "profiles", "desktop");
  if (env && env.HOME) return join(env.HOME, ".dsh", "profiles", "desktop");
  return "";
}
function inspectActiveTasks(ctx) {
  const result = { available: false, active: false, tasks: 0, jobs: 0 };
  try {
    const agents = ctx && typeof ctx.get === "function" ? ctx.get("agents") : void 0;
    const jobs = ctx && typeof ctx.get === "function" ? ctx.get("jobs") : void 0;
    if (!agents || !jobs || typeof agents.list !== "function" || typeof jobs.list !== "function") return result;
    const liveAgents = agents.list() || [];
    result.available = true;
    const busyAgents = liveAgents.filter((agent) => {
      if (!agent) return false;
      if (agent.status === "running") return true;
      const inbox = agent.inbox;
      if (!inbox) return false;
      const nextTurn = Array.isArray(inbox.nextTurn) ? inbox.nextTurn.length : 0;
      const nextStep = Array.isArray(inbox.nextStep) ? inbox.nextStep.length : 0;
      return nextTurn + nextStep > 0;
    });
    result.tasks = busyAgents.length;
    let busyJobs = 0;
    const seen = /* @__PURE__ */ new Set();
    const rosters = [void 0].concat(liveAgents);
    for (const agent of rosters) {
      let list = [];
      try {
        list = jobs.list(agent ? agent.id : void 0) || [];
      } catch (error) {
        list = [];
      }
      for (const job of list) {
        if (!job || job.status !== "running" && job.status !== "stopping") continue;
        const key = job.id === void 0 || job.id === null ? job : "id:" + job.id;
        if (seen.has(key)) continue;
        seen.add(key);
        busyJobs += 1;
      }
    }
    result.jobs = busyJobs;
    result.active = busyAgents.length > 0 || busyJobs > 0;
  } catch (error) {
    return { available: false, active: false, tasks: 0, jobs: 0 };
  }
  return result;
}
function inspectInstallLock(profileDir, deps = {}) {
  const exists = deps.exists || existsSync;
  const readFile = deps.readFile || ((path) => readFileSync(path, "utf8"));
  const remove = deps.remove || ((path) => rmSync(path, { force: true }));
  const kill = deps.kill || ((pid2) => process.kill(pid2, 0));
  const warn = deps.warn || (() => {
  });
  if (!profileDir) return { locked: false };
  const runPath = join(profileDir, ".plugin-manager", "run.json");
  try {
    if (!exists(runPath)) return { locked: false };
  } catch (error) {
    return { locked: false };
  }
  let record = null;
  try {
    record = JSON.parse(readFile(runPath));
  } catch (error) {
    warn("plugin install lock unreadable, ignoring: " + runPath);
    return { locked: false, unreadable: true };
  }
  const pid = record && Number(record.pid);
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    warn("plugin install lock malformed, ignoring: " + runPath);
    return { locked: false, unreadable: true };
  }
  let alive = false;
  try {
    kill(pid);
    alive = true;
  } catch (error) {
    alive = Boolean(error && error.code === "EPERM");
  }
  if (alive) return { locked: true, pid };
  try {
    remove(runPath);
  } catch (error) {
  }
  return { locked: false, stalePid: pid };
}

// plugins/dsh-combo-kit/features/restart/lib/cooldown.js
var COOLDOWN_MS = 5e3;
function cooldownRemaining(lastAt, now, window = COOLDOWN_MS) {
  if (!Number.isFinite(lastAt) || lastAt <= 0) return 0;
  if (!Number.isFinite(now) || !Number.isFinite(window) || window <= 0) return 0;
  const elapsed = now - lastAt;
  if (elapsed < 0) return 0;
  return elapsed >= window ? 0 : window - elapsed;
}
function receiptStartAt(receipt) {
  const at = receipt && typeof receipt === "object" ? Number(receipt.atMs) : 0;
  return Number.isFinite(at) && at > 0 ? at : 0;
}

// plugins/dsh-combo-kit/features/restart/lib/receipt.js
import { readFileSync as readFileSync2, writeFileSync } from "node:fs";
import { join as join2 } from "node:path";
var RECEIPT_FILE = "restart-now.last.json";
function receiptPath(profileDir) {
  return profileDir ? join2(profileDir, RECEIPT_FILE) : "";
}
function readReceipt(profileDir, deps = {}) {
  const readFile = deps.readFile || ((path) => readFileSync2(path, "utf8"));
  const file = receiptPath(profileDir);
  if (!file) return null;
  try {
    const parsed = JSON.parse(readFile(file));
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch (error) {
    return null;
  }
}
function writeReceipt(profileDir, data, deps = {}) {
  const writeFile = deps.writeFile || ((path, text) => writeFileSync(path, text));
  const file = receiptPath(profileDir);
  if (!file) return false;
  try {
    writeFile(file, JSON.stringify(data, null, 2));
    return true;
  } catch (error) {
    return false;
  }
}
function beginReceipt(profileDir, info, deps = {}) {
  const now = Number(info && info.now) || Date.now();
  const at = new Date(now).toISOString();
  const data = {
    at,
    atMs: now,
    stamp: info && info.stamp ? info.stamp : "",
    hostPid: info && Number(info.hostPid) ? Number(info.hostPid) : 0,
    mainPid: info && Number(info.mainPid) ? Number(info.mainPid) : 0,
    helperPid: info && Number(info.helperPid) ? Number(info.helperPid) : 0
  };
  writeReceipt(profileDir, data, deps);
  return data;
}
var STAGE_KEYS = Object.freeze(["prepMs", "stopMainMs", "hostExitMs", "relaunchMs", "totalMs", "webListenMs"]);

// plugins/dsh-combo-kit/features/restart/lib/helper-src.js
import { readdirSync, unlinkSync } from "node:fs";
import { dirname, join as join3, posix, win32 } from "node:path";
var HOST_GRACE_MS = 15e3;
var RESPAWN_ATTEMPTS = 3;
var RESPAWN_ALIVE_MS = 2500;
var LAUNCH_PROBE_TIMEOUT_MS = 8e3;
var RELISTEN_MS = 2e4;
var RELISTEN_POLL_MS = 500;
var MAIN_STOP_GRACE_MS = 1e4;
var HELPER_PLATFORMS = Object.freeze(["win32", "darwin"]);
function webListenScript(mainPid, timeoutMs, pollMs) {
  return [
    '$ErrorActionPreference = "SilentlyContinue"',
    "$main = " + Math.trunc(Number(mainPid) || 0),
    "$limit = (Get-Date).AddMilliseconds(" + Math.trunc(Number(timeoutMs) || 0) + ")",
    "while ((Get-Date) -lt $limit) {",
    "  $ids = @($main)",
    '  foreach ($child in (Get-CimInstance Win32_Process -Filter ("ParentProcessId=" + $main))) { $ids += $child.ProcessId }',
    "  $hit = Get-NetTCPConnection -State Listen | Where-Object { $ids -contains $_.OwningProcess } | Select-Object -First 1",
    '  if ($hit) { Write-Output ("ok " + $hit.LocalPort); exit 0 }',
    "  Start-Sleep -Milliseconds " + Math.trunc(Number(pollMs) || 0),
    "}",
    'Write-Output "timeout"'
  ].join("\n");
}
function normalizePath(value, platform = "win32") {
  const text = String(value ?? "");
  if (platform === "win32") return text.replace(/\//gu, "\\").replace(/\\+$/u, "").toLowerCase();
  return text.replace(/\/+$/u, "");
}
function tokenizeCommandLine(text) {
  const tokens = [];
  let current = "";
  let started = false;
  let inQuotes = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\\" && text[index + 1] === '"') {
      current += '"';
      started = true;
      index += 1;
      continue;
    }
    if (char === '"') {
      inQuotes = !inQuotes;
      started = true;
      continue;
    }
    if (!inQuotes && (char === " " || char === "	")) {
      if (started) {
        tokens.push(current);
        current = "";
        started = false;
      }
      continue;
    }
    current += char;
    started = true;
  }
  if (started) tokens.push(current);
  return tokens;
}
function tokenizePosixCommandLine(text) {
  const tokens = [];
  let current = "";
  let started = false;
  let quote = "";
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === quote) {
        quote = "";
        continue;
      }
      if (char === "\\" && quote === '"' && (text[index + 1] === '"' || text[index + 1] === "\\")) {
        current += text[index + 1];
        started = true;
        index += 1;
        continue;
      }
      current += char;
      started = true;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
      continue;
    }
    if (char === "\\") {
      if (index + 1 < text.length) {
        current += text[index + 1];
        started = true;
        index += 1;
      }
      continue;
    }
    if (char === " " || char === "	") {
      if (started) {
        tokens.push(current);
        current = "";
        started = false;
      }
      continue;
    }
    current += char;
    started = true;
  }
  if (started) tokens.push(current);
  return tokens;
}
function relaunchArgsFrom(commandLine, exe, platform = "win32") {
  if (typeof commandLine !== "string") return null;
  const text = commandLine.trim();
  if (text === "") return null;
  const args = platform === "darwin" ? argsFromPosixCommandLine(text, exe) : argsFromWindowsCommandLine(text, exe);
  if (args === null) return null;
  for (const arg of args) {
    if (/^--type=/u.test(arg) || arg === "--expose-internals") return null;
  }
  return args;
}
function argsFromWindowsCommandLine(text, exe) {
  if (text.includes('\\"')) return null;
  const tokens = tokenizeCommandLine(text);
  if (tokens.length === 0) return null;
  if (normalizePath(tokens[0], "win32") !== normalizePath(exe, "win32")) return null;
  return tokens.slice(1);
}
function argsFromPosixCommandLine(text, exe) {
  const target = String(exe ?? "").replace(/\/+$/u, "");
  if (target === "") return null;
  if (text === target) return [];
  if (!text.startsWith(target + " ")) return null;
  const rest = text.slice(target.length + 1);
  const tokens = tokenizePosixCommandLine(rest);
  if (tokens.length === 0) return null;
  return tokens;
}
var RESPAWN_ENV_DROP = Object.freeze([
  "ELECTRON_RUN_AS_NODE",
  "DSH_SESSION_ID",
  "DSH_WEB_URL",
  "DSH_SHELL"
]);
function resolveExe(config, execPath, platform = process.platform) {
  const configured = config && typeof config.exePath === "string" ? config.exePath.trim() : "";
  if (configured) return configured;
  const binary = String(execPath ?? "").trim();
  if (binary === "") return "";
  if (platform === "win32") return win32.join(win32.dirname(binary), "DeepSeek Harness.exe");
  return posix.normalize(binary);
}
var MAC_TOOLS = Object.freeze({
  ps: "/bin/ps",
  lsof: "/usr/sbin/lsof",
  osascript: "/usr/bin/osascript"
});
function macPsArgs(pid) {
  return ["-ww", "-p", String(Math.trunc(Number(pid) || 0)), "-o", "command="];
}
function macListenArgs(pids) {
  const args = ["-nP", "-a", "-iTCP", "-sTCP:LISTEN"];
  for (const pid of Array.isArray(pids) ? pids : []) {
    const id = Math.trunc(Number(pid) || 0);
    if (id > 0) args.push("-p", String(id));
  }
  return args;
}
function parseLsofListenPort(output) {
  for (const line of String(output ?? "").split(/\r?\n/u)) {
    const matched = /\)?\s*(?:\*|[^\s:]*):(\d{1,5})\s+\(LISTEN\)/u.exec(line);
    if (!matched) continue;
    const port = Number(matched[1]);
    if (Number.isInteger(port) && port > 0 && port < 65536) return port;
  }
  return 0;
}
function parsePsProcessTable(output) {
  const children = /* @__PURE__ */ new Map();
  for (const line of String(output ?? "").split(/\r?\n/u)) {
    const matched = /^\s*(\d+)\s+(\d+)\s*$/u.exec(line);
    if (!matched) continue;
    const pid = Number(matched[1]);
    const ppid = Number(matched[2]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    if (!children.has(ppid)) children.set(ppid, []);
    children.get(ppid).push(pid);
  }
  return children;
}
function collectDescendants(children, rootPid) {
  const root = Math.trunc(Number(rootPid) || 0);
  if (root <= 0 || !(children instanceof Map)) return [];
  const seen = /* @__PURE__ */ new Set([root]);
  const queue = [root];
  const out = [];
  while (queue.length > 0) {
    const current = queue.shift();
    out.push(current);
    for (const child of children.get(current) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      queue.push(child);
    }
  }
  return out;
}
function appleScriptLiteral(text) {
  return '"' + String(text ?? "").replace(/\\/gu, "\\\\").replace(/"/gu, '\\"').replace(/\r\n|\r|\n/gu, "\\n") + '"';
}
function macAlertScript(message, title = "DeepSeek Harness") {
  return "display alert " + appleScriptLiteral(title) + " message " + appleScriptLiteral(message) + " as critical";
}
function probeHttpServing(port, timeoutMs) {
  return new Promise((resolve) => {
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      resolve(false);
      return;
    }
    let req;
    let settled = false;
    const timer = setTimeout(() => done(false), timeoutMs);
    function done(value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (req) req.destroy();
      } catch (error) {
      }
      resolve(value);
    }
    try {
      req = http.get({ host: "127.0.0.1", port, path: "/", agent: false }, (res) => {
        const code = res.statusCode;
        try {
          res.destroy();
        } catch (error) {
        }
        done(Number.isInteger(code) && code >= 200 && code < 300);
      });
      req.on("error", () => done(false));
    } catch (error) {
      done(false);
    }
  });
}
function artifactPaths(dir, stamp) {
  return {
    helper: join3(dir, `dsh-restart-now-helper-${stamp}.cjs`),
    ack: join3(dir, `dsh-restart-now-helper-${stamp}.ack`),
    errLog: join3(dir, `dsh-restart-now-${stamp}.err.log`)
  };
}
function buildHelperScript(options = {}) {
  const platform = options.platform || "win32";
  if (platform === "win32") return buildWindowsHelperScript(options);
  if (platform === "darwin") return buildMacHelperScript(options);
  throw new TypeError("buildHelperScript: unsupported platform " + JSON.stringify(platform) + " (supported: " + HELPER_PLATFORMS.join(", ") + ")");
}
function buildWindowsHelperScript(options) {
  const {
    exe,
    mainPid,
    hostPid,
    errLog,
    ack,
    receipt = "",
    action = "restart",
    stamp = "",
    hostGraceMs = HOST_GRACE_MS,
    attempts = RESPAWN_ATTEMPTS,
    aliveMs = RESPAWN_ALIVE_MS,
    probeTimeoutMs = LAUNCH_PROBE_TIMEOUT_MS,
    webListenMs = RELISTEN_MS,
    webListenPollMs = RELISTEN_POLL_MS
  } = options;
  const j = (value) => JSON.stringify(value === void 0 ? null : value);
  return `'use strict';
// dsh-restart-now helper (v1.3.1, win32) \u2014\u2014 \u7531\u5BBF\u4E3B\u5728\u505C\u673A\u524D\u5199\u51FA\u5E76 detached \u62C9\u8D77\uFF0C\u72EC\u7ACB\u4E8E\u5E94\u7528\u8FDB\u7A0B\u6811\u3002
// action='close'\uFF08\u4EC5\u5173\u95ED\uFF0Cv1.3.1\uFF09\uFF1A\u505C\u673A\u5373\u6B62\uFF0C\u7EDD\u4E0D spawn exe\uFF1B\u56DE\u6267\u5199 closedAt\u3002
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');

const path = require('node:path');

const EXE = ${j(exe)};
const MAIN = ${j(mainPid)};
const HOST = ${j(hostPid)};
const ERR_LOG = ${j(errLog)};
const ACK = ${j(ack)};
const RECEIPT = ${j(receipt)};
const ACTION = ${j(action === "close" ? "close" : "restart")};
// v1.3.1 \u56DE\u6267\u9632\u6C61\u67D3\uFF1A\u5199\u56DE\u6267\u524D\u5148\u6838\u5BF9\u5F53\u524D\u56DE\u6267\u7684 stamp \u8FD8\u662F\u81EA\u5DF1\u7684\u8FD9\u4E00\u6B21\uFF1B\u65E7\u52A9\u624B\uFF08\u4E0A\u4E00\u6B21\u6D3E\u53D1
// \u6B8B\u7559\u3001\u5C1A\u672A\u9000\u51FA\uFF09stamp \u5BF9\u4E0D\u4E0A\u65F6\u653E\u5F03\u5199\u5165\u2014\u2014\u5426\u5219\u4F1A\u628A\u65B0\u4E00\u6B21\u91CD\u542F\u7684\u56DE\u6267\u6539\u56DE\u65E7\u7ED3\u8BBA\u3002
const STAMP = ${j(stamp)};
const HOST_GRACE_MS = ${j(hostGraceMs)};
const ATTEMPTS = ${j(attempts)};
const ALIVE_MS = ${j(aliveMs)};
const ENV_DROP = ${JSON.stringify([...RESPAWN_ENV_DROP])};
const PROBE_TIMEOUT_MS = ${j(probeTimeoutMs)};
// \u62C9\u8D77\u540E\u89C2\u6D4B\u300C\u65B0\u5B9E\u4F8B\u7684 web \u670D\u52A1\u662F\u5426\u771F\u7684\u5728\u76D1\u542C\u300D\uFF08\u7B2C 6 \u9879\uFF09\u3002\u53EA\u89C2\u6D4B\uFF0C\u4E0D\u5F53\u6210\u529F\u5224\u636E\u3002
const WEB_LISTEN_MS = ${j(webListenMs)};
const WEB_LISTEN_POLL_MS = ${j(webListenPollMs)};

// \u542F\u52A8\u53C2\u6570\u590D\u7528\uFF08v1.2.1\uFF1Bv1.3.0 \u52A0 POSIX \u5206\u652F\uFF09\uFF1A\u4E0B\u9762\u8FD9\u4E9B\u51FD\u6570\u662F\u6A21\u5757\u91CC\u540C\u540D\u51FD\u6570\u7684**\u540C\u4E00\u4EFD\u6E90\u7801**
// \uFF08toString \u6CE8\u5165\uFF09\uFF0C\u907F\u514D\u52A9\u624B\u811A\u672C\u518D\u6284\u4E00\u904D\u89E3\u6790\u89C4\u5219\uFF1B\u6539\u903B\u8F91\u53EA\u6539\u4E00\u5904\u3002
${normalizePath.toString()}
${tokenizeCommandLine.toString()}
${tokenizePosixCommandLine.toString()}
${relaunchArgsFrom.toString()}
${argsFromWindowsCommandLine.toString()}
${argsFromPosixCommandLine.toString()}
// web \u670D\u52A1\u76D1\u542C\u63A2\u6D4B\uFF08v1.2.1 \u7B2C 6 \u9879\uFF09\u540C\u6837\u662F\u540C\u4E00\u4EFD\u6E90\u7801\u3002
${webListenScript.toString()}

// \u7528\u52A9\u624B\u7684\u5B9E\u9645\u53EF\u6267\u884C\u8DEF\u5F84\uFF08\u4E0E\u5BBF\u4E3B\u76F8\u540C\uFF09\uFF0C\u7EDD\u4E0D\u7528\u53EF\u914D\u7F6E\u7684 EXE \u9A8C\u8BC1\u88AB\u505C\u8FDB\u7A0B\u3002
// \u521B\u5EFA\u65F6\u95F4\u53CA\u7236\u5B50\u5173\u7CFB\u964D\u4F4E PID \u590D\u7528\u98CE\u9669\uFF1B\u67E5\u8BE2\u4E0E taskkill \u4E0D\u5177\u539F\u5B50\u6027\u3002
// v1.3.1 \u5408\u5E76\u63A2\u6D4B\uFF1A\u8EAB\u4EFD\uFF08main/host \u8DEF\u5F84+\u521B\u5EFA\u65F6\u95F4+\u7236\u5B50\uFF09\u4E0E\u542F\u52A8\u53C2\u6570\uFF08main \u547D\u4EE4\u884C\uFF09\u4E00\u6B21\u95EE\u5B8C\uFF0C
// \u7701\u4E00\u6B21 powershell \u51B7\u542F\u52A8\uFF08\u5B9E\u6D4B ~0.35s\uFF09\u3002CommandLine \u62FF\u4E0D\u5230\u4E0D\u7B97\u5931\u8D25\u2014\u2014\u53EA\u5F71\u54CD\u53C2\u6570\u590D\u7528\u3002
function identitySnapshot() {
  const probe = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; "
    + "$m = Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId=" + MAIN + "'; "
    + "$h = Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId=" + HOST + "'; "
    + "if (!$m -or !$h) { throw 'process missing' }; "
    + "@{mainPath=$m.ExecutablePath; mainStart=$m.CreationDate; hostPath=$h.ExecutablePath; hostStart=$h.CreationDate; hostParent=$h.ParentProcessId; mainCmd=$m.CommandLine} | ConvertTo-Json -Compress";
  try {
    const s = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probe], {
      encoding: 'utf8', windowsHide: true, timeout: PROBE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'],
    }));
    if (!s || typeof s.mainPath !== 'string' || typeof s.hostPath !== 'string'
      || !s.mainStart || !s.hostStart || Number(s.hostParent) !== MAIN
      || normalizePath(s.mainPath) !== normalizePath(process.execPath)
      || normalizePath(s.hostPath) !== normalizePath(process.execPath)) throw new Error('identity mismatch or missing fields');
    return s;
  } catch (error) { fail('identity probe failed: ' + ((error && error.message) || String(error))); return null; }
}
function sameIdentity(a, b) {
  return !!a && !!b && a.mainStart === b.mainStart && a.hostStart === b.hostStart
    && normalizePath(a.mainPath) === normalizePath(b.mainPath)
    && normalizePath(a.hostPath) === normalizePath(b.hostPath) && a.hostParent === b.hostParent;
}
function hostMatches(snapshot) {
  const probe = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; "
    + "$h = Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId=" + HOST + "'; "
    + "if (!$h) { throw 'host missing' }; @{path=$h.ExecutablePath; start=$h.CreationDate} | ConvertTo-Json -Compress";
  try {
    const h = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probe], {
      encoding: 'utf8', windowsHide: true, timeout: PROBE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'],
    }));
    return !!h && !!h.path && !!h.start && h.start === snapshot.hostStart
      && normalizePath(h.path) === normalizePath(snapshot.hostPath);
  } catch (error) { fail('host identity probe failed: ' + ((error && error.message) || String(error))); return false; }
}
function identityFailure(detail) {
  fail('identity verification failed: ' + detail);
  writeReceipt({ failed: { at: new Date().toISOString(), reason: 'identity-verification-failed', detail: detail } });
}

// \u95EE\u7CFB\u7EDF\u300C\u4E3B\u8FDB\u7A0B\u5F53\u521D\u662F\u600E\u4E48\u88AB\u542F\u52A8\u7684\u300D\u2014\u2014v1.3.1 \u8D77\u5E76\u5165 identitySnapshot\uFF08mainCmd \u5B57\u6BB5\uFF09\uFF0C
// \u4E0D\u518D\u5355\u72EC\u8D77\u4E00\u6B21 powershell\uFF08\u5B9E\u6D4B\u7701 ~0.35s\uFF09\u3002\u4E0B\u65B9 readLaunchArgs \u5DF2\u968F\u4E4B\u79FB\u9664\u3002

// \u62C9\u8D77\u5168\u5931\u8D25\u65F6\u628A\u8BDD\u8BF4\u5230\u7528\u6237\u8138\u524D\uFF08v1.2.1\uFF09\u3002\u7A97\u53E3\u518D\u4E5F\u4E0D\u4F1A\u56DE\u6765\u3001\u65E5\u5FD7\u6CA1\u4EBA\u4F1A\u770B\uFF0C
// \u5F39\u7A97\u662F\u552F\u4E00\u80FD\u628A\u300C\u8BF7\u624B\u52A8\u6253\u5F00\u300D\u4F20\u5230\u773C\u524D\u7684\u901A\u9053\u3002\u5C3D\u529B\u800C\u4E3A\uFF1A\u5F39\u4E0D\u51FA\u6765\u5C31\u8BB0\u4E00\u7B14\uFF0C\u7EDD\u4E0D\u5F71\u54CD\u6536\u5C3E\u3002
async function alertUser(message) {
  // \u6CE8\u610F\uFF1APowerShell \u91CC\u53CD\u659C\u6760**\u4E0D\u662F**\u8F6C\u4E49\u7B26\uFF0C\u6240\u4EE5\u4E0D\u80FD\u7528 JSON.stringify \u62FC\u5B57\u9762\u91CF
  // \uFF08\u90A3\u6837 C:\\Temp \u4F1A\u539F\u6837\u663E\u793A\u6210\u4E24\u4E2A\u53CD\u659C\u6760\uFF09\u3002\u5355\u5F15\u53F7\u5B57\u9762\u91CF\u91CC\u53EA\u9700\u628A ' \u5199\u6210 ''\u3002
  const quoted = "'" + String(message).replace(/'/g, "''") + "'";
  const shellScript = 'Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('
    + quoted + ", 'DeepSeek Harness') | Out-Null";
  const encoded = Buffer.from(shellScript, 'utf16le').toString('base64');
  const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded];
  for (const shell of ['powershell.exe', 'pwsh.exe']) {
    const started = await new Promise((resolve) => {
      let settled = false;
      const done = (value) => { if (!settled) { settled = true; resolve(value); } };
      try {
        const child = spawn(shell, args, { detached: true, stdio: 'ignore', windowsHide: true });
        child.once('error', () => done(false));
        child.unref();
      } catch (error) {
        done(false);
        return;
      }
      // ENOENT \u662F\u5F02\u6B65\u4E8B\u4EF6\uFF1A\u7ED9\u5B83\u4E00\u70B9\u65F6\u95F4\u5192\u51FA\u6765\uFF0C\u624D\u8F6E\u5F97\u5230\u4E0B\u4E00\u4E2A shell
      setTimeout(() => done(true), 600);
    });
    if (started) return true;
  }
  return false;
}

// \u95EE\u7CFB\u7EDF\u8981\u4E00\u6B21\u300C\u65B0\u5B9E\u4F8B\u7684\u8FDB\u7A0B\u6811\u91CC\u6709\u6CA1\u6709\u4EBA\u5728 LISTEN\u300D\uFF0C\u811A\u672C\u81EA\u5DF1\u8F6E\u8BE2\u5230\u8D85\u65F6\u3002
// \u62FF\u4E0D\u5230 PowerShell / \u547D\u4EE4\u62A5\u9519\u90FD\u53EA\u56DE unsupported\uFF0C\u7EDD\u4E0D\u56E0\u6B64\u5224\u91CD\u542F\u5931\u8D25\u3002
// \u4EC5\u89C2\u5BDF loopback \u7684 HTTP 2xx \u54CD\u5E94\u5934\uFF1B\u4E0D\u8BC1\u660E\u670D\u52A1\u8EAB\u4EFD\u6216\u5E94\u7528\u5C31\u7EEA\u3002
const http = require('node:http');
${probeHttpServing.toString()}
async function waitWebListen(mainPid, timeoutMs) {
  const started = Date.now();
  const settle = (verdict, port, error) => ({ verdict: verdict, port: port || 0, wait: Date.now() - started, error: error || '' });
  try {
    const output = execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command', webListenScript(mainPid, timeoutMs, WEB_LISTEN_POLL_MS),
    ], { encoding: 'utf8', windowsHide: true, timeout: timeoutMs + 20000, stdio: ['ignore', 'pipe', 'ignore'] });
    const text = String(output || '').trim();
    if (text.indexOf('ok ') === 0) {
      const rawPort = text.slice(3).trim();
      const port = /^\\d+$/.test(rawPort) ? Number(rawPort) : 0;
      const good = Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 0;
      if (good > 0 && await probeHttpServing(good, 3000)) return settle('serving', good, '');
      return settle('ok', good, '');
    }
    return settle('timeout', 0, '');
  } catch (error) {
    return settle('unsupported', 0, String((error && error.message) || error));
  }
}

const T0 = Date.now();
function fail(message) {
  try { fs.appendFileSync(ERR_LOG, new Date().toISOString() + ' ' + message + '\\n'); } catch (error) { /* \u65E5\u5FD7\u5931\u8D25\u4E0D\u5F71\u54CD\u4E3B\u6D41\u7A0B */ }
}
function perf(message) {
  try { fs.appendFileSync(ERR_LOG, new Date().toISOString() + ' perf: ' + message + '\\n'); } catch (error) {}
}
function alive(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return Boolean(error && error.code === 'EPERM'); }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function kill(pid, label) {
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch (error) {
    fail('taskkill ' + label + ' failed: ' + (error && error.message));
    return false;
  }
}

function writeReceipt(patch) {
  if (!RECEIPT) return;
  try {
    let current = {};
    try { current = JSON.parse(fs.readFileSync(RECEIPT, 'utf8')); } catch (error) { current = {}; }
    // v1.3.1\uFF1A\u56DE\u6267\u5DF2\u88AB\u66F4\u65B0\u4E00\u6B21\uFF08stamp \u53D8\u4E86\uFF09= \u6709\u66F4\u65B0\u7684\u6D3E\u53D1\u63A5\u7BA1\u4E86\u8FD9\u6B21\u505C\u673A\uFF0C\u653E\u5F03\u5199\u5165\u3002
    if (STAMP && current.stamp !== undefined && current.stamp !== STAMP) {
      fail('receipt stamp mismatch: mine=' + STAMP + ' current=' + current.stamp + ' (skipping write)');
      return;
    }
    fs.writeFileSync(RECEIPT, JSON.stringify(Object.assign({}, current, patch), null, 2));
  } catch (error) { fail('receipt write failed: ' + (error && error.message)); }
}

(async () => {
  if (!Number.isInteger(MAIN) || MAIN <= 1) { fail('invalid main pid: ' + MAIN); return; }
  try { fs.writeFileSync(ACK, JSON.stringify({ at: new Date().toISOString(), helperPid: process.pid })); }
  catch (error) { fail('ack write failed: ' + (error && error.message)); return; }
  const identity = identitySnapshot();
  if (!identity) { identityFailure('initial process identity unavailable or mismatched'); return; }

  // \u2460b \u542F\u52A8\u53C2\u6570\u590D\u7528\uFF1A\u76F4\u63A5\u53D6\u81EA\u5408\u5E76\u63A2\u6D4B\u5E26\u56DE\u7684\u4E3B\u8FDB\u7A0B\u547D\u4EE4\u884C\uFF08v1.3.1\uFF0C\u89C1 identitySnapshot \u6CE8\u91CA\uFF09\u3002
  // \u95EE\u4E0D\u5230/\u4E0D\u6562\u7528\u5C31\u5E26\u7A7A\u53C2\u6570\u2014\u2014\u4E09\u91CD\u6821\u9A8C\u89C1 relaunchArgsFrom\uFF0C\u7EDD\u4E0D\u62FF\u81EA\u5DF1\u7684 argv \u53BB\u731C\u3002
  const rawCommandLine = typeof identity.mainCmd === 'string' && identity.mainCmd.trim() !== ''
    ? identity.mainCmd : null;
  const launchArgs = relaunchArgsFrom(rawCommandLine, EXE);
  perf(launchArgs === null
    ? 'launch_args=unavailable'
    : 'launch_args=' + JSON.stringify(launchArgs));
  const args = launchArgs === null ? [] : launchArgs;

  await sleep(500);

  // \u2461 \u53EA\u7ED3\u675F Electron \u4E3B\u8FDB\u7A0B\uFF08\u4E0D\u5E26 /T\uFF09\uFF1A\u5BBF\u4E3B\u968F\u4E4B\u5931\u53BB IPC\uFF0C\u8D70\u5B98\u65B9\u4F18\u96C5\u5173\u95ED
  const T1 = Date.now();
  if (!sameIdentity(identity, identitySnapshot())) { identityFailure('main or host changed before stop'); return; }
  kill(MAIN, 'main');
  let deadline = Date.now() + 30000;
  while (alive(MAIN) && Date.now() < deadline) await sleep(200);
  if (alive(MAIN)) { fail('wait main timeout: ' + MAIN); writeReceipt({ failed: { at: new Date().toISOString(), reason: 'main-not-stopped' } }); return; }
  const T2 = Date.now();

  // \u2462 \u7B49\u5BBF\u4E3B\u81EA\u5DF1\u9000\uFF08\u7ED9\u4F1A\u8BDD\u843D\u76D8\u7559\u51FA\u65F6\u95F4\uFF09\uFF0C\u8D85\u65F6\u624D\u5B9A\u70B9\u8865\u5200
  let hostDown = false;
  deadline = Date.now() + HOST_GRACE_MS;
  while (Date.now() < deadline) {
    if (!alive(HOST)) { hostDown = true; break; }
    await sleep(200);
  }
  if (!hostDown) {
    if (!hostMatches(identity)) { identityFailure('host changed or unavailable before stop'); return; }
    fail('host alive after ' + HOST_GRACE_MS + 'ms, killing ' + HOST);
    kill(HOST, 'host');
    deadline = Date.now() + 10000;
    while (alive(HOST) && Date.now() < deadline) await sleep(200);
  }
  const T3 = Date.now();
  if (ACTION === 'close') {
    if (alive(HOST)) { writeReceipt({ failed: { at: new Date().toISOString(), reason: 'host-not-stopped' } }); return; }
    writeReceipt({ closedAt: new Date().toISOString(), stages: { prepMs: T1 - T0, stopMainMs: T2 - T1, hostExitMs: T3 - T2, totalMs: T3 - T0 } });
    return;
  }

  // \u2463 \u62C9\u8D77\u65B0\u5B9E\u4F8B\uFF1A\u5E72\u51C0\u73AF\u5883\uFF08\u89C1 ENV_DROP\uFF1A\u53BB\u6389 ELECTRON_RUN_AS_NODE \u5426\u5219\u6CA1\u6709\u7A97\u53E3\uFF0C
  //    \u5E76\u6E05\u6389\u4E0A\u4E00\u6B21\u8FD0\u884C/\u4F1A\u8BDD\u7684 DSH_* \u4E8B\u5B9E\uFF09+ \u5B58\u6D3B\u9A8C\u8BC1 + \u91CD\u8BD5
  const env = Object.assign({}, process.env);
  const dropped = [];
  for (const key of ENV_DROP) {
    if (key in env) dropped.push(key);
    delete env[key];
  }
  // v1.3.1 TEMP/TMP \u515C\u5E95\uFF08\u501F\u9274 dsh-restart-app \u7684\u771F\u673A\u4E8B\u6545\u8BB0\u5F55\uFF09\uFF1A\u73AF\u5883\u7F3A TEMP \u65F6
  // Electron \u539F\u751F\u63D2\u4EF6\u7F13\u5B58\u4F1A\u89E3\u6790\u6210\u5B57\u9762\u91CF 'undefined\\temp'\uFF0C\u65B0\u5B9E\u4F8B\u5728\u5BBF\u4E3B\u5C31\u7EEA\u524D\u76F4\u63A5\u5D29\u6B7B\uFF0C
  // \u4E14\u73B0\u8C61\u53EA\u662F\u300Cexited within 2500ms\u300D\u2014\u2014\u6781\u96BE\u6392\u67E5\u3002\u7EE7\u627F\u94FE\u7406\u8BBA\u4E0A\u6709 TEMP\uFF0C\u4F46\u515C\u5E95\u53EA\u8981\u51E0\u884C\u3002
  if (!env.TEMP || !env.TMP) {
    const fallback = env.LOCALAPPDATA ? (env.LOCALAPPDATA + '\\Temp')
      : (env.USERPROFILE ? (env.USERPROFILE + '\\AppData\\Local\\Temp') : '');
    if (fallback) {
      if (!env.TEMP) env.TEMP = fallback;
      if (!env.TMP) env.TMP = fallback;
      perf('temp_fallback=' + fallback);
    } else {
      fail('TEMP missing and no fallback available (LOCALAPPDATA/USERPROFILE both absent)');
    }
  }
  perf('env_dropped=' + (dropped.join(',') || 'none'));
  let newPid = 0;
  let lastError = '';
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    await sleep(attempt === 1 ? 800 : 1000);
    let child;
    try {
      child = spawn(EXE, args, { detached: true, stdio: 'ignore', cwd: path.dirname(EXE), env });
    } catch (error) {
      lastError = (error && error.message) || String(error);
      fail('respawn spawn failed (attempt ' + attempt + '): ' + lastError);
      continue;
    }
    child.on('error', (error) => fail('respawn error: ' + ((error && error.message) || String(error))));
    try { child.unref(); } catch (error) {}
    const pid = child.pid;
    await sleep(ALIVE_MS);
    if (pid && alive(pid)) { newPid = pid; break; }
    lastError = 'exited within ' + ALIVE_MS + 'ms';
    fail('respawn attempt ' + attempt + ' ' + lastError);
  }

  const T4 = Date.now();
  perf('main_stop=' + (T2 - T1) + 'ms host_grace=' + (T3 - T2) + 'ms respawn=' + (T4 - T3) + 'ms total=' + (T4 - T0) + 'ms');

  if (!newPid) {
    fail('respawn failed after ' + ATTEMPTS + ' attempts');
    writeReceipt({ failed: { at: new Date().toISOString(), reason: 'respawn-failed', detail: lastError } });
    // v1.3.1\uFF1A\u65B0\u5B9E\u4F8B\u79D2\u6B7B\u591A\u89C1\u4E8E\u81EA\u8EAB\u5D29\u6E83\u2014\u2014\u76F4\u63A5\u628A\u5D29\u6E83\u62A5\u544A\u7684\u4F4D\u7F6E\u6307\u7ED9\u7528\u6237\uFF08\u501F\u9274 dsh-restart-app\uFF09\u3002
    // \u5F39\u7A97\u4E0E\u65E5\u5FD7\u540C\u6B65\u63D0\u53CA %LOCALAPPDATA%\uFF08Electron crashpad \u9ED8\u8BA4\u843D\u70B9\uFF09\u3002
    const crashHint = '\u82E5\u624B\u52A8\u6253\u5F00\u4E5F\u7ACB\u523B\u9000\u51FA\uFF1A\u5D29\u6E83\u62A5\u544A\u5728 %LOCALAPPDATA%\\DeepSeek Harness\\Crashpad\uFF08\u6216 %APPDATA%\\@deepseek-ai \u5185\uFF09\u3002';
    const shown = await alertUser('\u91CD\u542F\u5931\u8D25\uFF1A\u65B0\u5B9E\u4F8B\u6CA1\u80FD\u542F\u52A8\u3002' + String.fromCharCode(10, 10)
      + '\u539F\u56E0\uFF1A' + (lastError || 'unknown') + String.fromCharCode(10, 10)
      + crashHint + String.fromCharCode(10, 10)
      + '\u8BF7\u624B\u52A8\u6253\u5F00 DeepSeek Harness\u3002\u65E5\u5FD7\uFF1A' + ERR_LOG);
    fail('respawn diag: ' + crashHint);
    perf('alert_shown=' + shown);
    return;
  }
  writeReceipt({ respawnedAt: new Date().toISOString(), newPid: newPid, downtimeMs: T4 - (Number(readStart()) || T0), stages: { prepMs: T1 - T0, stopMainMs: T2 - T1, hostExitMs: T3 - T2, relaunchMs: T4 - T3, totalMs: T4 - T0 } });

  // \u2464 \u89C2\u6D4B\u300C\u65B0\u5B9E\u4F8B\u7684 web \u670D\u52A1\u771F\u7684\u5F00\u59CB\u76D1\u542C\u4E86\u5417\u300D\uFF08v1.2.1 \u7B2C 6 \u9879\uFF09\u3002
  //    \u8FDB\u7A0B\u6D3B\u7740 \u2260 \u670D\u52A1\u8D77\u6765\u4E86\uFF1B\u8FD9\u91CC\u67E5\u65B0\u5B9E\u4F8B\u7684**\u8FDB\u7A0B\u6811**\u91CC\u6709\u6CA1\u6709\u4EBA\u5728 LISTEN\uFF08\u7AEF\u53E3\u6BCF\u6B21\u542F\u52A8\u90FD\u53D8\uFF0C
  //    \u6240\u4EE5\u4E0D\u6BD4\u7AEF\u53E3\u53F7\uFF0C\u53EA\u770B\u6709\u6CA1\u6709\u4EBA\u542C\uFF09\u3002**\u53EA\u89C2\u6D4B\u3001\u4E0D\u5224\u5931\u8D25**\uFF1A\u7ED3\u8BBA\u53EA\u8FDB\u65E5\u5FD7\uFF0C\u4E0D\u5F71\u54CD\u91CD\u542F\u7ED3\u8BBA\u3002
  const listen = await waitWebListen(newPid, WEB_LISTEN_MS);
  writeReceipt({ webListen: { verdict: listen.verdict }, stages: { prepMs: T1 - T0, stopMainMs: T2 - T1, hostExitMs: T3 - T2, relaunchMs: T4 - T3, totalMs: T4 - T0, webListenMs: listen.wait } });
  perf('web_listen=' + listen.verdict + ' wait=' + listen.wait + 'ms'
    + (listen.port ? ' port=' + listen.port : '')
    + (listen.error ? ' error=' + listen.error : ''));
  process.exit(0);

  function readStart() {
    try { return JSON.parse(fs.readFileSync(RECEIPT, 'utf8')).atMs; } catch (error) { return 0; }
  }
})();
`;
}
function buildMacHelperScript(options) {
  const {
    exe,
    mainPid,
    hostPid,
    errLog,
    ack,
    receipt = "",
    action = "restart",
    stamp = "",
    hostGraceMs = HOST_GRACE_MS,
    stopGraceMs = MAIN_STOP_GRACE_MS,
    attempts = RESPAWN_ATTEMPTS,
    aliveMs = RESPAWN_ALIVE_MS,
    probeTimeoutMs = LAUNCH_PROBE_TIMEOUT_MS,
    webListenMs = RELISTEN_MS,
    webListenPollMs = RELISTEN_POLL_MS
  } = options;
  const j = (value) => JSON.stringify(value === void 0 ? null : value);
  return `'use strict';
// dsh-restart-now helper (v1.3.0, darwin) \u2014\u2014 \u7531\u5BBF\u4E3B\u5728\u91CD\u542F\u524D\u5199\u51FA\u5E76 detached \u62C9\u8D77\uFF0C\u72EC\u7ACB\u4E8E\u5E94\u7528\u8FDB\u7A0B\u6811\u3002
// \u4E0E Windows \u7248\u540C\u4E00\u5951\u7EA6\uFF1A\u53EA\u505C Electron \u4E3B\u8FDB\u7A0B \u2192 \u5BBF\u4E3B\u56E0 IPC \u65AD\u5F00\u4F18\u96C5\u9000\u51FA\uFF08\u4F1A\u8BDD\u843D\u76D8\uFF09\u2192 \u518D\u62C9\u8D77\u5E94\u7528\u3002
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const EXE = ${j(exe)};
const MAIN = ${j(mainPid)};
const HOST = ${j(hostPid)};
const ERR_LOG = ${j(errLog)};
const ACK = ${j(ack)};
const RECEIPT = ${j(receipt)};
const ACTION = ${j(action === "close" ? "close" : "restart")};
const STAMP = ${j(stamp)};
const HOST_GRACE_MS = ${j(hostGraceMs)};
const STOP_GRACE_MS = ${j(stopGraceMs)};
const ATTEMPTS = ${j(attempts)};
const ALIVE_MS = ${j(aliveMs)};
const ENV_DROP = ${JSON.stringify([...RESPAWN_ENV_DROP])};
const PROBE_TIMEOUT_MS = ${j(probeTimeoutMs)};
// \u62C9\u8D77\u540E\u89C2\u6D4B\u300C\u65B0\u5B9E\u4F8B\u7684 web \u670D\u52A1\u662F\u5426\u771F\u7684\u5728\u76D1\u542C\u300D\uFF08\u7B2C 6 \u9879\uFF09\u3002\u53EA\u89C2\u6D4B\uFF0C\u4E0D\u5F53\u6210\u529F\u5224\u636E\u3002
const WEB_LISTEN_MS = ${j(webListenMs)};
const WEB_LISTEN_POLL_MS = ${j(webListenPollMs)};
const PS = ${j(MAC_TOOLS.ps)};
const LSOF = ${j(MAC_TOOLS.lsof)};
const OSASCRIPT = ${j(MAC_TOOLS.osascript)};

// \u4E0E\u6A21\u5757\u540C\u4E00\u4EFD\u6E90\u7801\uFF08toString \u6CE8\u5165\uFF09\uFF1A\u5BBF\u4E3B\u4E0E\u52A9\u624B\u7684\u89E3\u6790/\u5224\u5B9A\u89C4\u5219\u6C38\u4E0D\u5206\u53C9\u3002
${normalizePath.toString()}
${tokenizeCommandLine.toString()}
${tokenizePosixCommandLine.toString()}
${relaunchArgsFrom.toString()}
${argsFromWindowsCommandLine.toString()}
${argsFromPosixCommandLine.toString()}
${parsePsProcessTable.toString()}
${collectDescendants.toString()}
${macPsArgs.toString()}
${macListenArgs.toString()}
${parseLsofListenPort.toString()}
${appleScriptLiteral.toString()}
${macAlertScript.toString()}

// ps command \u662F\u53EF\u53D8\u4E14\u53EF\u80FD\u622A\u65AD\u7684 argv\uFF0C\u4E0D\u80FD\u8BC1\u660E\u6620\u50CF\u8DEF\u5F84\u3002lsof \u7684\u9996\u4E2A txt \u6620\u5C04\u987B
// \u7CBE\u786E\u7B49\u4E8E\u52A9\u624B\u81EA\u8EAB\u4E8C\u8FDB\u5236\uFF0C\u65E0\u6CD5\u8BFB\u53D6/\u683C\u5F0F\u4E0D\u7B26\u5373\u62D2\u7EDD\u3002lstart \u53EA\u6709\u79D2\u7EA7\uFF0C\u4E0D\u662F\u552F\u4E00\u6807\u8BC6\uFF1B
// \u8FD9\u4E9B\u662F\u5C3D\u529B\u964D\u4F4E PID \u590D\u7528\u98CE\u9669\uFF0C\u4E0D\u6D88\u9664\u6838\u9A8C\u4E0E\u4FE1\u53F7\u4E4B\u95F4\u7684\u7ADE\u6001\u3002
function processIdentity(pid) {
  try {
    const fields = String(execFileSync(PS, ['-p', String(pid), '-o', 'ppid=', '-o', 'lstart='], {
      encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'],
    })).trim().match(/^(\\d+)\\s+(.+)$/);
    if (!fields || !fields[2] || /[\\r\\n]/.test(fields[2])) throw new Error('invalid ps identity');
    const lines = String(execFileSync(LSOF, ['-nP', '-a', '-p', String(pid), '-d', 'txt', '-F', 'pfn'], {
      encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'],
    })).trim().split(/\\r?\\n/);
    if (lines[0] !== 'p' + pid || lines[1] !== 'ftxt' || !lines[2] || lines[2][0] !== 'n')
      throw new Error('invalid lsof executable mapping');
    const executable = lines[2].slice(1);
    if (!executable || executable !== process.execPath) throw new Error('executable mismatch');
    return { parent: Number(fields[1]), start: fields[2], executable };
  } catch (error) { fail('identity probe pid=' + pid + ' failed: ' + ((error && error.message) || String(error))); return null; }
}
function identitySnapshot() {
  const main = processIdentity(MAIN);
  const host = processIdentity(HOST);
  return main && host && host.parent === MAIN ? { main, host } : null;
}
function sameProcess(a, b) {
  return !!a && !!b && a.start === b.start && a.executable === b.executable;
}
function sameIdentity(a, b) {
  return !!a && !!b && sameProcess(a.main, b.main) && sameProcess(a.host, b.host)
    && a.host.parent === b.host.parent;
}
function hostMatches(snapshot) { return sameProcess(snapshot.host, processIdentity(HOST)); }
function identityFailure(detail) {
  fail('identity verification failed: ' + detail);
  writeReceipt({ failed: { at: new Date().toISOString(), reason: 'identity-verification-failed', detail: detail } });
}

const T0 = Date.now();
function fail(message) {
  try { fs.appendFileSync(ERR_LOG, new Date().toISOString() + ' ' + message + '\\n'); } catch (error) { /* \u65E5\u5FD7\u5931\u8D25\u4E0D\u5F71\u54CD\u4E3B\u6D41\u7A0B */ }
}
function perf(message) {
  try { fs.appendFileSync(ERR_LOG, new Date().toISOString() + ' perf: ' + message + '\\n'); } catch (error) {}
}
function alive(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return Boolean(error && error.code === 'EPERM'); }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// \u53D1\u4FE1\u53F7\u505C\u673A\u3002ESRCH = \u8FDB\u7A0B\u5DF2\u7ECF\u4E0D\u5728\u4E86\uFF0C\u5BF9\u8C03\u7528\u65B9\u7B49\u4EF7\u4E8E\u6210\u529F\uFF08\u5E42\u7B49\uFF09\uFF0C\u7EDD\u4E0D\u8BB0\u6210\u5931\u8D25\u3002
function signal(pid, sig, label) {
  try { process.kill(pid, sig); return true; } catch (error) {
    if (error && error.code === 'ESRCH') return true;
    fail('kill ' + label + ' with ' + sig + ' failed: ' + ((error && error.message) || String(error)));
    return false;
  }
}
async function waitGone(pid, timeoutMs) {
  const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
  while (Date.now() < deadline) {
    if (!alive(pid)) return true;
    await sleep(200);
  }
  return !alive(pid);
}

// \u95EE\u7CFB\u7EDF\u300C\u4E3B\u8FDB\u7A0B\u5F53\u521D\u662F\u600E\u4E48\u88AB\u542F\u52A8\u7684\u300D\u3002\u95EE\u4E0D\u5230\u5C31\u8FD4\u56DE null \u2014\u2014 \u90A3\u4E0D\u7B49\u4E8E\u300C\u6CA1\u6709\u53C2\u6570\u300D\uFF0C
// \u4F46\u4E24\u8005\u5BF9\u8C03\u7528\u65B9\u7684\u7ED3\u8BBA\u4E00\u6837\uFF1A\u4E0D\u5E26\u53C2\u6570\u542F\u52A8\uFF08\u7EDD\u4E0D\u62FF\u81EA\u5DF1\u7684 argv \u53BB\u731C\uFF09\u3002
function readLaunchArgs() {
  if (!Number.isInteger(MAIN) || MAIN <= 1) return null;
  let text = '';
  try {
    text = execFileSync(PS, macPsArgs(MAIN), {
      encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (error) {
    fail('launch-args probe failed: ' + ((error && error.message) || String(error)));
    return null;
  }
  const trimmed = String(text || '').trim();
  return trimmed === '' ? null : trimmed;
}

// \u62C9\u8D77\u5168\u5931\u8D25\u65F6\u628A\u8BDD\u8BF4\u5230\u7528\u6237\u8138\u524D\uFF08v1.2.1 \u540C\u6B3E\u8BED\u4E49\uFF09\uFF1A\u5E94\u7528\u5DF2\u7ECF\u6CA1\u4E86\uFF0C\u5F39\u7A97\u662F\u552F\u4E00\u901A\u9053\u3002
// osascript \u72EC\u7ACB detached \u62C9\u8D77\uFF0C\u4E0D\u963B\u585E\u52A9\u624B\u6536\u5C3E\uFF1B600ms \u5185\u6CA1\u5192 ENOENT \u5C31\u8BA4\u4E3A\u5F39\u7A97\u8FDB\u7A0B\u5DF2\u8D77\u3002
async function alertUser(message) {
  let started = true;
  let child;
  try {
    child = spawn(OSASCRIPT, ['-e', macAlertScript(message)], { detached: true, stdio: 'ignore' });
  } catch (error) {
    return false;
  }
  child.once('error', () => { started = false; });
  try { child.unref(); } catch (error) { /* \u8001 Node \u65E0 unref */ }
  await sleep(600);
  return started;
}

// \u95EE\u7CFB\u7EDF\u8981\u4E00\u6B21\u300C\u65B0\u5B9E\u4F8B\u7684\u8FDB\u7A0B\u6811\u91CC\u6709\u6CA1\u6709\u4EBA\u5728 LISTEN\u300D\uFF1B\u81EA\u5DF1\u505A\u8F6E\u8BE2\u5230\u8D85\u65F6\u3002
// \u62FF\u4E0D\u5230 lsof / \u547D\u4EE4\u62A5\u9519\u90FD\u53EA\u56DE unsupported\uFF0C\u7EDD\u4E0D\u56E0\u6B64\u5224\u91CD\u542F\u5931\u8D25\uFF08\u65B0\u5B9E\u4F8B\u53EF\u80FD\u5408\u6CD5\u6362\u7AEF\u53E3\uFF09\u3002
// \u4EC5\u89C2\u5BDF loopback \u7684 HTTP 2xx \u54CD\u5E94\u5934\uFF1B\u4E0D\u8BC1\u660E\u670D\u52A1\u8EAB\u4EFD\u6216\u5E94\u7528\u5C31\u7EEA\u3002
const http = require('node:http');
${probeHttpServing.toString()}
async function waitWebListen(mainPid, timeoutMs) {
  const started = Date.now();
  const settle = (verdict, port, error) => ({ verdict: verdict, port: port || 0, wait: Date.now() - started, error: error || '' });
  while (Date.now() - started <= timeoutMs) {
    let table;
    try {
      table = execFileSync(PS, ['-axo', 'pid=,ppid='], {
        encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch (error) {
      return settle('unsupported', 0, String((error && error.message) || error));
    }
    const pids = collectDescendants(parsePsProcessTable(table), mainPid);
    try {
      const output = execFileSync(LSOF, macListenArgs(pids), {
        encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'],
      });
      const port = parseLsofListenPort(output);
      if (port > 0) {
        if (await probeHttpServing(port, 3000)) return settle('serving', port, '');
        return settle('ok', port, '');
      }
    } catch (error) {
      // lsof \u9000\u51FA\u7801 1 = \u8FD9\u4E9B pid \u6CA1\u6709\u5339\u914D\u7684\u76D1\u542C\uFF08\u6B63\u5E38\u72B6\u6001\uFF09\uFF0C\u7EE7\u7EED\u8F6E\u8BE2\u3002
      if (!(error && (error.status === 1 || error.code === 'EPIPE'))) {
        return settle('unsupported', 0, String((error && error.message) || error));
      }
    }
    await sleep(WEB_LISTEN_POLL_MS);
  }
  return settle('timeout', 0, '');
}

function writeReceipt(patch) {
  if (!RECEIPT) return;
  try {
    let current = {};
    try { current = JSON.parse(fs.readFileSync(RECEIPT, 'utf8')); } catch (error) { current = {}; }
    if (STAMP && current.stamp !== STAMP) { fail('receipt stamp mismatch, skipping write'); return; }
    fs.writeFileSync(RECEIPT, JSON.stringify(Object.assign({}, current, patch), null, 2));
  } catch (error) { fail('receipt write failed: ' + (error && error.message)); }
}

(async () => {
  // \u24EA pid \u5065\u5168\u6027\uFF08v1.3.0\uFF09\uFF1A\u5BBF\u4E3B\u662F Electron \u4E3B\u8FDB\u7A0B\u7684\u5B50\u8FDB\u7A0B\uFF0C\u4F46\u4E3B\u8FDB\u7A0B\u53EF\u80FD\u5DF2\u7ECF\u5148\u6CA1\u4E86
  //    \uFF08\u6B64\u65F6 ppid \u53D8\u6210 0/1\uFF09\u3002\u62FF 0/1 \u53BB kill \u7B49\u4E8E\u653B\u51FB init \u6216\u7A7A\u76EE\u6807\uFF0C\u5FC5\u987B\u5148\u6321\u4F4F\u3002
  if (!Number.isInteger(MAIN) || MAIN <= 1) { fail('invalid main pid: ' + MAIN); return; }

  // \u2460 \u5148\u5199 ack\uFF1A\u5BBF\u4E3B\u636E\u6B64\u5224\u5B9A\u6D3E\u53D1\u6210\u529F\uFF08\u62FF\u4E0D\u5230 ack \u5C31\u62A5\u9519\u3001\u7EDD\u4E0D\u6740\u4EFB\u4F55\u8FDB\u7A0B\uFF09
  try { fs.writeFileSync(ACK, JSON.stringify({ at: new Date().toISOString(), helperPid: process.pid })); }
  catch (error) { fail('ack write failed: ' + (error && error.message)); return; }

  const identity = identitySnapshot();
  if (!identity) { identityFailure('initial process identity unavailable or mismatched'); return; }

  // \u2460b \u8D81\u4E3B\u8FDB\u7A0B\u8FD8\u6D3B\u7740\uFF0C\u95EE\u5B83\u5F53\u521D\u662F\u600E\u4E48\u88AB\u542F\u52A8\u7684\uFF1B\u95EE\u4E0D\u5230/\u4E0D\u6562\u7528\u5C31\u5E26\u7A7A\u53C2\u6570\uFF08\u89C1 relaunchArgsFrom\uFF09
  const rawCommandLine = readLaunchArgs();
  const launchArgs = relaunchArgsFrom(rawCommandLine, EXE, 'darwin');
  perf(launchArgs === null
    ? 'launch_args=unavailable' + (rawCommandLine ? ' (command line unusable)' : '')
    : 'launch_args=' + JSON.stringify(launchArgs));
  const args = launchArgs === null ? [] : launchArgs;

  await sleep(500);

  // \u2461 \u505C\u4E3B\u8FDB\u7A0B\uFF1ASIGTERM \u5148\u793C\uFF08Electron \u4E3B\u8FDB\u7A0B\u9ED8\u8BA4\u6309 Node \u89C4\u5219\u7EC8\u6B62\uFF09\uFF0C\u5BBD\u9650\u540E SIGKILL \u540E\u5175\u3002
  //    \u53EA\u6740\u4E3B\u8FDB\u7A0B\u3001\u7EDD\u4E0D\u6309\u8FDB\u7A0B\u6811\u6740\uFF1A\u5BBF\u4E3B\u5FC5\u987B\u5728\u4E3B\u8FDB\u7A0B\u6B7B\u540E\u8D70 IPC disconnect \u7684\u4F18\u96C5\u5173\u95ED\u8DEF\u5F84\u3002
  const T1 = Date.now();
  if (!sameIdentity(identity, identitySnapshot())) { identityFailure('main or host changed before stop'); return; }
  if (!alive(MAIN)) { identityFailure('main disappeared before stop'); return; }
  signal(MAIN, 'SIGTERM', 'main');
  if (!(await waitGone(MAIN, STOP_GRACE_MS))) {
    if (!sameProcess(identity.main, processIdentity(MAIN))) { identityFailure('main changed before SIGKILL'); return; }
    fail('main alive after ' + STOP_GRACE_MS + 'ms, sending SIGKILL');
    signal(MAIN, 'SIGKILL', 'main');
  }
  if (!(await waitGone(MAIN, 30000))) {
    fail('wait main timeout: ' + MAIN);
    writeReceipt({ failed: { at: new Date().toISOString(), reason: 'main-not-stopped' } });
    return;
  }
  const T2 = Date.now();

  // \u2462 \u7B49\u5BBF\u4E3B\u81EA\u5DF1\u9000\uFF08IPC \u65AD\u5F00 \u2192 application.shutdown \u2192 \u4F1A\u8BDD\u843D\u76D8\uFF09\uFF0C\u8D85\u65F6\u624D\u5B9A\u70B9\u8865\u5200
  let hostDown = await waitGone(HOST, HOST_GRACE_MS);
  if (!hostDown) {
    if (!hostMatches(identity)) { identityFailure('host changed or unavailable before stop'); return; }
    fail('host alive after ' + HOST_GRACE_MS + 'ms, killing ' + HOST);
    signal(HOST, 'SIGKILL', 'host');
    hostDown = await waitGone(HOST, 10000);
  }
  const T3 = Date.now();
  if (ACTION === 'close') {
    if (alive(HOST)) { writeReceipt({ failed: { at: new Date().toISOString(), reason: 'host-not-stopped' } }); return; }
    writeReceipt({ closedAt: new Date().toISOString(), stages: { prepMs: T1 - T0, stopMainMs: T2 - T1, hostExitMs: T3 - T2, totalMs: T3 - T0 } });
    return;
  }

  // \u2463 \u62C9\u8D77\u65B0\u5B9E\u4F8B\uFF1A\u5E72\u51C0\u73AF\u5883\uFF08\u89C1 ENV_DROP\uFF1A\u53BB\u6389 ELECTRON_RUN_AS_NODE \u5426\u5219\u6CA1\u6709\u7A97\u53E3\uFF0C
  //    \u5E76\u6E05\u6389\u4E0A\u4E00\u6B21\u8FD0\u884C/\u4F1A\u8BDD\u7684 DSH_* \u4E8B\u5B9E\uFF09+ \u5B58\u6D3B\u9A8C\u8BC1 + \u91CD\u8BD5
  const env = Object.assign({}, process.env);
  const dropped = [];
  for (const key of ENV_DROP) {
    if (key in env) dropped.push(key);
    delete env[key];
  }
  perf('env_dropped=' + (dropped.join(',') || 'none'));
  let newPid = 0;
  let lastError = '';
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    await sleep(attempt === 1 ? 800 : 1000);
    let child;
    try {
      child = spawn(EXE, args, { detached: true, stdio: 'ignore', cwd: path.dirname(EXE), env });
    } catch (error) {
      lastError = (error && error.message) || String(error);
      fail('respawn spawn failed (attempt ' + attempt + '): ' + lastError);
      continue;
    }
    child.on('error', (error) => fail('respawn error: ' + ((error && error.message) || String(error))));
    try { child.unref(); } catch (error) {}
    const pid = child.pid;
    await sleep(ALIVE_MS);
    if (pid && alive(pid)) { newPid = pid; break; }
    lastError = 'exited within ' + ALIVE_MS + 'ms';
    fail('respawn attempt ' + attempt + ' ' + lastError);
  }

  const T4 = Date.now();
  perf('main_stop=' + (T2 - T1) + 'ms host_grace=' + (T3 - T2) + 'ms respawn=' + (T4 - T3) + 'ms total=' + (T4 - T0) + 'ms');

  if (!newPid) {
    fail('respawn failed after ' + ATTEMPTS + ' attempts');
    writeReceipt({ failed: { at: new Date().toISOString(), reason: 'respawn-failed', detail: lastError } });
    // \u552F\u4E00\u80FD\u628A\u300C\u8BF7\u624B\u52A8\u6253\u5F00\u300D\u9001\u5230\u773C\u524D\u7684\u901A\u9053\uFF08\u6B64\u65F6\u5E94\u7528\u5DF2\u7ECF\u6CA1\u4E86\uFF0C\u754C\u9762\u4E0D\u5B58\u5728\uFF09
    const shown = await alertUser('\u91CD\u542F\u5931\u8D25\uFF1A\u65B0\u5B9E\u4F8B\u6CA1\u80FD\u542F\u52A8\u3002' + String.fromCharCode(10, 10)
      + '\u539F\u56E0\uFF1A' + (lastError || 'unknown') + String.fromCharCode(10, 10)
      + '\u8BF7\u624B\u52A8\u6253\u5F00 DeepSeek Harness\u3002\u65E5\u5FD7\uFF1A' + ERR_LOG);
    perf('alert_shown=' + shown);
    return;
  }
  writeReceipt({ respawnedAt: new Date().toISOString(), newPid: newPid, downtimeMs: T4 - (Number(readStart()) || T0), stages: { prepMs: T1 - T0, stopMainMs: T2 - T1, hostExitMs: T3 - T2, relaunchMs: T4 - T3, totalMs: T4 - T0 } });

  // \u2464 \u89C2\u6D4B\u300C\u65B0\u5B9E\u4F8B\u7684 web \u670D\u52A1\u771F\u7684\u5F00\u59CB\u76D1\u542C\u4E86\u5417\u300D\uFF08v1.2.1 \u7B2C 6 \u9879\uFF1Bv1.3.1 \u52A0 HTTP \u63A2\u6D3B\uFF09\u3002
  //    \u8FDB\u7A0B\u6D3B\u7740 \u2260 \u670D\u52A1\u8D77\u6765\u4E86\uFF1B\u8FD9\u91CC\u67E5\u65B0\u5B9E\u4F8B\u7684**\u8FDB\u7A0B\u6811**\u91CC\u6709\u6CA1\u6709\u4EBA\u5728 LISTEN\uFF08\u7AEF\u53E3\u6BCF\u6B21\u542F\u52A8\u90FD\u53D8\uFF0C
  //    \u6240\u4EE5\u4E0D\u6BD4\u7AEF\u53E3\u53F7\uFF0C\u53EA\u770B\u6709\u6CA1\u6709\u4EBA\u542C\uFF09\uFF0C\u62FF\u5230\u7AEF\u53E3\u540E\u89C2\u5BDF HTTP 2xx \u54CD\u5E94\u5934\uFF08\u4E0D\u9A8C\u8BC1\u8EAB\u4EFD\u6216\u5C31\u7EEA\uFF09\u3002
  //    **\u53EA\u89C2\u6D4B\u3001\u4E0D\u5224\u5931\u8D25**\uFF1A\u7ED3\u8BBA\u53EA\u8FDB\u65E5\u5FD7\u4E0E\u56DE\u6267\uFF0C\u4E0D\u5F71\u54CD\u91CD\u542F\u7ED3\u8BBA\u3002
  const listen = await waitWebListen(newPid, WEB_LISTEN_MS);
  writeReceipt({ webListen: { verdict: listen.verdict }, stages: { prepMs: T1 - T0, stopMainMs: T2 - T1, hostExitMs: T3 - T2, relaunchMs: T4 - T3, totalMs: T4 - T0, webListenMs: listen.wait } });
  perf('web_listen=' + listen.verdict + ' wait=' + listen.wait + 'ms'
    + (listen.port ? ' port=' + listen.port : '')
    + (listen.error ? ' error=' + listen.error : ''));
  process.exit(0);

  function readStart() {
    try { return JSON.parse(fs.readFileSync(RECEIPT, 'utf8')).atMs; } catch (error) { return 0; }
  }
})();
`;
}
function buildHelperSpawn(execPath, helperPath, env = process.env) {
  const merged = Object.assign({}, env, { ELECTRON_RUN_AS_NODE: "1" });
  return {
    file: execPath,
    args: [helperPath],
    options: { detached: true, stdio: "ignore", env: merged, windowsHide: true }
  };
}
var ARTIFACT_RE = /^dsh-restart-now-(?:helper-)?(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})\.(?:cjs|ack|err\.log)$/;
function pruneRestartArtifacts(dir, keep = 10) {
  const result = { removed: 0, kept: 0 };
  let names = [];
  try {
    names = readdirSync(dir);
  } catch (error) {
    return result;
  }
  const groups = /* @__PURE__ */ new Map();
  for (const name2 of names) {
    const matched = ARTIFACT_RE.exec(name2);
    if (!matched) continue;
    const stamp = matched[1];
    if (!groups.has(stamp)) groups.set(stamp, []);
    groups.get(stamp).push(name2);
  }
  const stamps = Array.from(groups.keys()).sort();
  const drop = Math.max(0, stamps.length - Math.max(0, keep));
  for (let i = 0; i < drop; i += 1) {
    for (const name2 of groups.get(stamps[i])) {
      try {
        unlinkSync(join3(dir, name2));
        result.removed += 1;
      } catch (error) {
      }
    }
  }
  result.kept = Math.min(stamps.length, Math.max(0, keep));
  return result;
}

// plugins/dsh-combo-kit/features/restart/lib/exe.js
import { statSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
function isUsableExePath(p) {
  if (typeof p !== "string" || !p.trim()) return false;
  try {
    return statSync(resolvePath(p.trim())).isFile();
  } catch {
    return false;
  }
}

// plugins/dsh-combo-kit/features/restart/index.js
var name = "dsh-combo-kit-restart";
var ENV_ROUTE = "/plugins/dsh-combo-kit/environment";
var RESTART_ROUTE = "/plugins/dsh-combo-kit/restart";
var FIXED_CONFIG = Object.freeze({ allowRestart: true, confirm: true, platformAuth: true });
var AUTH_HINTS = {
  unauthorized: "\u7F3A\u5C11\u6216\u5DF2\u8FC7\u671F\u7684\u684C\u9762\u4F1A\u8BDD\u51ED\u636E\uFF1B\u8BF7\u5728\u5E94\u7528\u7A97\u53E3\u5185\u64CD\u4F5C\u3002 / Missing or expired desktop session credential \u2014 operate from the app window.",
  forbidden: "\u5E73\u53F0\u5224\u5B9A\u8BF7\u6C42\u6765\u6E90\u4E0D\u53EF\u4FE1\u3002 / The platform rejected this request origin.",
  rejected: "\u5E73\u53F0\u62D2\u7EDD\u4E86\u8BE5\u8BF7\u6C42\u3002 / The platform rejected this request."
};
var sharedState = { lastDispatchAt: 0 };
function resetCooldown() {
  sharedState.lastDispatchAt = 0;
}
function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}
function sendMethodNotAllowed(res, allow) {
  res.writeHead(405, { allow, "content-type": "application/json" });
  res.end(JSON.stringify({ ok: false, reason: "method-not-allowed" }));
}
var DEBUG_LOG_MAX = 512 * 1024;
var DEBUG_LOG_TAIL = 64 * 1024;
function fenceDebugLog(entry) {
  try {
    const file = join4(tmpdir(), "dsh-restart-now-debug.log");
    appendFileSync(file, JSON.stringify(entry) + "\n");
    try {
      if (statSync2(file).size > DEBUG_LOG_MAX) {
        const buf = readFileSync3(file);
        nodeWriteFileSync(file, buf.subarray(Math.max(0, buf.length - DEBUG_LOG_TAIL)));
      }
    } catch {
    }
  } catch {
  }
}
var stampOf = (now = Date.now()) => new Date(now).toISOString().replace(/[:.]/g, "-").slice(0, 19);
function waitForAck(ackPath, timeoutMs = 800, deps = {}) {
  const exists = deps.exists || existsSync2;
  const sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const started = Date.now();
  return (async () => {
    while (Date.now() - started <= timeoutMs) {
      try {
        if (exists(ackPath)) return true;
      } catch {
      }
      await sleep(50);
    }
    return false;
  })();
}
function resolveDeps(deps = {}) {
  return {
    now: deps.now || Date.now,
    platform: deps.platform || process.platform,
    execPath: deps.execPath || process.execPath,
    pid: deps.pid !== void 0 ? deps.pid : process.pid,
    ppid: deps.ppid !== void 0 ? deps.ppid : process.ppid,
    tmpDir: deps.tmpDir || tmpdir(),
    detectEnvironment: deps.detectEnvironment || detectEnvironment,
    supportedPlatform: deps.supportedPlatform || supportedPlatform,
    inspectRequest: deps.inspectRequest || inspectRequest,
    inspectPlatformAuth: deps.inspectPlatformAuth || inspectPlatformAuth,
    inspectInstallLock: deps.inspectInstallLock || inspectInstallLock,
    inspectActiveTasks: deps.inspectActiveTasks || inspectActiveTasks,
    resolveProfileDir: deps.resolveProfileDir || resolveProfileDir,
    readReceipt: deps.readReceipt || readReceipt,
    cooldownRemaining: deps.cooldownRemaining || cooldownRemaining,
    receiptStartAt: deps.receiptStartAt || receiptStartAt,
    pruneRestartArtifacts: deps.pruneRestartArtifacts || pruneRestartArtifacts,
    resolveExe: deps.resolveExe || resolveExe,
    isUsableExePath: deps.isUsableExePath || isUsableExePath,
    beginReceipt: deps.beginReceipt || beginReceipt,
    artifactPaths: deps.artifactPaths || artifactPaths,
    buildHelperScript: deps.buildHelperScript || buildHelperScript,
    buildHelperSpawn: deps.buildHelperSpawn || buildHelperSpawn,
    spawn: deps.spawn || nodeSpawn,
    waitForAck: deps.waitForAck || waitForAck,
    writeFile: deps.writeFileSync || nodeWriteFileSync,
    appendLog: deps.appendFileSync || nodeAppendFileSync,
    fenceDebugLog: deps.fenceDebugLog || fenceDebugLog,
    state: deps.state || sharedState
  };
}
async function handleEnvironment(req, res, ctx, deps = {}) {
  if (req.method !== "GET") {
    return sendMethodNotAllowed(res, "GET");
  }
  const d = resolveDeps(deps);
  const env = d.detectEnvironment(ctx) === "desktop" ? "desktop" : "non-desktop";
  const platform = d.platform;
  return sendJson(res, 200, {
    ok: true,
    environment: env,
    platform,
    supported: env === "desktop" && platform === "win32",
    config: { ...FIXED_CONFIG }
  });
}
async function gateCommon(req, res, ctx, d) {
  if (d.detectEnvironment(ctx) !== "desktop") {
    sendJson(res, 403, { ok: false, reason: "non-desktop", hint: "use dshmarket" });
    return false;
  }
  if (!d.supportedPlatform(d.platform)) {
    sendJson(res, 403, { ok: false, reason: "unsupported-platform", hint: "Windows only" });
    return false;
  }
  const verdict = d.inspectRequest(req);
  d.fenceDebugLog({
    t: new Date(d.now()).toISOString(),
    verdict: verdict.trusted ? "trusted" : "untrusted",
    notes: verdict.notes,
    ...verdict.detail,
    userAgent: req.headers?.["user-agent"]
  });
  if (!verdict.trusted) {
    sendJson(res, 403, { ok: false, reason: "untrusted" });
    return false;
  }
  const auth = await d.inspectPlatformAuth(ctx, req, { enforced: true });
  const blocked = auth.verdict === "unauthorized" || auth.verdict === "forbidden" || auth.verdict === "rejected";
  if (blocked || auth.error) {
    d.fenceDebugLog({
      t: new Date(d.now()).toISOString(),
      kind: "platform-auth",
      verdict: auth.verdict,
      status: auth.status,
      error: auth.error,
      ...verdict.detail
    });
  }
  if (blocked) {
    sendJson(res, auth.status || (auth.verdict === "forbidden" ? 403 : 401), {
      ok: false,
      reason: auth.verdict,
      platformStatus: auth.status || 0,
      hint: AUTH_HINTS[auth.verdict] || ""
    });
    return false;
  }
  return true;
}
async function performRestart(ctx, options = {}) {
  const d = resolveDeps(options.deps);
  const now = d.now();
  const stamp = stampOf(now);
  const profileDir = d.resolveProfileDir(ctx);
  const lastAt = Math.max(d.state.lastDispatchAt, d.receiptStartAt(d.readReceipt(profileDir)));
  const remaining = d.cooldownRemaining(lastAt, now);
  if (remaining > 0) {
    return { ok: false, status: 409, reason: "cooldown", retryAfterMs: remaining };
  }
  try {
    d.pruneRestartArtifacts(d.tmpDir, 10);
  } catch {
  }
  const paths = d.artifactPaths(d.tmpDir, stamp);
  const exe = d.resolveExe({}, d.execPath, "win32");
  if (!d.isUsableExePath(exe)) {
    d.appendLog(paths.errLog, `exe not usable (missing or not a file): ${exe}`);
    return { ok: false, status: 500, reason: "exe-not-found", errLog: paths.errLog };
  }
  const hostPid = d.pid;
  const mainPid = d.ppid;
  if (!Number.isInteger(mainPid) || mainPid <= 1) {
    d.appendLog(paths.errLog, "invalid main pid (ppid): " + mainPid);
    return { ok: false, status: 500, reason: "no-main-process", errLog: paths.errLog };
  }
  d.state.lastDispatchAt = now;
  d.beginReceipt(profileDir, { stamp, hostPid, mainPid, now });
  try {
    d.writeFile(paths.helper, d.buildHelperScript({
      platform: "win32",
      exe,
      mainPid,
      hostPid,
      errLog: paths.errLog,
      ack: paths.ack,
      receipt: receiptPath(profileDir),
      action: "restart",
      stamp
    }));
  } catch (error) {
    d.appendLog(paths.errLog, "helper write failed: " + String(error?.message ?? error));
    return { ok: false, status: 500, reason: "helper-write-failed", errLog: paths.errLog };
  }
  const dispatch = d.buildHelperSpawn(d.execPath, paths.helper);
  let child;
  try {
    child = d.spawn(dispatch.file, dispatch.args, dispatch.options);
    child.on("error", (error) => d.appendLog(paths.errLog, "dispatcher spawn failed: " + String(error?.message ?? error)));
    child.unref();
  } catch (error) {
    d.appendLog(paths.errLog, "spawn threw: " + String(error?.message ?? error));
    return { ok: false, status: 500, reason: "helper-dispatch-failed", errLog: paths.errLog };
  }
  const acked = await d.waitForAck(paths.ack);
  if (!acked) {
    d.appendLog(paths.errLog, "helper did not write ack within timeout; helper may still be running");
    return { ok: false, status: 500, reason: "helper-not-responding", errLog: paths.errLog, helperPid: child?.pid ?? 0 };
  }
  return { ok: true, status: 202, stamp, errLog: paths.errLog, helperPid: child?.pid ?? 0 };
}
async function handleRestart(req, res, ctx, deps = {}) {
  if (req.method !== "POST") {
    return sendMethodNotAllowed(res, "POST");
  }
  const d = resolveDeps(deps);
  if (!await gateCommon(req, res, ctx, d)) return void 0;
  const profileDir = d.resolveProfileDir(ctx);
  const lock = d.inspectInstallLock(profileDir, {
    warn: (message) => d.fenceDebugLog({ t: new Date(d.now()).toISOString(), kind: "install-lock", message })
  });
  if (lock.locked) {
    return sendJson(res, 409, { ok: false, reason: "installing", pid: lock.pid, forceable: false });
  }
  const tasksInfo = d.inspectActiveTasks(ctx);
  if (tasksInfo.active) {
    return sendJson(res, 409, {
      ok: false,
      reason: "busy",
      tasks: tasksInfo.tasks,
      jobs: tasksInfo.jobs
    });
  }
  const result = await performRestart(ctx, { deps });
  const { status, ...payload } = result;
  return sendJson(res, status, payload);
}
function createRoutes(hostCtx, ctx, deps = {}) {
  try {
    (deps.pruneRestartArtifacts || pruneRestartArtifacts)(deps.tmpDir || tmpdir(), 10);
  } catch {
  }
  const registrations = [
    hostCtx.webServer.register({
      kind: "exact",
      path: ENV_ROUTE,
      handler: (req, res) => handleEnvironment(req, res, ctx, deps)
    }),
    hostCtx.webServer.register({
      kind: "exact",
      path: RESTART_ROUTE,
      handler: (req, res) => handleRestart(req, res, ctx, deps)
    })
  ];
  return () => {
    registrations.forEach((dispose) => {
      try {
        dispose();
      } catch {
      }
    });
  };
}
function apply(ctx) {
  ctx.inject(["webServer"], (hostCtx) => hostCtx.effect(
    () => createRoutes(hostCtx, ctx),
    "dsh-combo-kit-restart: routes"
  ));
}
export {
  ENV_ROUTE, FIXED_CONFIG, RESTART_ROUTE,
  apply, createRoutes, fenceDebugLog, handleEnvironment, handleRestart,
  performRestart, resetCooldown, waitForAck, name,
  detectEnvironment, supportedPlatform, inspectRequest, cooldownRemaining,
  artifactPaths, buildHelperScript, buildHelperSpawn, pruneRestartArtifacts, RESPAWN_ENV_DROP
};
