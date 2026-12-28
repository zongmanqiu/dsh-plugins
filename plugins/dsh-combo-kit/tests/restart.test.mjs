// tests/restart.test.mjs —— dsh-combo-kit Windows 极简重启模块测试（普通 Node，无需 DSH/Electron）。
// 所有派发路径均通过 fake spawn / fake ack，绝不实际重启宿主。
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  name, apply, createRoutes, handleEnvironment, handleRestart, performRestart,
  resetCooldown, waitForAck, detectEnvironment, supportedPlatform, inspectRequest,
  cooldownRemaining, artifactPaths, buildHelperScript as realBuildHelperScript,
  buildHelperSpawn as realBuildHelperSpawn, pruneRestartArtifacts, RESPAWN_ENV_DROP
} from '../restart.js';

const ENV_PATH = '/plugins/dsh-combo-kit/environment';
const RESTART_PATH = '/plugins/dsh-combo-kit/restart';

function makeRes() {
  const state = { status: 0, headers: {}, body: '', ended: false };
  return {
    state,
    writeHead(status, headers = {}) {
      state.status = status;
      Object.assign(state.headers, headers);
      return this;
    },
    end(text) {
      state.body = text === undefined ? '' : String(text);
      state.ended = true;
      return this;
    },
    json() {
      return state.body ? JSON.parse(state.body) : null;
    },
  };
}

function makeReq(overrides = {}) {
  return {
    method: 'POST',
    url: RESTART_PATH,
    headers: { host: '127.0.0.1:16085', origin: 'http://127.0.0.1:16085' },
    socket: { remoteAddress: '127.0.0.1' },
    ...overrides,
  };
}

function makeCtx({ profileContext = { name: 'desktop', dir: '' }, agents = [], jobs = [], connection } = {}) {
  const services = { profileContext, agents: { list: () => agents }, jobs: { list: () => jobs } };
  if (connection) services.connection = connection;
  return { get: (key) => services[key] };
}

/** 默认全部门禁放行的 fake 依赖（不会碰真实进程或文件系统上的 TEMP 产物之外的东西）。 */
function baseDeps(overrides = {}) {
  const events = [];
  const state = { lastDispatchAt: 0 };
  const written = new Map();
  const deps = {
    events,
    state,
    written,
    now: () => 1_700_000_000_000,
    platform: 'win32',
    execPath: 'C:\\dsh\\resources\\app.asar\\dsh\\node.exe',
    ppid: 4321,
    pid: 5678,
    tmpDir: 'C:\\Windows\\Temp',
    profileDir: 'C:\\Users\\user\\.dsh\\profiles\\desktop',
    detectEnvironment: () => 'desktop',
    inspectRequest: () => {
      events.push('guard');
      return { trusted: true, notes: [], detail: { peer: '127.0.0.1' } };
    },
    inspectPlatformAuth: async () => {
      events.push('platformAuth');
      return { enforced: true, available: true, verdict: 'ok' };
    },
    inspectInstallLock: () => {
      events.push('installLock');
      return { locked: false };
    },
    inspectActiveTasks: () => {
      events.push('activeTasks');
      return { available: true, active: false, tasks: 0, jobs: 0 };
    },
    resolveProfileDir: () => deps.profileDir,
    readReceipt: () => null,
    cooldownRemaining,
    receiptStartAt: (r) => Number(r?.atMs) || 0,
    pruneRestartArtifacts: () => {
      events.push('prune');
      return { removed: 0, kept: 0 };
    },
    resolveExe: () => 'C:\\dsh\\DeepSeek Harness.exe',
    isUsableExePath: () => true,
    beginReceipt: () => {
      events.push('beginReceipt');
      return {};
    },
    artifactPaths,
    buildHelperScript: () => '// fake helper script',
    buildHelperSpawn: (execPath, helperPath) => realBuildHelperSpawn(execPath, helperPath),
    spawn: (file, args, options) => {
      events.push('spawn');
      return { pid: 9001, on() {}, unref() {}, file, args, options };
    },
    waitForAck: async () => {
      events.push('ack');
      return true;
    },
    writeFileSync: (path, text) => {
      events.push('writeHelper');
      written.set(path, text);
    },
    appendFileSync: () => {},
    fenceDebugLog: () => {},
    ...overrides,
  };
  return deps;
}

function assertError(res, status, reason) {
  assert.equal(res.state.status, status);
  assert.equal(res.state.headers['content-type'], 'application/json');
  const payload = res.json();
  assert.equal(payload.ok, false);
  assert.equal(payload.reason, reason);
  return payload;
}

test('导出极简动态插件契约：name、apply，且不导出 Config', async () => {
  const mod = await import('../restart.js');
  assert.equal(name, 'dsh-combo-kit-restart');
  assert.equal(mod.name, 'dsh-combo-kit-restart');
  assert.equal(typeof apply, 'function');
  assert.equal('Config' in mod, false);
});

test('apply 只注入 webServer 并注册两条 exact 路由，支持清理', () => {
  let injected = null;
  const registrations = [];
  const disposers = [];
  const ctx = {
    inject(services, fn) {
      assert.deepEqual(services, ['webServer']);
      injected = fn;
    },
  };
  apply(ctx);
  assert.equal(typeof injected, 'function');
  const hostCtx = {
    webServer: {
      register(spec) {
        registrations.push(spec);
        const dispose = () => disposers.push(spec.path);
        return dispose;
      },
    },
    effect(fn) {
      return fn();
    },
  };
  const cleanup = injected(hostCtx);
  assert.equal(registrations.length, 2);
  assert.deepEqual(registrations.map((r) => [r.kind, r.path]), [
    ['exact', ENV_PATH],
    ['exact', RESTART_PATH],
  ]);
  assert.equal(typeof registrations[0].handler, 'function');
  assert.equal(typeof registrations[1].handler, 'function');
  assert.equal(typeof cleanup, 'function');
  cleanup();
  assert.deepEqual(disposers, [ENV_PATH, RESTART_PATH]);
});

test('环境探测路由：desktop/win32 返回 200 与固定 config，非 desktop 不挂按钮', async () => {
  const deps = baseDeps();
  const ctx = makeCtx();
  const res = makeRes();
  await handleEnvironment(makeReq({ method: 'GET', url: ENV_PATH }), res, ctx, deps);
  assert.equal(res.state.status, 200);
  const body = res.json();
  assert.equal(body.ok, true);
  assert.equal(body.environment, 'desktop');
  assert.equal(body.platform, 'win32');
  assert.equal(body.supported, true);
  assert.deepEqual(body.config, { allowRestart: true, confirm: true, platformAuth: true });
  assert.deepEqual(deps.events, []); // 探测口不触发任何动作口门禁或派发

  const nonDesktop = makeRes();
  await handleEnvironment(makeReq({ method: 'GET', url: ENV_PATH }), nonDesktop, ctx,
    baseDeps({ detectEnvironment: () => 'web' }));
  assert.equal(nonDesktop.state.status, 200);
  assert.equal(nonDesktop.json().environment, 'non-desktop');
  assert.equal(nonDesktop.json().supported, false);

  const wrongMethod = makeRes();
  await handleEnvironment(makeReq({ method: 'POST', url: ENV_PATH }), wrongMethod, ctx, deps);
  assertError(wrongMethod, 405, 'method-not-allowed');
  assert.equal(wrongMethod.state.headers.allow, 'GET');
});

test('动作口 method 非 POST 返回 405 JSON 且 allow: POST', async () => {
  for (const method of ['GET', 'PUT', 'DELETE']) {
    const deps = baseDeps();
    const res = makeRes();
    await handleRestart(makeReq({ method }), res, makeCtx(), deps);
    assertError(res, 405, 'method-not-allowed');
    assert.equal(res.state.headers.allow, 'POST');
    assert.deepEqual(deps.events, []);
  }
});

test('门禁顺序固定：environment → platform → guard → platformAuth → installLock → activeTasks → cooldown → dispatch', async () => {
  const stages = [
    { deps: { detectEnvironment: () => 'web' }, status: 403, reason: 'non-desktop', reached: [] },
    { deps: { platform: 'darwin' }, status: 403, reason: 'unsupported-platform', reached: [] },
    { deps: { inspectRequest: (req) => { assert.equal(req.method, 'POST'); return { trusted: false, notes: ['peer-not-loopback'], detail: {} }; } }, status: 403, reason: 'untrusted', reached: ['guard'] },
    { deps: { inspectPlatformAuth: async () => ({ enforced: true, available: true, verdict: 'unauthorized', status: 401 }) }, status: 401, reason: 'unauthorized', reached: ['guard', 'platformAuth'] },
    { deps: { inspectInstallLock: () => ({ locked: true, pid: 1234 }) }, status: 409, reason: 'installing', reached: ['guard', 'platformAuth', 'installLock'] },
    { deps: { inspectActiveTasks: () => ({ available: true, active: true, tasks: 2, jobs: 3 }) }, status: 409, reason: 'busy', reached: ['guard', 'platformAuth', 'installLock', 'activeTasks'] },
    { deps: { state: { lastDispatchAt: 1_699_999_999_000 } }, status: 409, reason: 'cooldown', reached: ['guard', 'platformAuth', 'installLock', 'activeTasks'] },
  ];
  for (const stage of stages) {
    const events = [];
    const deps = baseDeps({ ...stage.deps, events });
    // 统一 spy 各门禁，覆盖的 fake 函数也被记录，保证顺序断言与实现无关
    for (const [key, label] of [
      ['inspectRequest', 'guard'],
      ['inspectPlatformAuth', 'platformAuth'],
      ['inspectInstallLock', 'installLock'],
      ['inspectActiveTasks', 'activeTasks'],
    ]) {
      const fn = deps[key];
      deps[key] = (...args) => { events.push(label); return fn(...args); };
    }
    const res = makeRes();
    await handleRestart(makeReq({ url: RESTART_PATH + '?force=1&wait=1&cancel=1' }), res, makeCtx(), deps);
    const payload = assertError(res, stage.status, stage.reason);
    assert.equal(events.includes('spawn'), false, '失败门禁绝不能派发');
    if (stage.reason === 'installing') {
      assert.equal(payload.forceable, false);
      assert.equal(payload.pid, 1234);
    }
    if (stage.reason === 'busy') {
      assert.equal(payload.tasks, 2);
      assert.equal(payload.jobs, 3);
    }
    if (stage.reason === 'cooldown') assert.ok(payload.retryAfterMs > 0);
    // 事件序列必须在允许门禁处截断，且顺序严格一致
    assert.deepEqual(events, stage.reached, `门禁顺序: ${stage.reason}`);
  }
});

test('环境探测复用真实 detectEnvironment 判定，并映射为 desktop/non-desktop', async () => {
  const desktopCtx = makeCtx({ profileContext: { name: 'desktop', dir: '' } });
  assert.equal(detectEnvironment(desktopCtx), 'desktop');
  const webCtx = makeCtx({ profileContext: { name: 'web', dir: '' } });
  assert.equal(detectEnvironment(webCtx), 'web');
  const thirdPartyCtx = { get: (k) => (k === 'desktopProfiles' ? { name: 'third-party' } : undefined) };
  assert.equal(detectEnvironment(thirdPartyCtx), 'desktop');

  const deps = baseDeps({ detectEnvironment: (ctx) => (detectEnvironment(ctx) === 'desktop' ? 'desktop' : 'web') });
  const body = makeRes();
  await handleEnvironment(makeReq({ method: 'GET', url: ENV_PATH }), body, webCtx, deps);
  assert.equal(body.json().environment, 'non-desktop');
});

test('平台鉴权固定开启：401/403 按原语义返回，其他门禁不先行', async () => {
  const unauthorized = baseDeps({
    inspectPlatformAuth: async () => ({ enforced: true, available: true, verdict: 'unauthorized', status: 401 }),
  });
  const res1 = makeRes();
  await handleRestart(makeReq(), res1, makeCtx(), unauthorized);
  const p1 = assertError(res1, 401, 'unauthorized');
  assert.equal(p1.platformStatus, 401);
  assert.ok(p1.hint);
  assert.ok(!unauthorized.events.includes('installLock'));

  const forbidden = baseDeps({
    inspectPlatformAuth: async () => ({ enforced: true, available: true, verdict: 'forbidden', status: 403 }),
  });
  const res2 = makeRes();
  await handleRestart(makeReq(), res2, makeCtx(), forbidden);
  assertError(res2, 403, 'forbidden');
  assert.ok(!forbidden.events.includes('installLock'));
});

test('安装锁不可 force：409 installing，forceable:false，?force=1 无效', async () => {
  const deps = baseDeps({
    inspectInstallLock: () => ({ locked: true, pid: 4242 }),
  });
  const res = makeRes();
  await handleRestart(makeReq({ url: RESTART_PATH + '?force=1' }), res, makeCtx(), deps);
  const payload = assertError(res, 409, 'installing');
  assert.equal(payload.forceable, false);
  assert.equal(payload.pid, 4242);
  assert.ok(!deps.events.includes('spawn'));
});

test('活跃任务 409 busy 可带 tasks/jobs，但不提供 wait/cancel/force', async () => {
  const deps = baseDeps({
    inspectActiveTasks: () => ({ available: true, active: true, tasks: 1, jobs: 2 }),
  });
  const res = makeRes();
  await handleRestart(makeReq({ url: RESTART_PATH + '?wait=1&force=1' }), res, makeCtx(), deps);
  const payload = assertError(res, 409, 'busy');
  assert.equal(payload.tasks, 1);
  assert.equal(payload.jobs, 2);
  assert.ok(!deps.events.includes('spawn'));
});

test('冷却使用内存派发时间与回执 atMs 中较晚者，不占冷却的失败可立刻重试', async () => {
  const now = 1_700_000_000_000;
  const deps = baseDeps({ now: () => now, state: { lastDispatchAt: now - 1000 } });
  const res = makeRes();
  await handleRestart(makeReq(), res, makeCtx(), deps);
  const payload = assertError(res, 409, 'cooldown');
  assert.equal(payload.retryAfterMs, 4000);

  const receiptDeps = baseDeps({
    now: () => now,
    state: { lastDispatchAt: 0 },
    readReceipt: () => ({ atMs: now - 500 }),
  });
  const res2 = makeRes();
  await handleRestart(makeReq(), res2, makeCtx(), receiptDeps);
  assert.equal(assertError(res2, 409, 'cooldown').retryAfterMs, 4500);

  // 可执行文件不可用属于前置失败，不写 lastDispatchAt
  const failDeps = baseDeps({ isUsableExePath: () => false });
  const res3 = makeRes();
  await handleRestart(makeReq(), res3, makeCtx(), failDeps);
  assertError(res3, 500, 'exe-not-found');
  assert.equal(failDeps.state.lastDispatchAt, 0);
  const res4 = makeRes();
  await handleRestart(makeReq(), res4, makeCtx(), { ...failDeps, isUsableExePath: () => true });
  assert.equal(res4.state.status, 202);
});

test('成功派发路径：202 JSON，写入 win32 helper、detached spawn、等 ack，绝不实际重启', async () => {
  let helperOptions = null;
  let spawnCall = null;
  const deps = baseDeps({
    buildHelperScript: (options) => {
      helperOptions = options;
      return '// fake helper script';
    },
    spawn: (file, args, options) => {
      spawnCall = { file, args, options };
      return { pid: 9001, on() {}, unref() {} };
    },
  });
  const res = makeRes();
  await handleRestart(makeReq(), res, makeCtx(), deps);
  assert.equal(res.state.status, 202);
  const payload = res.json();
  assert.equal(payload.ok, true);
  assert.match(payload.stamp, /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}$/);
  assert.equal(typeof payload.helperPid, 'number');
  assert.equal(deps.events.at(-1), 'ack');
  assert.ok(spawnCall, '应通过 detached spawn 派发助手');
  assert.ok(deps.events.includes('beginReceipt'));

  assert.equal(helperOptions.platform, 'win32');
  assert.equal(helperOptions.action, 'restart');
  assert.equal(helperOptions.mainPid, 4321);
  assert.equal(helperOptions.hostPid, 5678);
  assert.equal(helperOptions.stamp, payload.stamp);
  assert.equal(spawnCall.options.detached, true);
  assert.equal(spawnCall.options.env.ELECTRON_RUN_AS_NODE, '1');

  const helperPath = join(deps.tmpDir, `dsh-restart-now-helper-${payload.stamp}.cjs`);
  const script = deps.written.get(helperPath);
  assert.ok(script, 'helper 脚本应写入 TEMP');
  assert.equal(script, '// fake helper script');
  assert.ok(deps.state.lastDispatchAt > 0);
});

test('真实 buildHelperScript / buildHelperSpawn 生成 win32 助手与清理环境', () => {
  const script = realBuildHelperScript({
    platform: 'win32',
    exe: 'C:\\dsh\\DeepSeek Harness.exe',
    mainPid: 1234,
    hostPid: 5678,
    errLog: 'C:\\Temp\\err.log',
    ack: 'C:\\Temp\\ack',
    receipt: 'C:\\Users\\user\\.dsh\\profiles\\desktop\\restart-now.last.json',
    action: 'restart',
    stamp: '2026-12-28T23-00-00',
  });
  assert.ok(script.includes("execFileSync('taskkill', ['/PID', String(pid), '/F']"), '只杀主进程（taskkill /F，不带 /T）');
  assert.ok(!script.includes("'/T'"), '不能带 /T 连坐宿主');
  assert.ok(script.includes('fs.writeFileSync(ACK'), '助手先写 ack');
  assert.ok(script.includes('ENV_DROP'));
  for (const key of RESPAWN_ENV_DROP) assert.ok(script.includes(key));
  assert.ok(script.includes('identitySnapshot'), '保留身份核验');
  const spawn = realBuildHelperSpawn('C:\\dsh\\node.exe', 'C:\\Temp\\helper.cjs', { DSH_SESSION_ID: 'old' });
  assert.equal(spawn.file, 'C:\\dsh\\node.exe');
  assert.equal(spawn.options.detached, true);
  assert.equal(spawn.options.env.ELECTRON_RUN_AS_NODE, '1');
});

test('ack 超时/错误路径返回 500，不误报成功', async () => {
  const deps = baseDeps({ waitForAck: async () => false });
  const res = makeRes();
  await handleRestart(makeReq(), res, makeCtx(), deps);
  const payload = assertError(res, 500, 'helper-not-responding');
  assert.ok(payload.errLog);
  assert.equal(payload.helperPid, 9001);
});

test('ppid 无效时 fail-fast 500 no-main-process，不 spawn', async () => {
  const deps = baseDeps({ ppid: 1 });
  const res = makeRes();
  await handleRestart(makeReq(), res, makeCtx(), deps);
  assertError(res, 500, 'no-main-process');
  assert.ok(!deps.events.includes('spawn'));
});

test('performRestart 与 waitForAck 可被单独注入测试', async () => {
  const deps = baseDeps();
  const result = await performRestart(makeCtx(), { deps });
  assert.equal(result.ok, true);
  assert.equal(result.status, 202);
  let polls = 0;
  const acked = await waitForAck('any.ack', 200, {
    exists: () => ++polls >= 2,
    sleep: async () => {},
  });
  assert.equal(acked, true);
  assert.equal(polls, 2);
});

test('复用纯函数承诺：supportedPlatform 仅 win32、guard 回环围栏、prune 只删自己的产物', () => {
  assert.equal(supportedPlatform('win32'), true);
  assert.equal(supportedPlatform('darwin'), false);
  assert.equal(supportedPlatform('linux'), false);
  assert.equal(inspectRequest(makeReq()).trusted, true);
  assert.equal(inspectRequest(makeReq({ socket: { remoteAddress: '10.0.0.1' } })).trusted, false);
  assert.equal(inspectRequest(makeReq({ headers: { host: 'evil.example' } })).trusted, false);
  assert.equal(cooldownRemaining(1000, 3000), 3000);
  assert.equal(cooldownRemaining(0, 3000), 0);
  resetCooldown();
});

test('pruneRestartArtifacts 只清理自己的旧产物组，不碰其他文件', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-combo-kit-restart-test-'));
  try {
    for (const name of [
      'dsh-restart-now-helper-2026-01-01T00-00-00.cjs',
      'dsh-restart-now-helper-2026-01-01T00-00-00.ack',
      'dsh-restart-now-2026-01-02T00-00-00.err.log',
      'unrelated-file.txt',
    ]) writeFileSync(join(dir, name), 'x');
    const result = pruneRestartArtifacts(dir, 1);
    assert.equal(result.removed, 2);
    assert.equal(result.kept, 1);
    assert.deepEqual(readdirSync(dir).sort(), [
      'dsh-restart-now-2026-01-02T00-00-00.err.log',
      'unrelated-file.txt',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createRoutes 注册的两条 handler 共用注入依赖，不覆盖 webServer 默认鉴权', async () => {
  const deps = baseDeps();
  const specs = [];
  const host = { webServer: { register: (spec) => { specs.push(spec); return () => {}; } } };
  const dispose = createRoutes(host, makeCtx(), deps);
  assert.equal(specs.length, 2);
  assert.deepEqual(specs.map((s) => s.path), [ENV_PATH, RESTART_PATH]);
  assert.equal(specs[0].auth, undefined);
  assert.equal(specs[1].auth, undefined);

  const envRes = makeRes();
  await specs[0].handler(makeReq({ method: 'GET', url: ENV_PATH }), envRes);
  assert.equal(envRes.state.status, 200);
  const restartRes = makeRes();
  await specs[1].handler(makeReq(), restartRes);
  assert.equal(restartRes.state.status, 202);
  assert.ok(deps.events.includes('ack'));
  assert.equal(typeof dispose, 'function');
  dispose();
});

test('平台鉴权强制 enforced:true，rejected 按平台状态码返回', async () => {
  let seenOptions = null;
  const deps = baseDeps({
    inspectPlatformAuth: async (c, req, options) => {
      seenOptions = options;
      return { enforced: true, available: true, verdict: 'rejected', status: 503 };
    },
  });
  const res = makeRes();
  await handleRestart(makeReq(), res, makeCtx(), deps);
  const payload = assertError(res, 503, 'rejected');
  assert.equal(payload.platformStatus, 503);
  assert.deepEqual(seenOptions, { enforced: true });
});

test('helper 写入失败与 spawn 失败均返回 500，不误报 202', async () => {
  const writeFail = baseDeps({ writeFileSync: () => { throw new Error('disk full'); } });
  const res1 = makeRes();
  await handleRestart(makeReq(), res1, makeCtx(), writeFail);
  assertError(res1, 500, 'helper-write-failed');
  assert.ok(!writeFail.events.includes('spawn'));

  const spawnFail = baseDeps({ spawn: () => { throw new Error('spawn blocked'); } });
  const res2 = makeRes();
  await handleRestart(makeReq(), res2, makeCtx(), spawnFail);
  const payload = assertError(res2, 500, 'helper-dispatch-failed');
  assert.ok(payload.errLog);
});
