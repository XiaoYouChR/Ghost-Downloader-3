import assert from "node:assert/strict";
import test, {type TestContext} from "node:test";

import {PAIR_TOKEN_KEY, PROTOCOL_VERSION, RECONNECT_ALARM, SERVER_URL_KEY} from "../src/background/constants";
import {createDesktopBridge} from "../src/background/desktop-bridge";
import type {TaskSummary} from "../src/shared/types";

type SocketListener = (event?: { data?: string }) => void;

class FakeStorageArea {
  readonly data = new Map<string, unknown>();
  writeDelayMs = 0;

  async get(defaults: Record<string, unknown> | string): Promise<Record<string, unknown>> {
    if (typeof defaults === "string") {
      return this.data.has(defaults) ? { [defaults]: structuredClone(this.data.get(defaults)) } : {};
    }
    const out: Record<string, unknown> = { ...defaults };
    for (const key of Object.keys(defaults)) {
      if (this.data.has(key)) {
        out[key] = structuredClone(this.data.get(key));
      }
    }
    return out;
  }

  async set(values: Record<string, unknown>): Promise<void> {
    if (this.writeDelayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, this.writeDelayMs));
    }
    for (const [key, value] of Object.entries(values)) {
      this.data.set(key, structuredClone(value));
    }
  }
}

function parseWebSocketPort(url: string): number {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new DOMException(`Invalid WebSocket URL: ${url}`, "SyntaxError");
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new DOMException(`Invalid WebSocket scheme: ${parsed.protocol}`, "SyntaxError");
  }
  const port = parsed.port ? Number(parsed.port) : (parsed.protocol === "wss:" ? 443 : 80);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new DOMException(`Invalid WebSocket port: ${parsed.port}`, "SyntaxError");
  }
  return port;
}

class FakeClientSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly url: string;
  readonly port: number;
  readyState = FakeClientSocket.CONNECTING;
  private readonly listeners = new Map<string, Set<SocketListener>>();
  private readonly server: FakeBrowserService;
  isAuthenticated = false;
  isSubscribedToTasks = false;

  constructor(url: string, server: FakeBrowserService) {
    this.port = parseWebSocketPort(url);
    this.url = url;
    this.server = server;
    server.accept(this);
  }

  addEventListener(type: string, listener: SocketListener, options?: { signal?: AbortSignal }): void {
    if (options?.signal?.aborted) {
      return;
    }
    const group = this.listeners.get(type) ?? new Set<SocketListener>();
    group.add(listener);
    this.listeners.set(type, group);
    options?.signal?.addEventListener("abort", () => this.removeEventListener(type, listener), { once: true });
  }

  removeEventListener(type: string, listener: SocketListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(raw: string): void {
    if (this.readyState !== FakeClientSocket.OPEN) {
      return;
    }
    const data = JSON.parse(raw) as Record<string, unknown>;
    queueMicrotask(() => this.server.receive(this, data));
  }

  close(): void {
    if (this.readyState === FakeClientSocket.CLOSED) {
      return;
    }
    this.readyState = FakeClientSocket.CLOSED;
    this.server.disconnect(this);
    queueMicrotask(() => this.emit("close"));
  }

  openFromServer(): void {
    if (this.readyState !== FakeClientSocket.CONNECTING) {
      return;
    }
    this.readyState = FakeClientSocket.OPEN;
    this.emit("open");
  }

  failFromServer(): void {
    if (this.readyState === FakeClientSocket.CLOSED) {
      return;
    }
    this.readyState = FakeClientSocket.CLOSED;
    this.emit("error");
    this.emit("close");
  }

  deliver(payload: Record<string, unknown>): void {
    if (this.readyState !== FakeClientSocket.OPEN) {
      return;
    }
    this.emit("message", { data: JSON.stringify(payload) });
  }

  private emit(type: string, event?: { data?: string }): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
    }
  }
}

class FakeBrowserService {
  pairToken = "tok-secret";
  appVersion = "4.6.4";
  protocolVersion = PROTOCOL_VERSION;
  listeningPort: number | null = 14370;
  httpOnlyPorts = new Set<number>();
  hangingPorts = new Set<number>();
  connectDelayMs = 0;
  helloDelayMs = 0;
  shouldReloadOnHelloAck = false;
  shouldHoldCreateTasks = false;
  probeAttempts = 0;
  dialAttempts = 0;
  openedSockets = 0;
  receivedTasks: Array<Record<string, unknown>> = [];
  receivedActions: Array<Record<string, unknown>> = [];
  nextCreateStatus: "created" | "drafted" | "rejected" = "created";
  shouldCloseAfterFirstCreate = false;
  private readonly clients = new Set<FakeClientSocket>();
  private pendingPair: { socket: FakeClientSocket; requestId: string } | null = null;
  private readonly heldCreates: Array<() => void> = [];
  private tasks: TaskSummary[] = [];

  probeHttp(url: string, signal?: AbortSignal): Promise<Response> {
    const port = Number(new URL(url).port);
    this.probeAttempts += 1;
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
      signal?.addEventListener("abort", onAbort, { once: true });
      if (this.hangingPorts.has(port)) {
        return;
      }
      queueMicrotask(() => {
        signal?.removeEventListener("abort", onAbort);
        if (signal?.aborted) {
          return;
        }
        if (this.listeningPort === port) {
          resolve(new Response(null, { status: 426, headers: { upgrade: "websocket" } }));
          return;
        }
        if (this.httpOnlyPorts.has(port)) {
          resolve(new Response("ok", { status: 200 }));
          return;
        }
        reject(new TypeError("Failed to fetch"));
      });
    });
  }

  accept(socket: FakeClientSocket): void {
    this.dialAttempts += 1;
    if (this.hangingPorts.has(socket.port)) {
      return;
    }
    const openOrFail = () => {
      if (socket.readyState !== FakeClientSocket.CONNECTING) {
        return;
      }
      if (this.listeningPort !== socket.port) {
        socket.failFromServer();
        return;
      }
      this.openedSockets += 1;
      this.clients.add(socket);
      socket.openFromServer();
    };
    if (this.connectDelayMs > 0) {
      setTimeout(openOrFail, this.connectDelayMs);
    } else {
      queueMicrotask(openOrFail);
    }
  }

  disconnect(socket: FakeClientSocket): void {
    this.clients.delete(socket);
    if (this.pendingPair?.socket === socket) {
      this.pendingPair = null;
    }
  }

  closeAllClients(): void {
    for (const client of [...this.clients]) {
      client.close();
    }
  }

  approvePair(): void {
    if (!this.pendingPair) {
      throw new Error("No pending pair request");
    }
    const { socket, requestId } = this.pendingPair;
    this.pendingPair = null;
    socket.deliver({
      type: "pair_result",
      requestId,
      ok: true,
      token: this.pairToken,
      message: "配对成功",
    });
  }

  rejectPair(message = "已拒绝配对请求"): void {
    if (!this.pendingPair) {
      throw new Error("No pending pair request");
    }
    const { socket, requestId } = this.pendingPair;
    this.pendingPair = null;
    socket.deliver({
      type: "pair_result",
      requestId,
      ok: false,
      message,
    });
  }

  hasPendingPair(): boolean {
    return this.pendingPair !== null;
  }

  releaseNextHeldCreate(): void {
    this.heldCreates.shift()?.();
  }

  setTasks(tasks: TaskSummary[]): void {
    this.tasks = tasks;
    for (const client of this.clients) {
      if (client.isAuthenticated && client.isSubscribedToTasks) {
        client.deliver({ type: "task_snapshot", tasks });
      }
    }
  }

  sendReload(): void {
    for (const client of this.clients) {
      if (client.isAuthenticated) {
        client.deliver({ type: "reload" });
      }
    }
  }

  receive(socket: FakeClientSocket, data: Record<string, unknown>): void {
    if (!this.clients.has(socket)) {
      return;
    }
    if (data.type === "pair_request") {
      const requestId = String(data.requestId ?? "");
      if (this.pendingPair && this.pendingPair.socket !== socket) {
        socket.deliver({ type: "pair_result", requestId, ok: false, message: "已有配对请求待处理" });
        return;
      }
      this.pendingPair = { socket, requestId };
      return;
    }

    if (data.type === "hello") {
      const replyHello = () => {
        if (!this.clients.has(socket)) {
          return;
        }
        if (data.protocolVersion !== this.protocolVersion) {
          socket.deliver({ type: "error", code: "protocol_mismatch", message: "协议版本不匹配" });
          socket.close();
          return;
        }
        if (data.token !== this.pairToken) {
          socket.deliver({ type: "error", code: "unauthorized", message: "配对令牌无效" });
          socket.close();
          return;
        }
        socket.isAuthenticated = true;
        socket.deliver({
          type: "hello_ack",
          protocolVersion: this.protocolVersion,
          appVersion: this.appVersion,
          capabilities: { taskSnapshots: true, taskActions: ["toggle_pause", "cancel", "remove", "open_file"] },
        });
        if (this.shouldReloadOnHelloAck) {
          queueMicrotask(() => socket.deliver({ type: "reload" }));
        }
      };

      if (this.helloDelayMs > 0) {
        setTimeout(replyHello, this.helloDelayMs);
      } else {
        replyHello();
      }
      return;
    }

    if (!socket.isAuthenticated) {
      socket.deliver({ type: "error", code: "unauthorized", message: "请先完成握手认证" });
      socket.close();
      return;
    }

    if (data.type === "subscribe_tasks") {
      socket.isSubscribedToTasks = true;
      socket.deliver({ type: "task_snapshot", tasks: this.tasks });
      return;
    }

    if (data.type === "create_task") {
      const completeCreate = () => {
        if (!this.clients.has(socket)) {
          return;
        }
        this.receivedTasks.push(data);
        const taskId = `task-${this.receivedTasks.length}`;
        socket.deliver({
          type: "create_task_result",
          requestId: data.requestId,
          status: this.nextCreateStatus,
          ...(this.nextCreateStatus === "rejected" ? { message: "bad url" } : { taskId }),
        });
        if (this.shouldCloseAfterFirstCreate) {
          this.shouldCloseAfterFirstCreate = false;
          this.listeningPort = null;
          socket.close();
        }
      };

      if (this.shouldHoldCreateTasks) {
        this.heldCreates.push(completeCreate);
      } else {
        completeCreate();
      }
      return;
    }

    if (data.type === "task_action") {
      this.receivedActions.push(data);
      socket.deliver({ type: "task_action_result", requestId: data.requestId, ok: true });
    }
  }
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function setupTestEnv(t: TestContext, options: { local?: FakeStorageArea; session?: FakeStorageArea | null } = {}) {
  const prevWebSocket = globalThis.WebSocket;
  const prevFetch = globalThis.fetch;
  const prevChrome = (globalThis as { chrome?: unknown }).chrome;

  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const server = new FakeBrowserService();
  const local = options.local ?? new FakeStorageArea();
  const session = options.session === null ? undefined : (options.session ?? new FakeStorageArea());
  const alarms = new Set<string>();
  let reloadCount = 0;

  class BoundWebSocket extends FakeClientSocket {
    constructor(url: string) {
      super(url, server);
    }
  }

  const fakeChrome = {
    storage: {
      local,
      ...(session ? { session } : {}),
    },
    alarms: {
      create: (name: string) => { alarms.add(name); },
      clear: (name: string) => { alarms.delete(name); },
    },
    management: {
      getSelf: async () => ({ installType: "development" }),
    },
    runtime: {
      getManifest: () => ({ version: "2.4.0" }),
      reload: () => { reloadCount += 1; },
    },
    i18n: {
      getMessage: (key: string) => key,
    },
  };

  Object.assign(globalThis, {
    WebSocket: BoundWebSocket,
    fetch: (input: string | URL | Request, init?: RequestInit) => server.probeHttp(String(input), init?.signal ?? undefined),
    chrome: fakeChrome,
    self: globalThis,
  });

  t.after(() => {
    t.mock.timers.reset();
    Object.assign(globalThis, {
      WebSocket: prevWebSocket,
      fetch: prevFetch,
      chrome: prevChrome,
    });
  });

  return {
    server,
    local,
    session,
    alarms,
    getReloadCount: () => reloadCount,
    async tick(ms: number) {
      t.mock.timers.tick(ms);
      await flushMicrotasks();
    },
  };
}

test("open_connects_on_fallback_port_and_saves_server_url", async (t) => {
  const env = setupTestEnv(t);
  await env.local.set({ [PAIR_TOKEN_KEY]: "tok-secret" });
  env.server.hangingPorts.add(14370);
  env.server.listeningPort = 24370;

  const bridge = createDesktopBridge();
  await bridge.load();
  const openPromise = bridge.open();
  await flushMicrotasks();

  await env.tick(80);
  await openPromise;

  const snap = bridge.buildSnapshot();
  assert.equal(snap.connectionState, "connected");
  assert.equal(snap.desktopVersion, "4.6.4");
  assert.equal(snap.serverUrl, "ws://127.0.0.1:24370");
  assert.equal(env.local.data.get(SERVER_URL_KEY), "ws://127.0.0.1:24370");
});

test("open_holds_fallbacks_when_primary_opens_with_slow_hello_ack", async (t) => {
  const env = setupTestEnv(t);
  await env.local.set({ [PAIR_TOKEN_KEY]: "tok-secret" });
  env.server.helloDelayMs = 150;

  const bridge = createDesktopBridge();
  await bridge.load();
  const openPromise = bridge.open();
  await flushMicrotasks();

  await env.tick(150);
  await openPromise;

  assert.equal(bridge.buildSnapshot().connectionState, "connected");
  assert.equal(env.server.dialAttempts, 1);
});

test("request_pair_upgrades_same_socket_and_coalesces_concurrent_open", async (t) => {
  const env = setupTestEnv(t);
  await env.local.set({ [PAIR_TOKEN_KEY]: "" });
  const bridge = createDesktopBridge();
  await bridge.load();

  const firstPair = bridge.requestPair();
  await flushMicrotasks();
  assert.equal(env.server.hasPendingPair(), true);

  const openDuringPair = bridge.open();
  const duplicatePair = bridge.requestPair();
  await env.tick(100);
  assert.equal(env.server.hasPendingPair(), true);

  env.server.approvePair();
  const [res1, res2] = await Promise.all([firstPair, duplicatePair, openDuringPair]);

  assert.equal(res1.ok, true);
  assert.equal(res2.ok, true);
  assert.equal(env.server.openedSockets, 1);
  assert.equal(bridge.buildSnapshot().connectionState, "connected");
  assert.equal(bridge.buildSnapshot().token, "tok-secret");
  assert.equal(env.local.data.get(PAIR_TOKEN_KEY), "tok-secret");
});

test("request_pair_attaches_session_without_listener_gap_during_slow_storage_write", async (t) => {
  const env = setupTestEnv(t);
  await env.local.set({ [PAIR_TOKEN_KEY]: "" });
  env.local.writeDelayMs = 50;
  env.server.shouldReloadOnHelloAck = true;

  const bridge = createDesktopBridge();
  await bridge.load();
  const pairing = bridge.requestPair();
  await flushMicrotasks();

  env.server.approvePair();
  const res = await pairing;
  assert.equal(res.ok, true);
  assert.equal(bridge.buildSnapshot().connectionState, "connected");
  await flushMicrotasks();
  assert.equal(env.getReloadCount(), 1);
  await env.tick(50);
  assert.equal(env.local.data.get(PAIR_TOKEN_KEY), "tok-secret");
});

test("open_skips_non_websocket_http_server_on_primary_port_and_connects_fallback", async (t) => {
  const env = setupTestEnv(t);
  await env.local.set({ [PAIR_TOKEN_KEY]: "tok-secret" });
  env.server.httpOnlyPorts.add(14370);
  env.server.listeningPort = 24370;

  const bridge = createDesktopBridge();
  await bridge.load();
  await bridge.open();

  assert.equal(bridge.buildSnapshot().connectionState, "connected");
  assert.equal(bridge.buildSnapshot().serverUrl, "ws://127.0.0.1:24370");
  assert.equal(env.server.openedSockets, 1);
});

test("request_pair_fails_fast_without_opening_websocket_when_desktop_ports_hang", async (t) => {
  const env = setupTestEnv(t);
  env.server.listeningPort = null;
  for (const port of [14370, 24370, 34370, 44370, 38370]) {
    env.server.hangingPorts.add(port);
  }

  const bridge = createDesktopBridge();
  await bridge.load();
  const pairing = bridge.requestPair();
  await flushMicrotasks();
  await env.tick(600);

  const result = await pairing;
  assert.equal(result.ok, false);
  assert.equal(env.server.dialAttempts, 0);
  assert.equal(bridge.buildSnapshot().connectionState, "missing_token");
});

test("refresh_skips_websocket_when_offline_and_connects_even_under_throttled_open", async (t) => {
  const env = setupTestEnv(t);
  await env.local.set({ [PAIR_TOKEN_KEY]: "tok-secret" });
  env.server.listeningPort = null;

  const bridge = createDesktopBridge();
  await bridge.load();
  await bridge.refresh();
  await bridge.refresh();
  assert.equal(bridge.buildSnapshot().connectionState, "disconnected");
  assert.equal(env.server.dialAttempts, 0);

  // Even if WebSocket open is delayed up to Chromium's 5s throttle cap, single socket still completes.
  env.server.listeningPort = 14370;
  env.server.connectDelayMs = 4_900;
  const reconnect = bridge.refresh();
  await flushMicrotasks();
  await env.tick(4_900);
  await reconnect;

  assert.equal(bridge.buildSnapshot().connectionState, "connected");
  assert.equal(env.server.dialAttempts, 1);
});

test("open_auto_pairs_once_when_desktop_starts_and_stays_silent_after_rejection", async (t) => {
  const env = setupTestEnv(t);
  env.server.listeningPort = null;

  const bridge1 = createDesktopBridge();
  await bridge1.load();
  await bridge1.open();
  assert.equal(bridge1.buildSnapshot().connectionState, "missing_token");

  env.server.listeningPort = 14370;
  const openAttempt = bridge1.open();
  await flushMicrotasks();
  assert.equal(env.server.hasPendingPair(), true);
  env.server.rejectPair();
  await openAttempt;
  assert.equal(bridge1.buildSnapshot().connectionState, "missing_token");

  const bridge2 = createDesktopBridge();
  await bridge2.load();
  await bridge2.open();
  assert.equal(env.server.hasPendingPair(), false);
  assert.equal(bridge2.buildSnapshot().connectionState, "missing_token");
});

test("request_pair_after_unauthorized_preserves_unauthorized_on_rejection_and_set_token_reconnects", async (t) => {
  const env = setupTestEnv(t);
  await env.local.set({ [PAIR_TOKEN_KEY]: "stale-token" });

  const bridge = createDesktopBridge();
  await bridge.load();
  await bridge.open();
  assert.equal(bridge.buildSnapshot().connectionState, "unauthorized");

  const rePair = bridge.requestPair();
  await flushMicrotasks();
  env.server.rejectPair();
  const pairRes = await rePair;
  assert.equal(pairRes.ok, false);
  assert.equal(bridge.buildSnapshot().connectionState, "unauthorized");

  const setRes = await bridge.setToken("tok-secret");
  assert.equal(setRes.ok, true);
  assert.equal(bridge.buildSnapshot().connectionState, "connected");

  await bridge.setToken("");
  assert.equal(bridge.buildSnapshot().connectionState, "missing_token");
});

test("refresh_and_set_token_and_set_server_url_preempt_inflight_open_and_pair_without_deadlock", async (t) => {
  const env = setupTestEnv(t);
  await env.local.set({ [PAIR_TOKEN_KEY]: "tok-secret" });
  for (const port of [14370, 24370, 34370, 44370, 38370]) {
    env.server.hangingPorts.add(port);
  }

  const bridge = createDesktopBridge();
  await bridge.load();

  // 1. Preempt an in-flight open() with setServerUrl() pointing to a newly listening port.
  const hangingOpen = bridge.open();
  await flushMicrotasks();
  assert.equal(bridge.buildSnapshot().connectionState, "connecting");

  env.server.hangingPorts.delete(24370);
  env.server.listeningPort = 24370;
  const urlRes = await bridge.setServerUrl("ws://127.0.0.1:24370");
  await hangingOpen;

  assert.equal(urlRes.ok, true);
  assert.equal(bridge.buildSnapshot().connectionState, "connected");
  assert.equal(bridge.buildSnapshot().serverUrl, "ws://127.0.0.1:24370");

  // 2. Preempt an in-flight 60s requestPair() by pasting a valid token via setToken().
  await bridge.setToken("");
  const inflightPair = bridge.requestPair();
  await flushMicrotasks();
  assert.equal(env.server.hasPendingPair(), true);

  const tokenRes = await bridge.setToken("tok-secret");
  await inflightPair;

  assert.equal(tokenRes.ok, true);
  assert.equal(bridge.buildSnapshot().connectionState, "connected");
});

test("set_server_url_with_invalid_url_transitions_to_disconnected_without_throwing", async (t) => {
  const env = setupTestEnv(t);
  await env.local.set({ [PAIR_TOKEN_KEY]: "tok-secret" });

  const bridge = createDesktopBridge();
  await bridge.load();
  bridge.setAutoSelectPort(false);
  await flushMicrotasks();

  const badRes = await bridge.setServerUrl("127.0.0.1:14370");
  assert.equal(badRes.ok, true);
  assert.equal(bridge.buildSnapshot().connectionState, "disconnected");
  assert.equal(bridge.buildSnapshot().connectionMessage, "errorConnectionFailed");

  const goodRes = await bridge.setServerUrl("ws://127.0.0.1:14370");
  assert.equal(goodRes.ok, true);
  assert.equal(bridge.buildSnapshot().connectionState, "connected");
});

test("open_with_protocol_mismatch_preserves_error_and_stops_reconnect_and_wake", async (t) => {
  const env = setupTestEnv(t);
  await env.local.set({ [PAIR_TOKEN_KEY]: "tok-secret" });
  env.server.protocolVersion = 999;

  let wakeCount = 0;
  const bridge = createDesktopBridge({
    onWakeRequested: () => {
      wakeCount += 1;
      return true;
    },
  });
  await bridge.load();

  await bridge.request({
    type: "create_task",
    source: "download",
    title: "doc.pdf",
    payload: { url: "https://example.com/doc.pdf" },
  });

  assert.equal(bridge.buildSnapshot().connectionState, "disconnected");
  assert.equal(bridge.buildSnapshot().connectionMessage, "协议版本不匹配");
  assert.equal(bridge.buildSnapshot().pendingTaskCount, 1);
  assert.equal(wakeCount, 0);
  assert.equal(env.alarms.has(RECONNECT_ALARM), false);

  // Opening Popup must preserve the protocol mismatch message rather than wiping it.
  await bridge.open();
  assert.equal(bridge.buildSnapshot().connectionMessage, "协议版本不匹配");
  assert.equal(wakeCount, 0);

  // Once Desktop upgrades to matching protocol, explicit refresh() connects and flushes queue.
  env.server.protocolVersion = PROTOCOL_VERSION;
  await bridge.refresh();
  await flushMicrotasks();
  assert.equal(bridge.buildSnapshot().connectionState, "connected");
  assert.equal(bridge.buildSnapshot().pendingTaskCount, 0);
});

test("open_retries_once_on_unexpected_close_then_stays_idle_when_queue_empty", async (t) => {
  const env = setupTestEnv(t);
  await env.local.set({ [PAIR_TOKEN_KEY]: "tok-secret" });

  const bridge = createDesktopBridge();
  await bridge.load();
  await bridge.open();
  assert.equal(bridge.buildSnapshot().connectionState, "connected");

  env.server.listeningPort = null;
  env.server.closeAllClients();
  await flushMicrotasks();
  assert.equal(bridge.buildSnapshot().connectionState, "disconnected");
  assert.equal(env.alarms.has(RECONNECT_ALARM), false);

  const beforeRetry = env.server.probeAttempts;
  await env.tick(1_500);
  const afterSingleRetry = env.server.probeAttempts;
  assert.equal(afterSingleRetry > beforeRetry, true);

  await env.tick(60_000);
  assert.equal(env.server.probeAttempts, afterSingleRetry);
  assert.equal(env.alarms.has(RECONNECT_ALARM), false);
});

test("request_create_task_while_offline_queues_wakes_popup_and_flushes_on_alarm", async (t) => {
  const env = setupTestEnv(t);
  await env.local.set({ [PAIR_TOKEN_KEY]: "tok-secret" });
  env.server.listeningPort = null;

  let isPopupOpen = false;
  let wakeCount = 0;
  let popupCount = 0;

  const bridge = createDesktopBridge({
    onWakeRequested: () => {
      if (!isPopupOpen) {
        return false;
      }
      wakeCount += 1;
      return true;
    },
    onPopupRequested: () => {
      popupCount += 1;
    },
  });
  await bridge.load();

  const res = await bridge.request({
    type: "create_task",
    source: "download",
    title: "video.mp4",
    payload: { url: "https://example.com/video.mp4" },
  });
  assert.equal(res.ok, true);
  assert.equal(bridge.buildSnapshot().pendingTaskCount, 1);
  assert.equal(popupCount, 1);
  assert.equal(wakeCount, 0);
  assert.equal(env.alarms.has(RECONNECT_ALARM), true);

  isPopupOpen = true;
  await bridge.open();
  assert.equal(wakeCount, 1);

  await env.tick(1_500);
  await env.tick(3_000);
  await env.tick(6_000);
  const attemptsAfterBackoff = env.server.probeAttempts;
  await env.tick(15_000);
  assert.equal(env.server.probeAttempts, attemptsAfterBackoff);

  env.server.listeningPort = 24370;
  bridge.onAlarm({ name: RECONNECT_ALARM } as chrome.alarms.Alarm);
  await flushMicrotasks();
  await env.tick(80);
  await flushMicrotasks();

  assert.equal(bridge.buildSnapshot().connectionState, "connected");
  assert.equal(bridge.buildSnapshot().pendingTaskCount, 0);
  assert.equal(env.server.receivedTasks.length, 1);
  assert.equal(env.alarms.has(RECONNECT_ALARM), false);
});

test("open_skips_wake_when_desktop_is_already_online_with_queued_tasks", async (t) => {
  const env = setupTestEnv(t);
  await env.local.set({ [PAIR_TOKEN_KEY]: "tok-secret" });
  await env.session!.set({
    pendingTasks: [{ type: "create_task", source: "download", title: "queued.zip", payload: { url: "https://ex/q" } }],
  });

  let wakeCount = 0;
  const bridge = createDesktopBridge({
    onWakeRequested: () => {
      wakeCount += 1;
      return true;
    },
  });
  await bridge.load();
  await bridge.open();
  await flushMicrotasks();

  assert.equal(bridge.buildSnapshot().connectionState, "connected");
  assert.equal(bridge.buildSnapshot().pendingTaskCount, 0);
  assert.equal(wakeCount, 0);
});

test("request_drafted_task_defers_popup_until_confirmed_and_runs_open_when_done", async (t) => {
  const env = setupTestEnv(t);
  await env.local.set({ [PAIR_TOKEN_KEY]: "tok-secret" });
  env.server.nextCreateStatus = "drafted";

  let popupCount = 0;
  const bridge = createDesktopBridge({
    onPopupRequested: () => { popupCount += 1; },
  });
  await bridge.load();
  await bridge.open();

  const created = await bridge.request({
    type: "create_task",
    source: "resource",
    title: "clip.mp4",
    payload: { url: "https://example.com/clip.mp4" },
  });
  assert.equal(created.ok, true);
  assert.equal(popupCount, 0);

  bridge.toggleOpenWhenDone(created.taskId!);

  const baseTask: TaskSummary = {
    taskId: created.taskId!,
    name: "clip.mp4",
    status: "running",
    progress: 0.5,
    receivedBytes: 50,
    fileSize: 100,
    speed: 10,
    createdAt: 1,
    canPause: true,
    canOpenFile: false,
    canOpenFolder: true,
    shouldOpenWhenDone: false,
    fileExt: "mp4",
    packName: "http",
  };

  env.server.setTasks([baseTask]);
  await flushMicrotasks();
  assert.equal(popupCount, 1);
  assert.equal(bridge.buildSnapshot().tasks[0].shouldOpenWhenDone, true);

  env.server.setTasks([{ ...baseTask, status: "completed", progress: 1, canOpenFile: true }]);
  await flushMicrotasks();
  assert.equal(env.server.receivedActions.length, 1);
  assert.equal(env.server.receivedActions[0].action, "open_file");
});

test("request_preserves_fifo_order_across_mid_flush_arrivals_disconnects_and_reload", async (t) => {
  const env = setupTestEnv(t);
  await env.local.set({ [PAIR_TOKEN_KEY]: "tok-secret" });
  env.server.listeningPort = null;

  const bridge = createDesktopBridge();
  await bridge.load();

  await bridge.request({ type: "create_task", source: "download", title: "first.bin", payload: { url: "https://ex/1" } });
  await bridge.request({ type: "create_task", source: "download", title: "second.bin", payload: { url: "https://ex/2" } });
  assert.equal(bridge.buildSnapshot().pendingTaskCount, 2);

  // Desktop starts, holds create_task reply while third.bin arrives concurrently -> must stay in session storage and FIFO.
  env.server.listeningPort = 14370;
  env.server.shouldHoldCreateTasks = true;
  await bridge.open();
  await flushMicrotasks();

  // Neither task has been confirmed yet; session storage still holds both if SW reloads right now.
  assert.equal((env.session!.data.get("pendingTasks") as unknown[]).length, 2);

  const thirdRequest = bridge.request({
    type: "create_task",
    source: "download",
    title: "third.bin",
    payload: { url: "https://ex/3" },
  });
  await flushMicrotasks();
  assert.equal(bridge.buildSnapshot().pendingTaskCount, 3);

  // Release first.bin and immediately crash Desktop before second.bin is sent.
  env.server.shouldHoldCreateTasks = false;
  env.server.shouldCloseAfterFirstCreate = true;
  env.server.releaseNextHeldCreate();
  await thirdRequest;
  await flushMicrotasks();

  assert.deepEqual(env.server.receivedTasks.map((task) => task.title), ["first.bin"]);
  assert.equal(bridge.buildSnapshot().pendingTaskCount, 2);

  // Desktop restarts; remaining tasks flush in exact FIFO order [second.bin, third.bin].
  env.server.listeningPort = 14370;
  await bridge.open();
  await flushMicrotasks();

  assert.deepEqual(
    env.server.receivedTasks.map((task) => task.title),
    ["first.bin", "second.bin", "third.bin"],
  );
  assert.equal(bridge.buildSnapshot().pendingTaskCount, 0);
});
