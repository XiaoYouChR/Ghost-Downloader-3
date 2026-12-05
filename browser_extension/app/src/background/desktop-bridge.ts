import type {CommandResult, DesktopConnectionState, TaskAction, TaskSummary} from "../shared/types";
import {
  CANDIDATE_PORTS, DEFAULT_SERVER_URL, PAIR_TOKEN_KEY, PROTOCOL_VERSION,
  RECONNECT_ALARM, SERVER_URL_KEY, SHOULD_AUTO_SELECT_PORT_KEY,
} from "./constants";
import {loadLocalState, loadSessionState, saveLocalState, saveSessionState} from "./chrome-helpers";

export type CreateTaskRequest = {
  type: "create_task";
  source: "download" | "resource" | "resource_merge" | "page_media";
  title: string;
  draft?: boolean;
  requestId?: string;
  payload: Record<string, unknown>;
};

export type TaskActionRequest = {
  type: "task_action";
  taskId: string;
  action: Exclude<TaskAction, "open_when_done">;
  requestId?: string;
};

export type DesktopRequest = CreateTaskRequest | TaskActionRequest;

type DesktopBridgeSnapshot = {
  connectionState: DesktopConnectionState;
  connectionMessage: string;
  desktopVersion: string;
  token: string;
  serverUrl: string;
  tasks: TaskSummary[];
  pendingTaskCount: number;
};

type DesktopBridgeOptions = {
  onStateChanged?: (snapshot: DesktopBridgeSnapshot) => void;
  onWakeRequested?: () => boolean;
  onPopupRequested?: () => void;
};

type SocketResult = CommandResult & { isDrafted?: boolean };
type IdleBlock = "unauthorized" | "rejected";

type DialingPhase = {
  kind: "dialing";
  mode: "hello" | "pair";
  isAuthenticating: boolean;
  done: Promise<CommandResult>;
  close: () => void;
};

type ConnectedSession = {
  kind: "connected";
  socket: WebSocket;
  version: string;
  tasks: TaskSummary[];
  pendingRequests: Map<string, (result: SocketResult) => void>;
  isFlushing: boolean;
};

type Phase = { kind: "idle"; block?: IdleBlock } | DialingPhase | ConnectedSession;

const PAIRING_TIMEOUT_MS = 60_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 12_000;
const PAGE_MEDIA_REQUEST_TIMEOUT_MS = 120_000;
const HAPPY_EYEBALLS_DELAY_MS = 80;
const PROBE_TIMEOUT_MS = 600;
// Chromium's per-process WebSocket throttler delays handshakes up to 5s after repeated failures;
// closing earlier counts as another failure and traps subsequent retries until browser restart.
const CONNECT_TIMEOUT_MS = 6_500;
const HANDSHAKE_TIMEOUT_MS = 3_000;
const FAST_RETRY_DELAYS_MS = [1_500, 3_000, 6_000];
const WAKE_COOLDOWN_MS = 3_000;
const PENDING_TASKS_KEY = "pendingTasks";
const AUTO_PAIR_ATTEMPTED_KEY = "hasAttemptedAutoPair";

function parseJson(raw: unknown): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(String(raw ?? ""));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function isLoopbackUrl(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
  } catch {
    return false;
  }
}

function toLoopbackCandidates(primaryUrl: string, shouldAutoSelect: boolean): string[] {
  try {
    const parsed = new URL(primaryUrl);
    if (parsed.protocol !== "ws:" || (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost")) {
      return [];
    }
    if (!shouldAutoSelect) {
      return [primaryUrl];
    }
    const primaryPort = Number(parsed.port);
    const suffix = `${parsed.pathname === "/" && !primaryUrl.endsWith("/") ? "" : parsed.pathname}${parsed.search}`;
    return [
      primaryUrl,
      ...CANDIDATE_PORTS
        .filter((port) => port !== primaryPort)
        .map((port) => `${parsed.protocol}//${parsed.hostname}:${port}${suffix}`),
    ];
  } catch {
    return [];
  }
}

// Probe loopback ports via no-cors HTTP before opening WebSocket so offline
// retries never trigger Chromium's per-process WebSocket throttler.
function probeLoopbackUrl(urls: string[], signal: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    const controller = new AbortController();
    const [primary, ...fallbacks] = urls;
    let remaining = urls.length;
    let headStartTimer = 0;

    function done(found: string | null): void {
      if (remaining < 0) {
        return;
      }
      remaining = -1;
      self.clearTimeout(headStartTimer);
      self.clearTimeout(timeoutId);
      signal.removeEventListener("abort", onCancel);
      controller.abort();
      resolve(found);
    }

    const onCancel = () => done(null);

    function startFallbacks(): void {
      self.clearTimeout(headStartTimer);
      for (const url of fallbacks.splice(0)) {
        probeOne(url);
      }
    }

    function probeOne(url: string, isPrimary = false): void {
      void fetch(url.replace(/^ws:/i, "http:"), { mode: "no-cors", cache: "no-store", signal: controller.signal }).then(
        () => done(url),
        () => {
          if (isPrimary) {
            startFallbacks();
          }
          if (--remaining === 0) {
            done(null);
          }
        },
      );
    }

    const timeoutId = self.setTimeout(onCancel, PROBE_TIMEOUT_MS);
    signal.addEventListener("abort", onCancel, { once: true });
    if (fallbacks.length > 0) {
      headStartTimer = self.setTimeout(startFallbacks, HAPPY_EYEBALLS_DELAY_MS);
    }
    probeOne(primary, true);
  });
}

export function createDesktopBridge(options: DesktopBridgeOptions = {}) {
  let phase: Phase = { kind: "idle" };
  let connectionMessage = "";

  let pairToken = "";
  let serverUrl = DEFAULT_SERVER_URL;
  let shouldAutoSelectPort = true;
  let hasAttemptedAutoPair = false;
  let installType = "normal";

  let reconnectTimer: number | null = null;
  let retryAttempt = 0;
  let lastWakeAt = -WAKE_COOLDOWN_MS;

  let taskQueue: CreateTaskRequest[] = [];
  const openWhenDoneIds = new Set<string>();
  const pendingDraftedTaskIds = new Set<string>();

  function activeSession(): ConnectedSession | null {
    return phase.kind === "connected" && phase.socket.readyState === WebSocket.OPEN ? phase : null;
  }

  function connectionState(): DesktopConnectionState {
    if (phase.kind === "connected") {
      return "connected";
    }
    if (phase.kind === "dialing") {
      return phase.isAuthenticating ? "authenticating" : "connecting";
    }
    if (!pairToken) {
      return "missing_token";
    }
    return phase.block === "unauthorized" ? "unauthorized" : "disconnected";
  }

  function buildSnapshot(): DesktopBridgeSnapshot {
    const tasks = phase.kind === "connected"
      ? phase.tasks.map((task) => ({ ...task, shouldOpenWhenDone: openWhenDoneIds.has(task.taskId) }))
      : [];
    return {
      connectionState: connectionState(),
      connectionMessage,
      desktopVersion: phase.kind === "connected" ? phase.version : "",
      token: pairToken,
      serverUrl,
      tasks,
      pendingTaskCount: taskQueue.length,
    };
  }

  function emitState(): void {
    options.onStateChanged?.(buildSnapshot());
  }

  function canQueueReconnect(): boolean {
    const isBlocked = phase.kind === "idle" && phase.block !== undefined;
    return taskQueue.length > 0 && !isBlocked && Boolean(pairToken || !hasAttemptedAutoPair);
  }

  function cancelReconnect(shouldClearAlarm = true): void {
    if (reconnectTimer !== null) {
      self.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (shouldClearAlarm) {
      chrome.alarms?.clear(RECONNECT_ALARM);
    }
  }

  function toIdle(message?: string, block?: IdleBlock): void {
    const prev = phase;
    phase = { kind: "idle", block };
    if (message !== undefined) {
      connectionMessage = message;
    }
    if (prev.kind === "dialing") {
      prev.close();
    } else if (prev.kind === "connected") {
      const closedText = chrome.i18n.getMessage("connectionClosed");
      for (const settle of prev.pendingRequests.values()) {
        settle({ ok: false, message: closedText });
      }
      prev.socket.close();
    }
    if (message !== undefined) {
      emitState();
    }
  }

  function scheduleReconnect(shouldRetryOnce = false): void {
    if (activeSession()) {
      return;
    }
    if (canQueueReconnect()) {
      chrome.alarms?.create(RECONNECT_ALARM, { periodInMinutes: 1 });
    } else {
      chrome.alarms?.clear(RECONNECT_ALARM);
      if (!shouldRetryOnce) {
        cancelReconnect(false);
        return;
      }
    }
    if (reconnectTimer === null && retryAttempt < FAST_RETRY_DELAYS_MS.length) {
      const delayMs = FAST_RETRY_DELAYS_MS[retryAttempt++];
      reconnectTimer = self.setTimeout(() => {
        reconnectTimer = null;
        void dialSession();
      }, delayMs);
    }
  }

  function requestWake(): void {
    const now = Date.now();
    if (
      phase.kind === "idle"
      && canQueueReconnect()
      && isLoopbackUrl(serverUrl)
      && now - lastWakeAt >= WAKE_COOLDOWN_MS
      && options.onWakeRequested?.()
    ) {
      lastWakeAt = now;
    }
  }

  function requestOverSocket(session: ConnectedSession | null, payload: DesktopRequest): Promise<SocketResult> {
    if (!session || activeSession() !== session) {
      return Promise.resolve({ ok: false, message: chrome.i18n.getMessage("disconnected") });
    }
    const requestId = payload.requestId ?? crypto.randomUUID();
    const timeoutMs = payload.type === "create_task" && payload.source === "page_media"
      ? PAGE_MEDIA_REQUEST_TIMEOUT_MS
      : DEFAULT_REQUEST_TIMEOUT_MS;

    return new Promise<SocketResult>((resolve) => {
      function settle(result: SocketResult): void {
        self.clearTimeout(timeoutId);
        session!.pendingRequests.delete(requestId);
        resolve(result);
      }
      const timeoutId = self.setTimeout(() => {
        settle({ ok: false, message: chrome.i18n.getMessage("errorResponseTimeout") });
      }, timeoutMs);

      session.pendingRequests.set(requestId, settle);
      session.socket.send(JSON.stringify({ ...payload, requestId }));
    });
  }

  async function flushQueue(session: ConnectedSession): Promise<void> {
    if (session.isFlushing) {
      return;
    }
    session.isFlushing = true;
    let hasCreated = false;
    let hasDrafted = false;

    while (taskQueue.length > 0 && activeSession() === session) {
      const result = await requestOverSocket(session, taskQueue[0]);
      if (!result.ok && activeSession() !== session) {
        session.isFlushing = false;
        scheduleReconnect();
        return;
      }
      if (result.ok) {
        hasCreated ||= !result.isDrafted;
        hasDrafted ||= Boolean(result.isDrafted);
      }
      taskQueue.shift();
      void saveSessionState({ [PENDING_TASKS_KEY]: [...taskQueue] });
      emitState();
    }

    session.isFlushing = false;
    if (taskQueue.length === 0) {
      chrome.alarms?.clear(RECONNECT_ALARM);
    }
    if (hasCreated && !hasDrafted) {
      options.onPopupRequested?.();
    }
  }

  function onSessionMessage(session: ConnectedSession, msg: Record<string, unknown>): void {
    if (msg.type === "reload") {
      chrome.runtime.reload();
      return;
    }
    if (msg.type === "task_snapshot" && Array.isArray(msg.tasks)) {
      session.tasks = msg.tasks as TaskSummary[];
      let hasConfirmedDraft = false;
      for (const task of session.tasks) {
        if (pendingDraftedTaskIds.delete(task.taskId)) {
          hasConfirmedDraft = true;
        }
        if (task.status === "completed" && openWhenDoneIds.delete(task.taskId)) {
          void requestOverSocket(session, { type: "task_action", taskId: task.taskId, action: "open_file" });
        }
      }
      emitState();
      if (hasConfirmedDraft) {
        options.onPopupRequested?.();
      }
      return;
    }
    if (msg.type === "task_action_result" || msg.type === "create_task_result") {
      const settle = session.pendingRequests.get(String(msg.requestId ?? ""));
      if (!settle) {
        return;
      }
      const isDrafted = msg.type === "create_task_result" && msg.status === "drafted";
      const taskId = msg.taskId ? String(msg.taskId) : undefined;
      if (isDrafted && taskId) {
        pendingDraftedTaskIds.add(taskId);
      }
      settle({
        ok: msg.type === "task_action_result" ? Boolean(msg.ok) : msg.status === "created" || isDrafted,
        isDrafted,
        taskId,
        message: msg.message ? String(msg.message) : undefined,
      });
    }
  }

  function startDial(mode: "hello" | "pair", wasUnauthorized = false): Promise<CommandResult> {
    const primaryUrl = serverUrl;
    const remainingUrls = toLoopbackCandidates(primaryUrl, shouldAutoSelectPort);
    const probeController = new AbortController();
    let activeSocket: WebSocket | null = null;
    let hasReachedDesktop = false;
    let hasSocketError = false;
    let timeoutId = 0;
    let resolveDone!: (result: CommandResult) => void;

    const done = new Promise<CommandResult>((resolve) => {
      resolveDone = resolve;
    });

    const dial: DialingPhase = {
      kind: "dialing",
      mode,
      isAuthenticating: false,
      done,
      close() {
        self.clearTimeout(timeoutId);
        probeController.abort();
        const socket = activeSocket;
        activeSocket = null;
        socket?.close();
        resolveDone({ ok: false, message: connectionMessage });
      },
    };

    function armTimeout(ms: number): void {
      self.clearTimeout(timeoutId);
      timeoutId = self.setTimeout(() => lose("timeout"), ms);
    }

    function lose(reason: "closed" | "timeout"): void {
      if (mode === "pair") {
        let key = "errorPairingDisconnected";
        if (reason === "timeout" && hasReachedDesktop && !dial.isAuthenticating) {
          key = "errorPairingTimeout";
        } else if (!hasReachedDesktop && (hasSocketError || reason === "timeout")) {
          key = "errorConnectionFailed";
        }
        toIdle(chrome.i18n.getMessage(key), wasUnauthorized ? "unauthorized" : undefined);
        return;
      }
      toIdle(chrome.i18n.getMessage(hasSocketError || reason === "timeout" ? "errorConnectionFailed" : "disconnected"));
      scheduleReconnect();
    }

    function sendHello(socket: WebSocket): void {
      dial.isAuthenticating = true;
      connectionMessage = chrome.i18n.getMessage("authenticating");
      emitState();
      armTimeout(HANDSHAKE_TIMEOUT_MS);
      socket.send(JSON.stringify({
        type: "hello",
        protocolVersion: PROTOCOL_VERSION,
        token: pairToken,
        extensionVersion: chrome.runtime.getManifest().version,
        clientKind: "browser_extension",
        installType,
      }));
    }

    function onHandshakeMessage(socket: WebSocket, url: string, msg: Record<string, unknown>): void {
      if (mode === "pair" && !dial.isAuthenticating) {
        if (msg.type !== "pair_result") {
          return;
        }
        if (url !== serverUrl) {
          serverUrl = url;
          void saveLocalState({ [SERVER_URL_KEY]: serverUrl });
        }
        const nextToken = String(msg.token ?? "").trim();
        if (!msg.ok || !nextToken) {
          const text = msg.ok
            ? chrome.i18n.getMessage("errorNoTokenReturned")
            : String(msg.message || chrome.i18n.getMessage("errorPairingRejected"));
          toIdle(text, wasUnauthorized ? "unauthorized" : undefined);
          return;
        }
        pairToken = nextToken;
        wasUnauthorized = false;
        void saveLocalState({ [PAIR_TOKEN_KEY]: nextToken });
        sendHello(socket);
        return;
      }

      if (msg.type !== "hello_ack" && msg.type !== "error") {
        return;
      }
      if (url !== serverUrl) {
        serverUrl = url;
        void saveLocalState({ [SERVER_URL_KEY]: serverUrl });
      }
      if (msg.type === "error") {
        cancelReconnect();
        const block: IdleBlock = msg.code === "unauthorized" ? "unauthorized" : "rejected";
        toIdle(String(msg.message ?? chrome.i18n.getMessage("errorInvalidPairToken")), block);
        return;
      }

      const session: ConnectedSession = {
        kind: "connected",
        socket,
        version: String(msg.appVersion ?? ""),
        tasks: [],
        pendingRequests: new Map(),
        isFlushing: false,
      };
      phase = session;
      activeSocket = null;
      self.clearTimeout(timeoutId);
      cancelReconnect(taskQueue.length === 0);
      retryAttempt = 0;
      connectionMessage = chrome.i18n.getMessage("connected");
      emitState();
      socket.send(JSON.stringify({ type: "subscribe_tasks" }));
      void flushQueue(session);
      resolveDone({ ok: true, message: connectionMessage });
    }

    function openSocket(url: string): void {
      armTimeout(CONNECT_TIMEOUT_MS);
      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch {
        hasSocketError = true;
        lose("closed");
        return;
      }
      activeSocket = socket;

      socket.addEventListener("open", () => {
        if (activeSocket !== socket) {
          return;
        }
        hasReachedDesktop = true;
        if (mode === "pair") {
          armTimeout(PAIRING_TIMEOUT_MS);
          hasAttemptedAutoPair = true;
          void chrome.storage.session?.set({ [AUTO_PAIR_ATTEMPTED_KEY]: true });
          socket.send(JSON.stringify({
            type: "pair_request",
            requestId: crypto.randomUUID(),
            protocolVersion: PROTOCOL_VERSION,
            extensionVersion: chrome.runtime.getManifest().version,
            clientKind: "browser_extension",
          }));
          return;
        }
        sendHello(socket);
      });

      socket.addEventListener("message", (event: MessageEvent) => {
        const msg = parseJson(event.data);
        if (!msg) {
          return;
        }
        if (phase.kind === "connected" && phase.socket === socket) {
          onSessionMessage(phase, msg);
        } else if (activeSocket === socket) {
          onHandshakeMessage(socket, url, msg);
        }
      });

      socket.addEventListener("close", () => {
        if (phase.kind === "connected" && phase.socket === socket) {
          toIdle(chrome.i18n.getMessage("disconnected"));
          retryAttempt = 0;
          scheduleReconnect(true);
          return;
        }
        if (activeSocket === socket) {
          activeSocket = null;
          if (!hasReachedDesktop && remainingUrls.length > 0) {
            probeNext();
            return;
          }
          lose("closed");
        }
      });

      socket.addEventListener("error", () => {
        if (activeSocket === socket) {
          hasSocketError = true;
        }
      });
    }

    function probeNext(): void {
      self.clearTimeout(timeoutId);
      void probeLoopbackUrl(remainingUrls, probeController.signal).then((targetUrl) => {
        if (phase !== dial) {
          return;
        }
        if (!targetUrl) {
          hasSocketError = true;
          lose("closed");
          return;
        }
        remainingUrls.splice(remainingUrls.indexOf(targetUrl), 1);
        openSocket(targetUrl);
      });
    }

    cancelReconnect(mode === "pair" && taskQueue.length === 0);
    phase = dial;
    connectionMessage = chrome.i18n.getMessage(mode === "pair" ? "pairing" : "connecting");
    emitState();

    if (remainingUrls.length > 0) {
      probeNext();
    } else {
      openSocket(primaryUrl);
    }
    return done;
  }

  async function dialSession(): Promise<void> {
    if (activeSession()) {
      return;
    }
    if (phase.kind === "dialing") {
      await phase.done;
      return;
    }
    if (phase.kind === "connected") {
      toIdle();
    } else if (phase.block !== undefined) {
      return;
    }
    if (!pairToken) {
      if (!hasAttemptedAutoPair) {
        const result = await startDial("pair");
        if (!result.ok && taskQueue.length > 0) {
          scheduleReconnect();
        }
        return;
      }
      if (!connectionMessage) {
        connectionMessage = chrome.i18n.getMessage("pendingPairing");
        emitState();
      }
      return;
    }
    await startDial("hello");
  }

  async function open(): Promise<void> {
    retryAttempt = 0;
    await dialSession();
    requestWake();
  }

  function onAlarm(alarm: chrome.alarms.Alarm): void {
    if (alarm.name === RECONNECT_ALARM) {
      if (canQueueReconnect()) {
        void dialSession();
      } else {
        cancelReconnect();
      }
    }
  }

  function toggleOpenWhenDone(taskId: string): void {
    if (taskId) {
      if (!openWhenDoneIds.delete(taskId)) {
        openWhenDoneIds.add(taskId);
      }
      emitState();
    }
  }

  function requestPair(): Promise<CommandResult> {
    if (phase.kind === "dialing" && phase.mode === "pair") {
      return phase.done;
    }
    const wasUnauthorized = phase.kind === "idle" && phase.block === "unauthorized";
    toIdle();
    return startDial("pair", wasUnauthorized);
  }

  async function request(payload: DesktopRequest): Promise<CommandResult> {
    if (payload.type !== "create_task") {
      return requestOverSocket(activeSession(), payload);
    }

    if (!activeSession() && (taskQueue.length === 0 || (reconnectTimer === null && canQueueReconnect()))) {
      await dialSession();
    }

    const session = activeSession();
    if (session && taskQueue.length === 0 && !session.isFlushing) {
      const { isDrafted, ...result } = await requestOverSocket(session, payload);
      if (result.ok || activeSession() === session) {
        if (result.ok && !isDrafted) {
          options.onPopupRequested?.();
        }
        return result;
      }
    }

    taskQueue.push(payload);
    void saveSessionState({ [PENDING_TASKS_KEY]: [...taskQueue] });
    emitState();
    const current = activeSession();
    if (current) {
      void flushQueue(current);
      return { ok: true };
    }
    retryAttempt = 0;
    scheduleReconnect();
    requestWake();
    options.onPopupRequested?.();
    return { ok: true, message: chrome.i18n.getMessage("taskQueued") };
  }

  async function refresh(): Promise<CommandResult> {
    toIdle();
    cancelReconnect(!canQueueReconnect());
    retryAttempt = 0;
    await dialSession();
    return { ok: true, message: connectionMessage };
  }

  async function setToken(token: string): Promise<CommandResult> {
    pairToken = String(token ?? "").trim();
    void saveLocalState({ [PAIR_TOKEN_KEY]: pairToken });
    if (!pairToken) {
      hasAttemptedAutoPair = true;
      void chrome.storage.session?.set({ [AUTO_PAIR_ATTEMPTED_KEY]: true });
      connectionMessage = "";
    }
    await refresh();
    return { ok: true, message: activeSession() ? chrome.i18n.getMessage("pairingTokenSaved") : connectionMessage };
  }

  async function setServerUrl(nextUrl: string): Promise<CommandResult> {
    serverUrl = String(nextUrl ?? DEFAULT_SERVER_URL).trim() || DEFAULT_SERVER_URL;
    void saveLocalState({ [SERVER_URL_KEY]: serverUrl });
    await refresh();
    return { ok: true, message: activeSession() ? chrome.i18n.getMessage("serverUrlSaved") : connectionMessage };
  }

  function setAutoSelectPort(shouldAutoSelect: boolean): void {
    if (shouldAutoSelectPort === shouldAutoSelect) {
      return;
    }
    shouldAutoSelectPort = shouldAutoSelect;
    const shouldRefresh = shouldAutoSelect ? !activeSession() : phase.kind === "dialing";
    if (shouldRefresh) {
      void refresh();
    }
  }

  async function load(): Promise<void> {
    const [selfInfo, localState, sessionState, pairFlag] = await Promise.all([
      chrome.management?.getSelf?.().catch(() => null),
      loadLocalState({
        [PAIR_TOKEN_KEY]: "",
        [SERVER_URL_KEY]: DEFAULT_SERVER_URL,
        [SHOULD_AUTO_SELECT_PORT_KEY]: true,
      }),
      loadSessionState<{ [PENDING_TASKS_KEY]: unknown }>({ [PENDING_TASKS_KEY]: [] }),
      chrome.storage.session?.get({ [AUTO_PAIR_ATTEMPTED_KEY]: false }) ?? { [AUTO_PAIR_ATTEMPTED_KEY]: false },
    ]);

    installType = selfInfo?.installType ?? "normal";
    const rawPending = sessionState[PENDING_TASKS_KEY];
    taskQueue = Array.isArray(rawPending) ? (rawPending as CreateTaskRequest[]) : [];
    hasAttemptedAutoPair = Boolean(pairFlag[AUTO_PAIR_ATTEMPTED_KEY]);

    pairToken = String(localState[PAIR_TOKEN_KEY] ?? "").trim();
    serverUrl = String(localState[SERVER_URL_KEY] ?? DEFAULT_SERVER_URL).trim() || DEFAULT_SERVER_URL;
    shouldAutoSelectPort = Boolean(localState[SHOULD_AUTO_SELECT_PORT_KEY] ?? true);

    connectionMessage = chrome.i18n.getMessage(pairToken ? "disconnected" : "pendingPairing");
    emitState();
    if (canQueueReconnect()) {
      chrome.alarms?.create(RECONNECT_ALARM, { periodInMinutes: 1 });
    }
  }

  return {
    buildSnapshot,
    load,
    onAlarm,
    open,
    refresh,
    request,
    requestPair,
    setAutoSelectPort,
    setServerUrl,
    setToken,
    toggleOpenWhenDone,
  };
}
