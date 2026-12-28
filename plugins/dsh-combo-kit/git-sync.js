// plugins/dsh-combo-kit/features/git-sync/lib/config.js
var DEFAULT_CONFIG = {
  autoSync: false,
  everyDays: 1,
  repoUrl: "",
  syncSettings: true,
  syncPluginConfigs: true,
  syncSessions: false,
  snapshotKeep: 10,
  branch: ""
};
var ConfigError = class extends Error {
};
function normalizeConfig(raw = {}) {
  const config = { ...DEFAULT_CONFIG, ...raw && typeof raw === "object" ? raw : {} };
  const value = typeof config.repoUrl === "string" ? config.repoUrl.trim() : "";
  if (value) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new ConfigError("repoUrl must be a valid HTTPS URL");
    }
    if (url.protocol !== "https:") throw new ConfigError("repoUrl must use https");
    if (url.username || url.password) throw new ConfigError("repoUrl must not embed credentials");
    config.repoUrl = url.toString().replace(/\/$/, "");
  } else {
    config.repoUrl = "";
  }
  const everyDays = Number(config.everyDays);
  config.everyDays = Number.isInteger(everyDays) && everyDays >= 1 && everyDays <= 30 ? everyDays : DEFAULT_CONFIG.everyDays;
  if (typeof config.branch !== "string" || config.branch && !/^[A-Za-z0-9._/-]{1,120}$/.test(config.branch)) {
    throw new ConfigError("branch contains invalid characters");
  }
  const keep = Number(config.snapshotKeep);
  config.snapshotKeep = Number.isInteger(keep) && keep >= 1 && keep <= 100 ? keep : DEFAULT_CONFIG.snapshotKeep;
  for (const field of ["autoSync", "syncSettings", "syncPluginConfigs", "syncSessions"]) {
    config[field] = Boolean(config[field]);
  }
  return config;
}
function publicConfig(config) {
  const {
    autoSync,
    everyDays,
    repoUrl,
    syncSettings,
    syncPluginConfigs,
    syncSessions,
    snapshotKeep,
    branch
  } = normalizeConfig(config);
  return {
    autoSync,
    everyDays,
    repoUrl,
    syncSettings,
    syncPluginConfigs,
    syncSessions,
    snapshotKeep,
    branch
  };
}

// plugins/dsh-combo-kit/features/git-sync/lib/profile.js
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
function resolveDshHome(env = process.env) {
  if (env.DSH_HOME) return resolve(env.DSH_HOME);
  const home = env.USERPROFILE || env.HOME || homedir();
  return home ? join(home, ".dsh") : "";
}
function resolveProfileDir(ctx, env = process.env) {
  try {
    const profileContext = ctx && typeof ctx.get === "function" ? ctx.get("profileContext") : void 0;
    if (profileContext && typeof profileContext.dir === "string" && profileContext.dir) {
      return profileContext.dir;
    }
  } catch {
  }
  if (env.DSH_PROFILE_DIR) return env.DSH_PROFILE_DIR;
  if (env.DSH_HOME) return join(env.DSH_HOME, "profiles", env.DSH_PROFILE || "desktop");
  if (env.USERPROFILE) return join(env.USERPROFILE, ".dsh", "profiles", "desktop");
  if (env.HOME) return join(env.HOME, ".dsh", "profiles", "desktop");
  return "";
}
function discoverPlugins(profileDir, config) {
  if (!profileDir) return [];
  const manifestPath = join(profileDir, "package.json");
  if (!existsSync(manifestPath)) return [];
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return [];
  }
  const bundles = Array.isArray(manifest.dsh?.profile?.bundles) ? manifest.dsh.profile.bundles : [];
  const deps = manifest.dependencies && typeof manifest.dependencies === "object" ? manifest.dependencies : {};
  const allow = new Set(config.plugins);
  const results = [];
  for (const name2 of bundles) {
    if (typeof name2 !== "string") continue;
    if (!config.includeBuiltin && name2.startsWith("@deepseek-ai/")) continue;
    if (allow.size && !allow.has(name2)) continue;
    const dir = join(profileDir, "node_modules", ...name2.split("/"));
    if (!existsSync(join(dir, "package.json"))) continue;
    let version = "";
    try {
      version = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version || "";
    } catch {
    }
    results.push({ name: name2, dir, version, spec: deps[name2] || name2 });
  }
  return results;
}

// plugins/dsh-combo-kit/features/git-sync/lib/credentials.js
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as join2 } from "node:path";
var CREDENTIAL_KEY = "dsh-git-sync/git-token";
var LEGACY_KEY = "dsh-plugin-sync/git-token";
function tokenOf(record) {
  if (!record) return "";
  if (record.kind === "api-key" && typeof record.key === "string") return record.key;
  if (record.kind === "grant" && typeof record.payload?.token === "string") return record.payload.token;
  return "";
}
async function getToken(ctx) {
  const credentials = ctx.get("credentials");
  if (!credentials) return "";
  return tokenOf(await credentials.readRecord(CREDENTIAL_KEY)) || tokenOf(await credentials.readRecord(LEGACY_KEY));
}
async function setToken(ctx, token) {
  const credentials = ctx.get("credentials");
  if (!credentials) throw new Error("credential service is unavailable");
  if (!token) {
    await credentials.deleteRecord(CREDENTIAL_KEY);
    await credentials.deleteRecord(LEGACY_KEY);
    return { configured: false };
  }
  await credentials.modifyRecord(CREDENTIAL_KEY, () => ({ kind: "api-key", key: token }));
  return { configured: true };
}
function createAskPass(token) {
  const dir = mkdtempSync(join2(tmpdir(), "dsh-git-sync-ask-"));
  const script = join2(dir, "askpass.mjs");
  const body = 'process.stdout.write((process.env.DSH_GIT_SYNC_TOKEN || "") + "\\n")\n';
  writeFileSync(script, body, { mode: 448 });
  let executable = script;
  if (process.platform === "win32") {
    executable = join2(dir, "askpass.cmd");
    writeFileSync(executable, `@echo off\r
"${process.execPath}" "${script}"\r
`);
  } else {
    chmodSync(script, 448);
  }
  return {
    env: {
      GIT_ASKPASS: executable,
      GIT_TERMINAL_PROMPT: "0",
      DSH_GIT_SYNC_TOKEN: token
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true })
  };
}

// plugins/dsh-combo-kit/features/git-sync/lib/schedule.js
import { existsSync as existsSync2, readFileSync as readFileSync2, renameSync, writeFileSync as writeFileSync2 } from "node:fs";
import { join as join3 } from "node:path";
var DAY_MS = 864e5;
function statePath(profileDir) {
  return join3(profileDir, ".plugin-sync-state.json");
}
function loadState(profileDir) {
  const path = statePath(profileDir);
  if (!existsSync2(path)) return {};
  try {
    return JSON.parse(readFileSync2(path, "utf8"));
  } catch {
    return {};
  }
}
function saveState(profileDir, state) {
  const path = statePath(profileDir);
  const temp = `${path}.tmp`;
  writeFileSync2(temp, JSON.stringify(state, null, 2) + "\n", "utf8");
  renameSync(temp, path);
}
function shouldRunEveryDays(state, everyDays, now = /* @__PURE__ */ new Date()) {
  const last = state.lastRunAt ? Date.parse(state.lastRunAt) : NaN;
  if (!Number.isFinite(last)) return true;
  return now.getTime() - last >= Math.max(1, Number(everyDays) || 1) * DAY_MS;
}
var CHECKS_PER_INTERVAL = 3;
function checkIntervalMs(everyDays) {
  const days = Math.max(1, Number(everyDays) || 1);
  return days * DAY_MS / CHECKS_PER_INTERVAL;
}
function startRepeatingChecks(task, intervalFor, {
  firstDelayMs = 5e3,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout
} = {}) {
  let timer = null;
  let stopped = false;
  let running = false;
  const schedule = (delay) => {
    if (stopped || timer !== null) return;
    timer = setTimeoutImpl(() => {
      timer = null;
      void tick();
    }, delay);
  };
  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      await task();
    } catch {
    } finally {
      running = false;
    }
    if (!stopped) schedule(intervalFor());
  };
  schedule(firstDelayMs);
  return () => {
    stopped = true;
    if (timer !== null) {
      clearTimeoutImpl(timer);
      timer = null;
    }
  };
}

// plugins/dsh-combo-kit/features/git-sync/lib/service.js
import { existsSync as existsSync7, mkdirSync as mkdirSync3, readFileSync as readFileSync5, readdirSync as readdirSync5, renameSync as renameSync3, statSync as statSync4, writeFileSync as writeFileSync4 } from "node:fs";
import { join as join7 } from "node:path";

// plugins/dsh-combo-kit/features/git-sync/lib/providers.js
function unverified(message) {
  return { ok: false, unverified: true, error: message };
}
async function resolveIdentity(repoUrl, token, fetchImpl = globalThis.fetch) {
  if (!repoUrl || !token) return null;
  let url;
  let headers;
  let host;
  try {
    const parsed = new URL(repoUrl);
    host = parsed.hostname;
    if (host === "github.com") {
      url = "https://api.github.com/user";
      headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "dsh-git-sync" };
    } else if (host === "gitee.com") {
      url = `https://gitee.com/api/v5/user?access_token=${encodeURIComponent(token)}`;
    } else {
      return null;
    }
  } catch {
    return null;
  }
  try {
    const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(1e4) });
    if (!response.ok) return null;
    const data = await response.json();
    const name2 = data.name || data.login || "";
    const email = data.email || (data.login ? `${data.login}@users.noreply.${host}` : "");
    return name2 && email ? { name: name2, email } : null;
  } catch {
    return null;
  }
}
async function verifyPrivateRepo(repoUrl, token, fetchImpl = globalThis.fetch) {
  let url;
  try {
    url = new URL(repoUrl);
  } catch {
    return unverified("invalid repository URL");
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length < 2) return unverified("repository path must be owner/repo");
  const [owner, repo] = segments;
  let apiUrl;
  let headers;
  if (url.hostname === "github.com") {
    apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    headers = {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "dsh-git-sync"
    };
  } else if (url.hostname === "gitee.com") {
    apiUrl = `https://gitee.com/api/v5/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}?access_token=${encodeURIComponent(token)}`;
    headers = { Accept: "application/json" };
  } else {
    return unverified("private status cannot be verified for this host; confirm the repository is private");
  }
  try {
    const response = await fetchImpl(apiUrl, { headers, signal: AbortSignal.timeout(1e4) });
    if (!response.ok) {
      return unverified(`repository check failed (HTTP ${response.status}); confirm the repository is private`);
    }
    const data = await response.json();
    if (data.private !== true) {
      return { ok: false, isPublic: true, error: "public repository rejected" };
    }
    return { ok: true, provider: url.hostname };
  } catch (error) {
    return unverified(`repository check unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// plugins/dsh-combo-kit/features/git-sync/lib/git.js
import { execFileSync as execFileSync2, spawn } from "node:child_process";
import { chmodSync as chmodSync2, existsSync as existsSync5, mkdtempSync as mkdtempSync2, readdirSync as readdirSync3, rmSync as rmSync2 } from "node:fs";
import { tmpdir as tmpdir2 } from "node:os";
import { join as join5 } from "node:path";

// plugins/dsh-combo-kit/features/git-sync/lib/collection.js
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync as existsSync4, mkdirSync, readFileSync as readFileSync4, readdirSync as readdirSync2, renameSync as renameSync2, statSync as statSync2, writeFileSync as writeFileSync3 } from "node:fs";
import { dirname, join as join4, relative, sep } from "node:path";

// plugins/dsh-combo-kit/features/git-sync/lib/filter.js
import { existsSync as existsSync3, readFileSync as readFileSync3, readdirSync, statSync } from "node:fs";
var MAX_FILE_BYTES = 2 * 1024 * 1024;
var BINARY_SUFFIXES = [".zstd", ".gz", ".zip", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".pdf", ".bin", ".wasm", ".sqlite", ".db"];
var SECRET_RULES = [
  ["private-key", /-----BEGIN (?:RSA |EC |OPENSSH |PGP |DSA )?PRIVATE KEY-----/],
  ["github-token", /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/],
  ["github-fine-grained", /\bgithub_pat_[A-Za-z0-9_]{20,}\b/],
  ["openai-key", /\bsk-[A-Za-z0-9_-]{20,}\b/],
  ["aws-access-key", /\bAKIA[0-9A-Z]{16}\b/],
  ["bearer-token", /Authorization\s*:\s*Bearer\s+[A-Za-z0-9._~+/-]{20,}/i]
];
function scanSecrets(files) {
  const hits = [];
  for (const file of files) {
    if (BINARY_SUFFIXES.some((suffix) => file.rel.toLowerCase().endsWith(suffix))) continue;
    let text;
    try {
      const fd = readFileSync3(file.full);
      if (fd.includes(0)) continue;
      text = fd.subarray(0, MAX_FILE_BYTES).toString("utf8");
    } catch {
      continue;
    }
    for (const [rule, pattern] of SECRET_RULES) {
      if (pattern.test(text)) {
        hits.push({ path: file.rel, rule });
        break;
      }
    }
  }
  return hits;
}

// plugins/dsh-combo-kit/features/git-sync/lib/collection.js
var PROFILE_FILES = ["package.json", "cordis.patch.yml", "pnpm-lock.yaml", "pnpm-workspace.yaml"];
function settingsSourceName(dshHome) {
  if (!dshHome) return "";
  for (const name2 of ["settings.yaml", "settings.yaml.imported"]) {
    const full = join4(dshHome, name2);
    if (existsSync4(full) && statSync2(full).isFile()) return name2;
  }
  return "";
}
function pluginVersion() {
  const candidates = [
    new URL("./package.json", import.meta.url)
  ];
  for (const candidate of candidates) {
    try {
      const version = JSON.parse(readFileSync4(candidate, "utf8")).version;
      if (typeof version === "string" && version) return version;
    } catch {
    }
  }
  return "unknown";
}
function collectBackup({ profileDir, config, destDir, dshHome = resolveDshHome() }) {
  const files = [];
  const categories = {
    settings: { files: 0, bytes: 0 },
    profile: { files: 0, bytes: 0 },
    pluginConfigs: { files: 0, bytes: 0 },
    sessions: { files: 0, bytes: 0 },
    manifest: { files: 0, bytes: 0 }
  };
  const add = (source, rel) => {
    if (!existsSync4(source) || !statSync2(source).isFile()) return;
    const dest = join4(destDir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(source, dest);
    const normalized = rel.split(sep).join("/");
    const category = normalized.includes("/") ? normalized.split("/")[0] : "manifest";
    if (categories[category]) {
      categories[category].files++;
      categories[category].bytes += statSync2(source).size;
    }
    files.push({ full: dest, rel: normalized });
  };
  const settingsFile = config.syncSettings && dshHome ? settingsSourceName(dshHome) : "";
  if (settingsFile) {
    add(join4(dshHome, settingsFile), "settings/settings.yaml");
  }
  if (config.syncPluginConfigs) {
    for (const name2 of PROFILE_FILES) add(join4(profileDir, name2), `profile/${name2}`);
    if (existsSync4(profileDir)) {
      for (const entry of readdirSync2(profileDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        if (!entry.name.endsWith(".config.json") && !entry.name.endsWith(".last.json")) continue;
        if (entry.name.startsWith("desktop-next.")) continue;
        add(join4(profileDir, entry.name), `plugin-configs/${entry.name}`);
      }
    }
  }
  const plugins = discoverPlugins(profileDir, config);
  if (config.syncSessions && dshHome) {
    const sessionsRoot = join4(dshHome, "sessions");
    if (existsSync4(sessionsRoot)) {
      const walk = (dir) => {
        for (const entry of readdirSync2(dir, { withFileTypes: true })) {
          const full = join4(dir, entry.name);
          if (entry.isDirectory()) {
            if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".sessions-trash") continue;
            walk(full);
          } else if (entry.isFile() && entry.name !== "session.lock" && !entry.name.includes(".conflict-") && statSync2(full).size <= 100 * 1024 * 1024) {
            const rel = relative(sessionsRoot, full);
            if (rel && !rel.startsWith("..")) {
              add(full, `sessions/${rel.split(sep).join("/")}`);
            }
          }
        }
      };
      walk(sessionsRoot);
    }
  }
  const manifest = {
    version: 2,
    config: publicConfig(config),
    settingsFile,
    plugins: plugins.map(({ name: name2, spec, version }) => ({ name: name2, spec, version }))
  };
  const manifestPath = join4(destDir, "sync-manifest.json");
  mkdirSync(destDir, { recursive: true });
  writeFileSync3(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  categories.manifest.files++;
  categories.manifest.bytes += statSync2(manifestPath).size;
  files.push({ full: manifestPath, rel: "sync-manifest.json" });
  return { files, plugins, manifest, categories };
}
function writeRepoDocs({ destDir, config, categories, plugins, fileCount, warnings = [] }) {
  const version = pluginVersion();
  const readme = [
    "# DSH Git \u4ED3\u5E93\u540C\u6B65\u5907\u4EFD",
    "",
    `\u672C\u4ED3\u5E93\u7531 \`dsh-combo-kit\` \u5185\u7F6E Git \u540C\u6B65 v${version} \u81EA\u52A8\u7EF4\u62A4\uFF0C\u7528\u4E8E\u5907\u4EFD DeepSeek Harness \u7684\u8BBE\u7F6E\u3001\u63D2\u4EF6\u6E05\u5355\u4E0E\u53EF\u9009\u4F1A\u8BDD\u3002`,
    "",
    "## \u5DE5\u5177\u4E0E\u540C\u6B65\u65B9\u5F0F",
    "",
    `- \u5DE5\u5177\uFF1ADSH \u63D2\u4EF6 \`dsh-combo-kit\` \u5185\u7F6E Git \u540C\u6B65 v${version}`,
    `- \u8BBE\u7F6E\u5165\u53E3\uFF1ADSH \u8BBE\u7F6E\u9875\u300CDSH \u7EFC\u5408\u5957\u4EF6\u300D\u4E2D\u7684 Git \u540C\u6B65`,
    `- \u81EA\u52A8\u540C\u6B65\uFF1A${config.autoSync ? `\u5F00\u542F\uFF0CDSH \u8FD0\u884C\u671F\u95F4\u6BCF ${config.everyDays}/3 \u5929\u68C0\u67E5\u4E00\u6B21\uFF0C\u8DDD\u4E0A\u6B21\u540C\u6B65\u6EE1 ${config.everyDays} \u5929\u81EA\u52A8\u63A8\u9001` : "\u5173\u95ED\uFF08\u4EC5\u624B\u52A8\u63A8\u9001\uFF09"}`,
    `- \u624B\u52A8\u64CD\u4F5C\uFF1A\u300C\u6D4B\u8BD5\u8FDE\u63A5\u300D\u300C\u7ACB\u5373\u63A8\u9001\u300D\u300C\u8986\u76D6\u672C\u5730\u300D\uFF1B\u8986\u76D6\u524D\u81EA\u52A8\u521B\u5EFA\u672C\u5730\u5FEB\u7167\uFF0C\u6309\u6E05\u5355\u81EA\u52A8\u5B89\u88C5\u63D2\u4EF6`,
    `- \u4ED3\u5E93\u5730\u5740\uFF1A${config.repoUrl}`,
    "",
    "## \u4ED3\u5E93\u5185\u5BB9",
    "",
    "- `settings/settings.yaml`\uFF1ADSH \u5168\u5C40\u8BBE\u7F6E\uFF08\u53D6\u81EA `settings.yaml` \u6216 `settings.yaml.imported`\uFF09",
    "- `profile/`\uFF1Aprofile \u6E05\u5355\u4E0E\u7EC4\u5408\u914D\u7F6E",
    "- `plugin-configs/`\uFF1A\u63D2\u4EF6\u72EC\u7ACB\u914D\u7F6E\u6587\u4EF6",
    "- `sync-manifest.json`\uFF1A\u63D2\u4EF6\u540D\u79F0\u3001\u5B89\u88C5\u6765\u6E90\u4E0E\u7248\u672C\u6E05\u5355\uFF08\u4E0D\u542B\u4EE4\u724C\u4E0E\u63D2\u4EF6\u6E90\u7801\uFF09",
    "- `sessions/`\uFF1A\u4F1A\u8BDD\u65E5\u5FD7\uFF08\u4EC5\u5728\u5F00\u542F\u4F1A\u8BDD\u540C\u6B65\u65F6\u5B58\u5728\uFF09",
    "- `sync-history.json`\uFF1A\u540C\u6B65\u5386\u53F2\uFF08\u6BCF\u6B21\u540C\u6B65\u65F6\u95F4\u3001\u5206\u7C7B\u6587\u4EF6\u6570\u4E0E\u4F53\u79EF\uFF09",
    "",
    "## \u540C\u6B65\u5386\u53F2",
    "",
    "\u89C1 [sync-history.json](sync-history.json)\uFF0C\u6309\u65F6\u95F4\u8BB0\u5F55\u6BCF\u6B21\u63A8\u9001\u7684\u5206\u7C7B\u7EDF\u8BA1\uFF0C\u4E0D\u5305\u542B\u9010\u6587\u4EF6\u660E\u7EC6\u3002",
    "",
    "## \u6062\u590D",
    "",
    "\u5728\u65B0\u8BBE\u5907\u5B89\u88C5 `dsh-combo-kit`\uFF0C\u586B\u5165\u672C\u4ED3\u5E93\u5730\u5740\u4E0E\u79C1\u6709\u4ED3\u5E93\u4EE4\u724C\uFF0C\u5728\u8BBE\u7F6E\u9875\u70B9\u300C\u8986\u76D6\u672C\u5730\u300D\u5373\u53EF\u6062\u590D\u8BBE\u7F6E\u5E76\u6309\u6E05\u5355\u5B89\u88C5\u63D2\u4EF6\u3002",
    "",
    "> \u8BF7\u4FDD\u6301\u672C\u4ED3\u5E93\u4E3A\u79C1\u6709\uFF0C\u907F\u514D\u9690\u79C1\u4E0E\u5BC6\u94A5\u6CC4\u9732\u3002",
    ""
  ].join("\n");
  writeFileSync3(join4(destDir, "README.md"), readme, "utf8");
  const historyPath = join4(destDir, "sync-history.json");
  let history = [];
  if (existsSync4(historyPath)) {
    try {
      const parsed = JSON.parse(readFileSync4(historyPath, "utf8"));
      if (Array.isArray(parsed)) history = parsed;
    } catch {
    }
  }
  history.push({
    at: (/* @__PURE__ */ new Date()).toISOString(),
    pluginVersion: version,
    direction: "push",
    files: fileCount,
    plugins: plugins.length,
    categories,
    warnings
  });
  history = history.slice(-100);
  writeFileSync3(historyPath, JSON.stringify(history, null, 2) + "\n", "utf8");
  return { readme: join4(destDir, "README.md"), history: historyPath, entries: history.length };
}
function checkBackupSecrets() {
  return [];
}
function backupSecretWarnings(files) {
  return scanSecrets(files).map((hit) => `${hit.path} (${hit.rule})`);
}
function readBackupBytes(destDir, rel, fallbackPath) {
  try {
    return execFileSync("git", ["show", `HEAD:${rel}`], {
      cwd: destDir,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"]
    });
  } catch {
    return readFileSync4(fallbackPath);
  }
}
function installSpecFor(entry) {
  const name2 = String(entry?.name || "").trim();
  const raw = String(entry?.spec || "").trim();
  if (!raw) return name2;
  if (/^(github:|git\+|file:|link:|https?:)/.test(raw) || raw.includes("#") || raw.endsWith(".git")) return raw;
  if (name2 && (raw !== name2 || /^[~^]?\d+\.\d+\.\d+/.test(raw))) return `${name2}@${raw}`;
  return raw;
}
function writeIfChanged(dest, bytes) {
  if (existsSync4(dest) && Buffer.compare(readFileSync4(dest), bytes) === 0) return false;
  mkdirSync(dirname(dest), { recursive: true });
  const temp = `${dest}.tmp`;
  writeFileSync3(temp, bytes);
  renameSync2(temp, dest);
  return true;
}
async function restoreBackup({
  profileDir,
  destDir,
  config,
  token,
  applyConfig,
  installBundle,
  dshHome = resolveDshHome(),
  localPlugins = [],
  currentConfig = null,
  onProgress
}) {
  const manifestPath = join4(destDir, "sync-manifest.json");
  if (!existsSync4(manifestPath)) throw new Error("sync-manifest.json not found in remote repository");
  const manifest = JSON.parse(readFileSync4(manifestPath, "utf8"));
  if (manifest.version !== 2 || !manifest.config || !Array.isArray(manifest.plugins)) {
    throw new Error("unsupported sync-manifest.json format");
  }
  const restored = publicConfig(manifest.config);
  if (applyConfig && (!currentConfig || JSON.stringify(restored) !== JSON.stringify(publicConfig(currentConfig)))) {
    await applyConfig(restored);
  }
  onProgress?.("\u6B63\u5728\u6062\u590D\u8BBE\u7F6E", 0, 0);
  let restoredSettings = false;
  const settingsSource = join4(destDir, "settings", "settings.yaml");
  if (config.syncSettings && dshHome && existsSync4(settingsSource)) {
    const settingsName = /^[A-Za-z0-9._-]+$/.test(manifest.settingsFile || "") ? manifest.settingsFile : "settings.yaml";
    restoredSettings = writeIfChanged(
      join4(dshHome, settingsName),
      readBackupBytes(destDir, "settings/settings.yaml", settingsSource)
    );
  }
  const configDir = join4(destDir, "plugin-configs");
  const restoredConfigFiles = [];
  if (config.syncPluginConfigs && existsSync4(configDir)) {
    for (const entry of readdirSync2(configDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const rel = `plugin-configs/${entry.name}`;
      if (writeIfChanged(join4(profileDir, entry.name), readBackupBytes(destDir, rel, join4(configDir, entry.name)))) {
        restoredConfigFiles.push(entry.name);
      }
    }
  }
  let restoredSessions = 0;
  const sessionsSource = join4(destDir, "sessions");
  if (config.syncSessions && dshHome && existsSync4(sessionsSource)) {
    const targetRoot = join4(dshHome, "sessions");
    const walk = (dir) => {
      for (const entry of readdirSync2(dir, { withFileTypes: true })) {
        const full = join4(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === ".sessions-trash") continue;
          walk(full);
        } else if (entry.isFile() && entry.name !== "session.lock" && !entry.name.includes(".conflict-")) {
          const rel = relative(sessionsSource, full);
          if (!rel || rel.startsWith("..")) continue;
          if (writeIfChanged(join4(targetRoot, rel), readFileSync4(full))) restoredSessions++;
        }
      }
    };
    walk(sessionsSource);
  }
  const plugins = [];
  const localByName = new Map(localPlugins.map((p) => [p.name, p]));
  const total = manifest.plugins.length;
  for (let index = 0; index < total; index++) {
    const entry = manifest.plugins[index];
    if (!entry || typeof entry.name !== "string" || typeof entry.spec !== "string") continue;
    const spec = installSpecFor(entry);
    const local = localByName.get(entry.name);
    const sameVersion = local && entry.version && local.version === entry.version;
    const sameSpec = local && !entry.version && (local.spec === entry.spec || local.source === entry.spec);
    if (sameVersion || sameSpec) {
      plugins.push({ name: entry.name, spec, ok: true, skipped: true });
      onProgress?.(`\u8DF3\u8FC7\u5DF2\u5B89\u88C5 ${entry.name}`, index + 1, total);
      continue;
    }
    onProgress?.(`\u5B89\u88C5 ${entry.name}`, index + 1, total);
    try {
      const result = installBundle ? await installBundle(spec) : void 0;
      const failed = result && (result.application === "failed" || result.error);
      const errorText = failed ? result.error?.message || (typeof result.error === "string" ? result.error : "install failed") : "";
      plugins.push({
        name: entry.name,
        spec,
        ok: !failed,
        application: result?.application,
        error: errorText ? token ? errorText.split(token).join("[redacted]").slice(0, 300) : errorText.slice(0, 300) : ""
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      plugins.push({ name: entry.name, spec, ok: false, error: token ? message.split(token).join("[redacted]").slice(0, 300) : message.slice(0, 300) });
    }
  }
  return {
    ok: true,
    restoredConfig: publicConfig(manifest.config),
    restoredSettings,
    restoredConfigFiles,
    restoredSessions,
    plugins,
    installedPlugins: plugins.filter((p) => p.ok && !p.skipped).length,
    skippedPlugins: plugins.filter((p) => p.skipped).length
  };
}

// plugins/dsh-combo-kit/features/git-sync/lib/git.js
var SyncError = class extends Error {
};
function redact(text, token) {
  let clean = String(text || "");
  if (token) clean = clean.split(token).join("[redacted]");
  return clean.slice(0, 600);
}
function runGit(args, { cwd, env }) {
  return new Promise((resolve2, reject) => {
    const child = spawn("git", args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    const limit = 256 * 1024;
    child.stdout.on("data", (chunk) => {
      if (stdout.length < limit) stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < limit) stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => reject(new SyncError(`git executable unavailable: ${error.code || error.message}`)));
    child.on("close", (code) => resolve2({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
  });
}
async function gitOrThrow(args, opts, token) {
  const result = await runGit(args, opts);
  if (result.code !== 0) throw new SyncError(`git ${args[0]} failed: ${redact(result.stderr || result.stdout, token)}`);
  return result;
}
async function fallbackIdentity(opts) {
  const name2 = await runGit(["config", "--global", "user.name"], opts);
  const email = await runGit(["config", "--global", "user.email"], opts);
  if (name2.code === 0 && name2.stdout && email.code === 0 && email.stdout) {
    return { name: name2.stdout, email: email.stdout };
  }
  return { name: "dsh-git-sync", email: "dsh-git-sync@local" };
}
function clearReadonly(path) {
  try {
    chmodSync2(path, 511);
  } catch {
  }
  for (const entry of readdirSync3(path, { withFileTypes: true })) {
    const full = join5(path, entry.name);
    if (entry.isDirectory()) clearReadonly(full);
    else try {
      chmodSync2(full, 438);
    } catch {
    }
  }
}
async function removePathAsync(path) {
  if (!existsSync5(path)) return;
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      rmSync2(path, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((resolve2) => setTimeout(resolve2, 150));
    }
  }
  try {
    clearReadonly(path);
  } catch {
  }
  if (process.platform === "win32") {
    try {
      execFileSync2("attrib", ["-R", "/S", "/D", path], { stdio: "ignore" });
    } catch {
    }
  }
  try {
    rmSync2(path, { recursive: true, force: true });
  } catch {
  }
}
function clearWorktree(dir) {
  for (const entry of readdirSync3(dir)) {
    if (entry === ".git" || entry === "README.md" || entry === "sync-history.json") continue;
    removePathSync(join5(dir, entry));
  }
}
function removePathSync(path) {
  if (!existsSync5(path)) return;
  try {
    rmSync2(path, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  } catch {
    try {
      clearReadonly(path);
    } catch {
    }
    try {
      rmSync2(path, { recursive: true, force: true });
    } catch {
    }
  }
}
async function prepareWorkspace(repoUrl, branch, token) {
  const dir = mkdtempSync2(join5(tmpdir2(), "dsh-git-sync-"));
  const askPass = createAskPass(token);
  const env = {
    ...process.env,
    ...askPass.env,
    MSYS_NO_PATHCONV: "1",
    MSYS2_ARG_CONV_EXCL: "*"
  };
  const opts = { cwd: dir, env };
  try {
    await gitOrThrow(["init", "-q"], opts, token);
    await gitOrThrow(["remote", "add", "origin", repoUrl], opts, token);
    const head = await runGit(["ls-remote", "--symref", "origin", "HEAD"], opts);
    if (head.code !== 0) {
      throw new SyncError(`git ls-remote failed: ${redact(head.stderr || head.stdout, token)}`);
    }
    const detected = head.stdout.match(/^ref:\s+refs\/heads\/(\S+)/m)?.[1];
    const targetBranch = branch || detected || "main";
    const remote = await runGit(["ls-remote", "--exit-code", "origin"], opts);
    if (remote.code === 0) {
      await gitOrThrow(["fetch", "-q", "origin", targetBranch], opts, token);
      await gitOrThrow(["checkout", "-q", "-B", targetBranch, "FETCH_HEAD"], opts, token);
    } else if (remote.code === 2 && !remote.stderr.trim()) {
      await gitOrThrow(["checkout", "-q", "-B", targetBranch], opts, token);
    } else {
      throw new SyncError(`git ls-remote failed: ${redact(remote.stderr || remote.stdout, token)}`);
    }
    return {
      dir,
      opts,
      branch: targetBranch,
      clear: () => clearWorktree(dir),
      cleanup: async () => {
        askPass.cleanup();
        await removePathAsync(dir);
      }
    };
  } catch (error) {
    askPass.cleanup();
    await removePathAsync(dir);
    throw error;
  }
}
async function syncToRepo({ profileDir, config, token, dryRun = false, dshHome, onProgress }) {
  onProgress?.("\u6B63\u5728\u8FDE\u63A5\u4ED3\u5E93", 0, 0);
  const ws = await prepareWorkspace(config.repoUrl, config.branch, token);
  try {
    onProgress?.("\u6B63\u5728\u6574\u7406\u4E0E\u626B\u63CF\u6587\u4EF6", 0, 0);
    ws.clear();
    const { files, plugins, categories } = collectBackup({ profileDir, config, destDir: ws.dir, dshHome });
    const blocked = checkBackupSecrets(files);
    if (blocked.length) {
      const list = blocked.map((hit) => `${hit.path} (${hit.rule})`).join(", ");
      throw new SyncError(`secret scan blocked sync: ${list}`);
    }
    await gitOrThrow(["add", "-A"], ws.opts, token);
    const status = await gitOrThrow(["status", "--porcelain"], ws.opts, token);
    const changed = status.stdout.length > 0;
    const docsMissing = !existsSync5(join5(ws.dir, "README.md")) || !existsSync5(join5(ws.dir, "sync-history.json"));
    const summary = {
      ok: true,
      dryRun,
      plugins: plugins.length,
      files: files.length,
      changed: changed || docsMissing && !dryRun,
      pushed: false,
      warnings: backupSecretWarnings(files)
    };
    if (!changed && !docsMissing || dryRun) return summary;
    const docs = writeRepoDocs({
      destDir: ws.dir,
      config,
      categories,
      plugins,
      fileCount: files.length,
      warnings: summary.warnings
    });
    await gitOrThrow(["add", "-A"], ws.opts, token);
    const identity = await resolveIdentity(config.repoUrl, token) || await fallbackIdentity(ws.opts);
    onProgress?.("\u6B63\u5728\u63D0\u4EA4", 0, 0);
    await gitOrThrow(["-c", `user.name=${identity.name}`, "-c", `user.email=${identity.email}`, "commit", "-q", "-m", "sync settings and plugins"], ws.opts, token);
    onProgress?.("\u6B63\u5728\u63A8\u9001", 0, 0);
    await gitOrThrow(["push", "-q", "origin", ws.branch], ws.opts, token);
    summary.pushed = true;
    summary.historyEntries = docs.entries;
    return summary;
  } finally {
    await ws.cleanup();
  }
}
async function restoreFromRepo({
  profileDir,
  config,
  token,
  applyConfig,
  installBundle,
  dshHome,
  localPlugins,
  currentConfig,
  onProgress
}) {
  onProgress?.("\u6B63\u5728\u8FDE\u63A5\u4ED3\u5E93", 0, 0);
  const ws = await prepareWorkspace(config.repoUrl, config.branch, token);
  try {
    return await restoreBackup({
      profileDir,
      destDir: ws.dir,
      config,
      token,
      applyConfig,
      installBundle,
      dshHome,
      localPlugins,
      currentConfig,
      onProgress
    });
  } finally {
    await ws.cleanup();
  }
}

// plugins/dsh-combo-kit/features/git-sync/lib/snapshots.js
import { copyFileSync as copyFileSync2, existsSync as existsSync6, mkdirSync as mkdirSync2, readdirSync as readdirSync4, rmSync as rmSync3, statSync as statSync3 } from "node:fs";
import { join as join6 } from "node:path";
function snapshotDir(profileDir) {
  return join6(profileDir, ".plugin-sync-snapshots");
}
function listSnapshots(profileDir) {
  const root = snapshotDir(profileDir);
  if (!existsSync6(root)) return [];
  return readdirSync4(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort().reverse();
}
function createSnapshot(profileDir, keep = 10) {
  const name2 = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
  const target = join6(snapshotDir(profileDir), name2);
  mkdirSync2(target, { recursive: true });
  const saved = [];
  const copyIfExists = (source, label) => {
    if (!existsSync6(source) || !statSync3(source).isFile()) return;
    copyFileSync2(source, join6(target, label));
    saved.push(label);
  };
  const dshHome = resolveDshHome();
  if (dshHome) copyIfExists(join6(dshHome, "settings.yaml"), "settings.yaml");
  if (existsSync6(profileDir)) {
    for (const entry of readdirSync4(profileDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".config.json")) {
        copyIfExists(join6(profileDir, entry.name), entry.name);
      }
    }
  }
  copyIfExists(statePath(profileDir), ".plugin-sync-state.json");
  const root = snapshotDir(profileDir);
  const dirs = readdirSync4(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort().reverse();
  for (const old of dirs.slice(Math.max(1, keep))) {
    rmSync3(join6(root, old), { recursive: true, force: true });
  }
  return { name: name2, path: target, files: saved };
}

// plugins/dsh-combo-kit/features/git-sync/lib/service.js
function configEditorFor(ctx, entryHint) {
  const entry = ctx.fiber?.entry ?? entryHint;
  let editor;
  try {
    editor = ctx.get("configEditor");
  } catch {
    editor = void 0;
  }
  if (entry === void 0 || editor === void 0) {
    throw new Error("configuration editor is unavailable in this profile");
  }
  return { entry, editor };
}
function safeError(error, token) {
  const message = error instanceof Error ? error.message : String(error);
  return token ? message.split(token).join("[redacted]").slice(0, 600) : message.slice(0, 600);
}
function folderStats(root, filesOnly = false) {
  const stat = { files: 0, bytes: 0 };
  if (!root || !existsSync7(root)) return stat;
  const walk = (dir) => {
    for (const entry of readdirSync5(dir, { withFileTypes: true })) {
      const full = join7(dir, entry.name);
      if (entry.isDirectory()) {
        if (filesOnly || entry.name === "node_modules" || entry.name === ".git" || entry.name === ".sessions-trash") continue;
        walk(full);
      } else if (entry.isFile() && entry.name !== "session.lock" && !entry.name.includes(".conflict-")) {
        try {
          stat.files++;
          stat.bytes += statSync4(full).size;
        } catch {
        }
      }
    }
  };
  walk(root);
  return stat;
}
function formatRunMessage(result) {
  if (!result) return "";
  const parts = [];
  if (Array.isArray(result.plugins) && result.plugins.length && "ok" in result.plugins[0]) {
    const installed = result.installedPlugins ?? result.plugins.filter((p) => p.ok && !p.skipped).length;
    const skipped = result.skippedPlugins ?? result.plugins.filter((p) => p.skipped).length;
    const failed = result.plugins.filter((p) => !p.ok);
    parts.push(`\u65B0\u88C5 ${installed} \u4E2A\u63D2\u4EF6\uFF0C\u8DF3\u8FC7 ${skipped} \u4E2A\u5DF2\u6709\u7248\u672C`);
    if (result.restoredSettings) parts.push("\u5DF2\u66F4\u65B0\u8BBE\u7F6E");
    if (result.restoredConfigFiles?.length) parts.push(`\u5DF2\u66F4\u65B0 ${result.restoredConfigFiles.length} \u4E2A\u914D\u7F6E\u6587\u4EF6`);
    if (result.restoredSessions) parts.push(`\u5DF2\u66F4\u65B0 ${result.restoredSessions} \u4E2A\u4F1A\u8BDD\u6587\u4EF6`);
    if (failed.length) parts.push("\u5931\u8D25\uFF1A" + failed.map((p) => `${p.name}: ${p.error}`).join("\uFF1B"));
  } else {
    parts.push(result.changed ? result.pushed ? "\u5DF2\u63A8\u9001" : "\u5DF2\u63D0\u4EA4" : "\u65E0\u53D8\u66F4");
    parts.push(`${result.files ?? 0} \u4E2A\u6587\u4EF6 / ${result.plugins ?? 0} \u4E2A\u63D2\u4EF6`);
    if (result.warnings?.length) parts.push("\u8B66\u544A\uFF1A" + result.warnings.join("\uFF1B"));
  }
  return parts.join("\uFF1B");
}
function createService(ctx, { profileDir, configRef, getToken: getToken2, setToken: setToken2, dshHome, entryHint }) {
  const readState = () => loadState(profileDir);
  const progress = { active: false, phase: "", current: 0, total: 0, startedAt: 0 };
  const setProgress = (phase, current = 0, total = 0, active = true) => {
    Object.assign(progress, { active, phase, current, total, startedAt: progress.startedAt || Date.now() });
  };
  const finishProgress = () => {
    Object.assign(progress, { active: false, phase: "", current: 0, total: 0, startedAt: 0 });
  };
  const recordRun = (result) => {
    const state = readState();
    saveState(profileDir, {
      ...state,
      lastRunAt: (/* @__PURE__ */ new Date()).toISOString(),
      lastResult: result,
      lastError: result?.ok === false ? result.error || "sync failed" : "",
      lastMessage: `${(/* @__PURE__ */ new Date()).toLocaleString()} ${formatRunMessage(result)}`
    });
  };
  const checkRepo = async (config, token, force = false, requireToken = true) => {
    if (!config.repoUrl) throw new Error("repoUrl is not configured");
    if (requireToken && !token) throw new Error("git token is not configured");
    if (!token) return { ok: true, pending: true };
    if (readState().privateConfirmedFor === config.repoUrl) return { ok: true, confirmed: true };
    const result = await verifyPrivateRepo(config.repoUrl, token);
    if (result.ok) return result;
    if (result.isPublic) {
      throw Object.assign(new Error("public repository rejected"), { code: "public_repository" });
    }
    if (force) {
      const state = readState();
      saveState(profileDir, { ...state, privateConfirmedFor: config.repoUrl });
      return { ok: true, confirmed: true };
    }
    throw Object.assign(new Error(result.error), { code: "private_confirmation_required" });
  };
  const sizes = () => {
    const config = configRef.current;
    const settings = { files: 0, bytes: 0 };
    const settingsFile = settingsSourceName(dshHome);
    if (settingsFile) {
      settings.files = 1;
      settings.bytes = statSync4(join7(dshHome, settingsFile)).size;
    }
    const discovered = discoverPlugins(profileDir, config);
    const configs = folderStats(profileDir, true);
    const manifestBytes = Buffer.byteLength(JSON.stringify({
      version: 2,
      config: publicConfig(config),
      settingsFile,
      plugins: discovered.map(({ name: name2, spec, version }) => ({ name: name2, spec, version }))
    }), "utf8");
    const plugins = {
      files: discovered.length + configs.files,
      bytes: configs.bytes + manifestBytes
    };
    const sessions = dshHome ? folderStats(join7(dshHome, "sessions")) : { files: 0, bytes: 0 };
    return { settings, plugins, sessions };
  };
  const status = async () => ({
    config: publicConfig(configRef.current),
    tokenConfigured: Boolean(await getToken2(ctx)),
    discoveredPlugins: discoverPlugins(profileDir, configRef.current).map(({ name: name2, version, spec }) => ({ name: name2, version, spec })),
    lastRunAt: readState().lastRunAt || null,
    lastResult: readState().lastResult || null,
    lastError: readState().lastError || "",
    lastMessage: readState().lastMessage || "",
    snapshots: listSnapshots(profileDir).slice(0, 10),
    sizes: sizes()
  });
  const testConnection = async ({ force = false } = {}) => {
    const config = configRef.current;
    const token = await getToken2(ctx);
    const verification = await checkRepo(config, token, force);
    return { ok: true, provider: verification.provider || "confirmed", repoUrl: config.repoUrl };
  };
  const saveSettings = async (patch = {}, { force = false } = {}) => {
    const next = normalizeConfig({ ...configRef.current, ...patch });
    const token = next.repoUrl ? await getToken2(ctx) : "";
    if (next.repoUrl) await checkRepo(next, token, force, false);
    const { entry, editor } = configEditorFor(ctx, entryHint);
    await editor.edit(entry, (current) => ({ ...current && typeof current === "object" ? current : {}, ...next }));
    configRef.current = next;
    return { ok: true, config: publicConfig(next) };
  };
  const setGitToken = async (token) => setToken2(ctx, typeof token === "string" ? token.trim() : "");
  const push = async ({ force = false } = {}) => {
    setProgress("\u6B63\u5728\u6821\u9A8C\u4ED3\u5E93");
    try {
      const config = configRef.current;
      const token = await getToken2(ctx);
      await checkRepo(config, token, force);
      const result = await syncToRepo({
        profileDir,
        config,
        token,
        dshHome,
        onProgress: (phase, current, total) => setProgress(phase, current, total)
      });
      recordRun(result);
      return result;
    } finally {
      finishProgress();
    }
  };
  const pull = async ({ confirm = false, force = false } = {}) => {
    if (!confirm) {
      throw Object.assign(new Error("pull overwrites local settings; pass confirm: true"), { code: "confirmation_required" });
    }
    setProgress("\u6B63\u5728\u6821\u9A8C\u4ED3\u5E93");
    try {
      const config = configRef.current;
      const token = await getToken2(ctx);
      await checkRepo(config, token, force);
      setProgress("\u6B63\u5728\u521B\u5EFA\u672C\u5730\u5FEB\u7167");
      const snapshot = createSnapshot(profileDir, config.snapshotKeep);
      const { entry, editor } = configEditorFor(ctx, entryHint);
      const pluginManager = ctx.get("pluginManager");
      const bundles = pluginManager?.listBundles ? await pluginManager.listBundles() : [];
      const localPlugins = (Array.isArray(bundles) ? bundles : bundles?.entries || []).map((b) => typeof b === "string" ? { name: b } : b);
      const result = await restoreFromRepo({
        profileDir,
        config,
        token,
        dshHome,
        localPlugins,
        currentConfig: config,
        applyConfig: async (incoming) => {
          const restored = publicConfig(incoming);
          await editor.edit(entry, (current) => ({ ...current && typeof current === "object" ? current : {}, ...restored }));
          configRef.current = { ...configRef.current, ...restored };
        },
        installBundle: pluginManager?.installBundle?.bind(pluginManager),
        onProgress: (phase, current, total) => setProgress(phase, current, total)
      });
      recordRun(result);
      return { ...result, snapshot };
    } finally {
      finishProgress();
    }
  };
  const restoreSnapshot = async ({ name: name2, confirm = false }) => {
    if (!confirm) throw Object.assign(new Error("confirm snapshot restore"), { code: "confirmation_required" });
    if (typeof name2 !== "string" || !/^[A-Za-z0-9:.T-]{1,64}$/.test(name2)) {
      throw new Error("invalid snapshot name");
    }
    const dir = join7(snapshotDir(profileDir), name2);
    if (!existsSync7(dir)) throw new Error("snapshot not found");
    const pre = createSnapshot(profileDir, configRef.current.snapshotKeep);
    const restored = [];
    const writeAtomic = (dest, bytes) => {
      const tmp = `${dest}.tmp`;
      writeFileSync4(tmp, bytes);
      renameSync3(tmp, dest);
    };
    const settingsSnap = join7(dir, "settings.yaml");
    if (dshHome && existsSync7(settingsSnap)) {
      mkdirSync3(dshHome, { recursive: true });
      writeAtomic(join7(dshHome, "settings.yaml"), readFileSync5(settingsSnap));
      restored.push("settings.yaml");
    }
    for (const entry of readdirSync5(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".config.json")) {
        writeAtomic(join7(profileDir, entry.name), readFileSync5(join7(dir, entry.name)));
        restored.push(entry.name);
      }
    }
    return { ok: true, snapshot: name2, files: restored, preRestore: pre.name };
  };
  return {
    status,
    saveSettings,
    setGitToken,
    push,
    pull,
    testConnection,
    restoreSnapshot,
    getProgress: () => ({ ...progress }),
    snapshots: () => listSnapshots(profileDir),
    safeError
  };
}

// plugins/dsh-combo-kit/features/git-sync/lib/api.js
function send(res, status, payload) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  res.end(JSON.stringify(payload));
}
function readBody(req) {
  return new Promise((resolve2, reject) => {
    let text = "";
    const limit = 1024 * 1024;
    req.on("data", (chunk) => {
      if (text.length + chunk.length > limit) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      text += chunk.toString("utf8");
    });
    req.on("end", () => {
      if (!text.trim()) return resolve2({});
      try {
        const value = JSON.parse(text);
        resolve2(value && typeof value === "object" ? value : {});
      } catch {
        reject(new Error("invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}
function registerApi(ctx, service, getToken2) {
  const webServer = ctx.get("webServer");
  if (!webServer) return;
  const register = (name2, method, handler) => webServer.register({
    kind: "exact",
    path: `/dsh-git-sync/api/${name2}`,
    handler: async (req, res) => {
      if (req.method !== method) {
        return send(res, 405, { ok: false, error: "method not allowed" });
      }
      try {
        const body = method === "GET" ? {} : await readBody(req);
        const result = await handler(body, req);
        send(res, 200, result);
      } catch (error) {
        const token = await getToken2(ctx).catch(() => "");
        send(res, 400, {
          ok: false,
          code: error?.code || "internal_error",
          error: service.safeError(error, token)
        });
      }
    }
  });
  ctx.effect(() => {
    const disposers = [
      register("status", "GET", () => service.status()),
      register("settings", "PUT", (body) => service.saveSettings(body, { force: Boolean(body.force) })),
      register("token", "POST", (body) => service.setGitToken(body.token ?? "")),
      register("test", "POST", (body) => service.testConnection({ force: Boolean(body.force) })),
      register("push", "POST", (body) => service.push({ force: Boolean(body.force) })),
      register("pull", "POST", (body) => service.pull({ confirm: Boolean(body.confirm), force: Boolean(body.force) })),
      register("snapshots", "GET", () => ({ ok: true, snapshots: service.snapshots() })),
      register("snapshot/restore", "POST", (body) => service.restoreSnapshot({ name: body.name, confirm: Boolean(body.confirm) })),
      register("progress", "GET", () => service.getProgress())
    ];
    return () => disposers.forEach((dispose) => dispose());
  }, "dsh-git-sync: api");
}

// plugins/dsh-combo-kit/features/git-sync/index.js
var name = "dsh-combo-kit-git-sync";
var inject = ["tools"];
function defineTool(name2, description, properties, required, execute) {
  return {
    name: name2,
    description,
    parameters: { type: "object", properties, required, additionalProperties: false },
    output: {
      schema: { type: "object" },
      render(args, value) {
        return [{ type: "text", text: JSON.stringify(value) }];
      }
    },
    execute
  };
}
function apply(ctx, config, entryHint) {
  const profileDir = resolveProfileDir(ctx);
  const dshHome = resolveDshHome();
  if (!profileDir) throw new Error("profile directory cannot be resolved");
  const configRef = { current: normalizeConfig(config) };
  const service = createService(ctx, {
    profileDir,
    configRef,
    getToken,
    setToken,
    dshHome,
    entryHint
  });
  ctx.effect(() => {
    const runOnce = async () => {
      let token = "";
      try {
        const current = configRef.current;
        if (!current.autoSync || !current.repoUrl) return;
        if (!shouldRunEveryDays(loadState(profileDir), current.everyDays)) return;
        token = await getToken(ctx);
        if (!token) return;
        const result = await service.push();
        if (!result.ok) throw new Error(result.error || "sync failed");
      } catch (error) {
        const state = loadState(profileDir);
        const message = service.safeError(error, token);
        saveState(profileDir, { ...state, lastError: message, lastMessage: `${(/* @__PURE__ */ new Date()).toLocaleString()} \u540C\u6B65\u5931\u8D25\uFF1A${message}` });
      }
    };
    return startRepeatingChecks(runOnce, () => checkIntervalMs(configRef.current.everyDays), { firstDelayMs: 5e3 });
  }, "dsh-git-sync: periodic auto sync");
  registerApi(ctx, service, getToken);
  ctx.effect(() => {
    const register = (tool) => ctx.tools.register(tool);
    register(defineTool(
      "plugin_sync_status",
      "Report sync settings, token presence, last result, and local snapshots.",
      {},
      [],
      () => service.status()
    ));
    register(defineTool(
      "plugin_sync_configure",
      "Update sync settings and persist them in the profile.",
      {
        repoUrl: { type: "string", description: "HTTPS URL of a private Git repository" },
        autoSync: { type: "boolean", description: "Enable automatic sync when the interval has elapsed on DSH launch" },
        everyDays: { type: "integer", description: "Automatic sync interval in days, 1 to 30" },
        syncSettings: { type: "boolean", description: "Sync entire settings.yaml" },
        syncPluginConfigs: { type: "boolean", description: "Sync plugin manifests and standalone config files" },
        syncSessions: { type: "boolean", description: "Sync session logs grouped by project folder" },
        force: { type: "boolean", description: "Confirm the repository is private when it cannot be verified" }
      },
      [],
      (args) => service.saveSettings(args && typeof args === "object" ? args : {})
    ));
    register(defineTool(
      "plugin_sync_set_token",
      "Store or remove the Git access token in DSH local credentials. Call only when the user explicitly provides a token; omit token to remove it. The token is never returned.",
      { token: { type: "string", description: "Personal access token with private repository write access; omit to delete" } },
      [],
      (args) => service.setGitToken(args?.token ?? "")
    ));
    register(defineTool(
      "plugin_sync_now",
      "Push local DSH settings and installed plugins to the repository once.",
      { force: { type: "boolean", description: "Confirm the repository is private when it cannot be verified" } },
      [],
      (args) => service.push({ force: Boolean(args?.force) })
    ));
    register(defineTool(
      "plugin_sync_restore",
      "Pull from the repository and overwrite local settings and plugin list. Call only on explicit user request; creates a local snapshot first and never overwrites the stored token.",
      {
        confirm: { type: "boolean", description: "Must be true to acknowledge overwriting local settings" },
        force: { type: "boolean", description: "Confirm the repository is private when it cannot be verified" }
      },
      [],
      (args) => service.pull({ confirm: Boolean(args?.confirm), force: Boolean(args?.force) })
    ));
  }, "dsh-git-sync: tools");
}
export {
  apply,
  inject,
  name,
  ConfigError,
  DEFAULT_CONFIG,
  normalizeConfig,
  publicConfig,
  CREDENTIAL_KEY,
  createAskPass,
  getToken,
  setToken,
  registerApi,
  checkIntervalMs,
  shouldRunEveryDays,
  startRepeatingChecks,
  statePath,
  createService,
  collectBackup,
  pluginVersion,
  writeRepoDocs,
  snapshotDir
};
