import { useEffect, useSyncExternalStore } from "react";
import type { PaseoAgentHandle, PaseoAgentQueueHandle } from "@getpaseo/client";

export const QUEUE_READ_TIMEOUT_MS = 3_000;

type Support = { supported: boolean; check?: Promise<boolean>; retryAfter?: number };
const support = new WeakMap<PaseoAgentHandle, Support>();
const listeners = new Set<() => void>();

export function answerQueueHandle(agent: PaseoAgentHandle | null): PaseoAgentQueueHandle | null {
  const queue = agent?.queue;
  return typeof queue?.list === "function" && typeof queue.withdraw === "function" ? queue : null;
}

export function canQueueAnswer(agent: PaseoAgentHandle | null): boolean {
  return !!agent && support.get(agent)?.supported === true;
}

export function subscribeAnswerQueueSupport(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function isUnsupportedQueueError(error: unknown): boolean {
  return error instanceof Error && /^Update the (?:Paseo )?host to (?:queue a message|view or manage an agent's message queue)/i.test(error.message);
}

export function markQueueUnsupported(agent: PaseoAgentHandle): void {
  support.set(agent, { supported: false });
  for (const listener of listeners) listener();
}

/** A new client can expose the handle even when its daemon lacks the queue feature. */
export function checkAnswerQueueSupport(agent: PaseoAgentHandle | null): Promise<boolean> {
  const queue = answerQueueHandle(agent);
  if (!agent || !queue) return Promise.resolve(false);
  const cached = support.get(agent);
  if (cached && (cached.retryAfter === undefined || Date.now() < cached.retryAfter)) {
    return cached.check ?? Promise.resolve(cached.supported);
  }
  const state: Support = { supported: false };
  state.check = Promise.resolve().then(async () => {
    try {
      state.supported = Array.isArray((await queue.list({ timeout: QUEUE_READ_TIMEOUT_MS }))?.items);
      return state.supported;
    } catch (error) {
      if (!isUnsupportedQueueError(error)) state.retryAfter = Date.now() + QUEUE_READ_TIMEOUT_MS;
      return false;
    } finally {
      delete state.check;
      if (state.supported) for (const listener of listeners) listener();
    }
  });
  support.set(agent, state);
  return state.check;
}

export function useAnswerQueueSupport(agent: PaseoAgentHandle | null, running: boolean): boolean {
  useEffect(() => { if (running) void checkAnswerQueueSupport(agent); }, [agent, running]);
  const read = () => canQueueAnswer(agent);
  return useSyncExternalStore(subscribeAnswerQueueSupport, read, read);
}
