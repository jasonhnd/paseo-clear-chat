import { useCallback, useSyncExternalStore } from "react";
import type { PluginButtonIcon } from "@getpaseo/plugin/client";
import { currentAnswerCard, type AnswerCardSummary } from "./answer-feed";
import { canFollowUpOnAnswer, getOptionSession, getOptionSessionAt, latestAssistantReplyAt, latestSentAnswerAt, subscribeOptionSession } from "./option-session";
import { canQueueAnswer } from "./host-answer-queue";
import { composerQueueAgent } from "./option-session";
import { answerReceiptFor, observeAnswerReceipt, subscribeAnswerReceipt, type AnswerReceipt } from "./answer-receipt";

/**
 * The answer card as a composer pill.
 *
 * The pin sits above the input of the conversation in front of the user and opens the whole
 * card in the host's popover (a sheet on compact layouts). The pin offers the current reply
 * or a draft that can still be continued. An already open popover tracks its own card.
 *
 * After the answer is sent the same pill opens the read-only card and its follow-up actions.
 * A receipt can still supply its label. A newer answer card takes the pill back.
 *
 * The host matches a composer pill to a composer by agent id, so one registration can never
 * show a card from another conversation.
 */

export const ANSWER_PILL_ID = "clear-chat-answer-card";

/**
 * Only older hosts hide an editable card while the agent runs. A pending answer
 * remains accessible for withdrawal, even if queue support can no longer be checked.
 */
export function answerCardHiddenWhileAgentRuns(
  session: { readOnly?: boolean; hostQueue?: AnswerCardSummary["hostQueue"] } | null | undefined,
  status: string | null | undefined,
  queueSupported = false,
): boolean {
  return status === "running" && !queueSupported && session != null && session.readOnly !== true && !session.hostQueue;
}

/** The newest card the card body can actually draw. `status` is the agent's running state. */
export function currentPillCard(agentId: string, status?: string | null): AnswerCardSummary | null {
  const card = currentAnswerCard(agentId);
  if (!card) return null;
  // The card body refuses a card whose reply is no longer the conversation's last one,
  // except a card the reader has explicitly continued. Neither may open onto nothing.
  const session = getOptionSessionAt(agentId, card.at);
  if (!getOptionSession(agentId, card.at) && session?.resumed !== true) return null;
  if (answerCardHiddenWhileAgentRuns(session, status, status === "running" && canQueueAnswer(composerQueueAgent(agentId)))) return null;
  return card;
}

export function useCurrentPillCard(agentId: string): AnswerCardSummary | null {
  const read = useCallback(() => currentPillCard(agentId), [agentId]);
  return useSyncExternalStore(subscribeOptionSession, read, read);
}

export interface AnswerPillFocus {
  workspaceId: string;
  agentId: string;
}

export interface FocusedWorkspaceStore {
  getSnapshot(): string | null;
  subscribe(listener: () => void): () => void;
}

export interface AnswerPillRegistration {
  update(patch: AnswerPillRegistrationPatch): void;
  remove(): void;
}

export interface AnswerPillButton {
  id: string;
  workspaceId: string;
  agentId: string;
  button: {
    /** Plugin text: the host resolves a message in the app language, a string is used as is. */
    title: unknown;
    label: unknown;
    icon: PluginButtonIcon;
    visible: boolean;
    behavior: { kind: "popover"; Content: unknown };
  };
}

export interface AnswerPillRegistrationPatch {
  visible?: boolean;
  title?: unknown;
  label?: unknown;
  icon?: PluginButtonIcon;
}

/** Everything the pin reads outside itself, so a test can drive it without a host. */
export interface AnswerPillDeps {
  /** The conversation in front of the user, or null when none is. */
  focusedAgent(): AnswerPillFocus | null | Promise<AnswerPillFocus | null>;
  register(input: AnswerPillButton): AnswerPillRegistration;
  showAnswerCard(): boolean;
  /** Reads the conversation's timeline into the card store; returns its stop function. */
  startFeed(agentId: string): (() => void) | undefined;
  /** Plugin text, so a language switch re-resolves the pin without a count change. */
  /** Full name for the tooltip and screen readers; the button label is short. */
  title(card: AnswerCardSummary): unknown;
  label(card: AnswerCardSummary): unknown;
  /** Waited-time bucket; a change republishes the label even when the count stays. */
  waitBucket?(card: AnswerCardSummary): string | null;
  /** The popover body, handed to the host untouched. */
  content: unknown;
  cardIcon?: PluginButtonIcon;
  isDocked?(focus: AnswerPillFocus): boolean;
  /** Card store changes: an answer, a send, a new reply. */
  subscribe(listener: () => void): () => void;
  /**
   * The same agent status the card body reads. Omitted or null means the host has not
   * reported one yet, and the button stays under the rules above.
   */
  agentStatus?(agentId: string): string | null | undefined;
  queueSupported?(agentId: string): boolean;
  /** Host status plus last activity; the receipt uses both to decide a pickup. */
  agentActivity?(agentId: string): { status: string | null; lastActivityAt: number | null } | null;
  /** The answer-receipt switch. Omitted means on, as the settings default is. */
  showAnswerReceipt?(): boolean;
  /** Plugin text for the receipt strip; the host re-resolves it on a language switch. */
  receiptLabel?(receipt: AnswerReceipt): unknown;
  receiptTitle?(receipt: AnswerReceipt): unknown;
  answeredLabel?(): unknown;
}

export interface AnswerPillController {
  /** Re-read where the user is and what is in front of them. Never throws. */
  refresh(): Promise<void>;
  stop(): void;
}

export function createAnswerPill(deps: AnswerPillDeps): AnswerPillController {
  let stopped = false;
  let registration: AnswerPillRegistration | null = null;
  let registeredFor: AnswerPillFocus | null = null;
  let stopFeed: (() => void) | null = null;
  let feedAgentId: string | null = null;
  // The counts the pin last published; plugin text has no stable identity to compare.
  let lastCard: AnswerCardSummary | null = null;
  // The waited-time bucket the label was built from; one minute may change it.
  let lastWait: string | null = null;
  // Card and receipt share one pill id; the mode decides the label and icon.
  let mode: "card" | "receipt" | "answered" | null = null;
  let lastReceipt: { at: number; value: AnswerReceipt } | null = null;
  let chain: Promise<void> = Promise.resolve();

  const receiptLabel = (receipt: AnswerReceipt): unknown => deps.receiptLabel?.(receipt) ?? receipt.phase;
  const receiptTitle = (receipt: AnswerReceipt): unknown => deps.receiptTitle?.(receipt) ?? receipt.phase;

  const dropRegistration = () => {
    if (registration) {
      try { registration.remove(); } catch { /* The host may already have released it. */ }
    }
    registration = null;
    registeredFor = null;
    lastCard = null;
    lastWait = null;
    mode = null;
    lastReceipt = null;
  };

  const dropFeed = () => {
    if (stopFeed) {
      try { stopFeed(); } catch { /* Stopping a finished feed is not an error. */ }
    }
    stopFeed = null;
    feedAgentId = null;
  };

  const dropConversation = () => {
    dropRegistration();
    dropFeed();
  };

  const apply = (focus: AnswerPillFocus | null) => {
    if (stopped) return;
    if (!focus || !deps.showAnswerCard()) {
      dropConversation();
      return;
    }
    // The feed is what discovers a card, so it follows the conversation, not the card.
    if (feedAgentId !== focus.agentId) {
      dropFeed();
      try { stopFeed = deps.startFeed(focus.agentId) ?? null; } catch { stopFeed = null; }
      feedAgentId = focus.agentId;
    }
    if (registeredFor && (registeredFor.agentId !== focus.agentId || registeredFor.workspaceId !== focus.workspaceId)) {
      dropRegistration();
    }
    const status = deps.agentStatus?.(focus.agentId) ?? null;
    const activity = deps.agentActivity?.(focus.agentId) ?? { status, lastActivityAt: null };
    const availableCard = currentPillCard(focus.agentId);
    const card = availableCard && !answerCardHiddenWhileAgentRuns(getOptionSessionAt(focus.agentId, availableCard.at), status,
      status === "running" && (deps.queueSupported?.(focus.agentId) ?? false))
      ? availableCard : null;
    const receiptEnabled = deps.showAnswerReceipt?.() ?? true;
    // A card hidden only while the agent runs still owns the pill. An older card that
    // cannot open in the popover does not block the receipt for a newer confirmed send.
    const sentAt = card ? card.at : availableCard ? null : latestSentAnswerAt(focus.agentId);
    const answered = !card && sentAt !== null && canFollowUpOnAnswer(focus.agentId, sentAt, status);
    let receipt: AnswerReceipt | null = null;
    if (sentAt !== null && (card || receiptEnabled)) {
      const current = getOptionSessionAt(focus.agentId, sentAt);
      const session = current?.postSend?.original ?? current;
      if (session) {
        observeAnswerReceipt({
          agentId: focus.agentId,
          at: sentAt,
          sendState: session.sendState,
          sentAt: session.sentAt,
          status: activity?.status ?? status,
          lastActivityAt: activity?.lastActivityAt ?? null,
          outcome: session.sentOutcome,
        });
      }
      if (!card) receipt = answerReceiptFor(focus.agentId, sentAt);
      // A newer reply means the "Sent" note is stale even if the host has not reported
      // activity yet; a later pickup signal is shown while it is fresh.
      const latestReply = latestAssistantReplyAt(focus.agentId);
      if (receipt?.phase === "sent" && latestReply !== null && sentAt !== null && latestReply > sentAt) receipt = null;
    }
    const nextMode = card ? "card" : receipt ? "receipt" : answered ? "answered" : null;
    if (nextMode === null || (card && deps.isDocked?.(focus))) {
      dropRegistration();
      return;
    }
    const answeredLabel = () => deps.answeredLabel?.() ?? "Answered";
    if (!registration) {
      try {
        registration = deps.register({
          id: ANSWER_PILL_ID,
          workspaceId: focus.workspaceId,
          agentId: focus.agentId,
          button: {
            title: card ? deps.title(card) : receipt ? receiptTitle(receipt) : answeredLabel(),
            label: card ? deps.label(card) : receipt ? receiptLabel(receipt) : answeredLabel(),
            icon: card ? deps.cardIcon ?? "ListChecks" : "Check",
            visible: true,
            behavior: { kind: "popover", Content: deps.content },
          },
        });
        registeredFor = focus;
        mode = nextMode;
        if (card) {
          lastCard = card;
          lastWait = deps.waitBucket?.(card) ?? null;
          lastReceipt = null;
        } else {
          lastCard = null;
          lastWait = null;
          lastReceipt = receipt ? { at: sentAt!, value: receipt } : null;
        }
      } catch (error) {
        warn("could not register the card pin", error);
        registration = null;
        registeredFor = null;
        mode = null;
        return;
      }
    }
    if (card) {
      const wait = deps.waitBucket?.(card) ?? null;
      if (mode !== "card" || lastCard !== card || lastWait !== wait) {
        try {
          // Every update republishes the button row, so only a real change is pushed.
          registration.update({ visible: true, icon: deps.cardIcon ?? "ListChecks", label: deps.label(card), title: deps.title(card) });
          lastCard = card;
          lastWait = wait;
          mode = "card";
          lastReceipt = null;
        } catch (error) {
          warn("could not update the card pin", error);
        }
      }
      return;
    }
    if (mode !== nextMode || (receipt && (lastReceipt?.at !== sentAt || lastReceipt.value !== receipt))) {
      try {
        registration.update({ visible: true, icon: "Check", label: receipt ? receiptLabel(receipt) : answeredLabel(), title: receipt ? receiptTitle(receipt) : answeredLabel() });
        lastReceipt = receipt ? { at: sentAt!, value: receipt } : null;
        lastCard = null;
        lastWait = null;
        mode = nextMode;
      } catch (error) {
        warn("could not update the receipt pin", error);
      }
    }
  };

  const run = async () => {
    let focus: AnswerPillFocus | null = null;
    try {
      focus = await deps.focusedAgent();
    } catch (error) {
      warn("could not read the conversation in front of the user", error);
      focus = null;
    }
    apply(focus);
  };

  const unsubscribe = { stop: null as null | (() => void) };
  const unsubscribeReceipt = subscribeAnswerReceipt(() => { void controller.refresh(); });

  const controller: AnswerPillController = {
    refresh() {
      chain = chain.then(() => (stopped ? undefined : run())).catch(error => warn("could not refresh the card pin", error));
      return chain;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      unsubscribe.stop?.();
      unsubscribe.stop = null;
      unsubscribeReceipt();
      dropConversation();
    },
  };
  unsubscribe.stop = deps.subscribe(() => { void controller.refresh(); });
  return controller;
}

function warn(message: string, error: unknown): void {
  console.warn(`Clear Chat answer pin ${message}`, error);
}
