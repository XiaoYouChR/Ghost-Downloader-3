import {loadSessionState, saveSessionState} from "./chrome-helpers";

const SESSION_KEY = "pendingTasks";

type TaskPayload = Record<string, unknown>;

let queueLock: Promise<unknown> = Promise.resolve();
let cachedCount: number | null = null;

function withQueueLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = queueLock.then(fn, fn);
  queueLock = next.then(() => undefined, () => undefined);
  return next;
}

async function readQueue(): Promise<TaskPayload[]> {
  const data = await loadSessionState<{ [SESSION_KEY]: unknown }>({ [SESSION_KEY]: [] });
  const items = data[SESSION_KEY];
  const queue = Array.isArray(items) ? items as TaskPayload[] : [];
  cachedCount = queue.length;
  return queue;
}

async function writeQueue(items: TaskPayload[]): Promise<void> {
  await saveSessionState({ [SESSION_KEY]: items });
  cachedCount = items.length;
}

export function enqueue(payload: TaskPayload): Promise<number> {
  return withQueueLock(async () => {
    const queue = await readQueue();
    queue.push(payload);
    await writeQueue(queue);
    return queue.length;
  });
}

export async function flush<T>(
  sendFn: (payload: TaskPayload) => Promise<T>,
): Promise<T[]> {
  const queue = await withQueueLock(async () => {
    const items = await readQueue();
    if (items.length > 0) {
      await writeQueue([]);
    }
    return items;
  });
  if (queue.length === 0) {
    return [];
  }

  const failed: TaskPayload[] = [];
  const results: T[] = [];
  for (const payload of queue) {
    try {
      results.push(await sendFn(payload));
    } catch {
      failed.push(payload);
    }
  }

  if (failed.length > 0) {
    await withQueueLock(async () => {
      const newer = await readQueue();
      await writeQueue([...failed, ...newer]);
    });
  }
  return results;
}

export function pendingCount(): Promise<number> {
  if (cachedCount !== null) {
    return Promise.resolve(cachedCount);
  }
  return withQueueLock(async () => cachedCount ?? (await readQueue()).length);
}
