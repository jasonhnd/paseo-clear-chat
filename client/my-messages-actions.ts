import { useRef } from "react";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import { isEmptyMessageText } from "../shared/user-message-kind";

interface QuoteComposer {
  focus(): Promise<void>;
  insertText(text: string): void;
  setPrompt?(text: string): void;
  readonly prompt?: string;
}

export interface MyMessagesComposerHost {
  composers?: (selector: { agentId: string }) => readonly QuoteComposer[];
}

type Feedback =
  | "myMessages.noText"
  | "myMessages.copied"
  | "myMessages.quotePasteHint"
  | "myMessages.quoteDraftFallback"
  | "myMessages.copyFailed"
  | "myMessages.quoteNoText";

/**
 * The message as a Markdown quote: blank lines around it are dropped, every line starts with
 * `> ` (a blank line becomes `>`), and one empty line follows so the reader can type below it.
 */
function quoteLines(text: string): string {
  // Line by line, so the time stays linear however many line breaks the message carries.
  const lines = text.split(/\r\n|\r|\n/);
  let start = 0;
  let end = lines.length;
  while (start < end && (lines[start] ?? "").trim() === "") start++;
  while (end > start && (lines[end - 1] ?? "").trim() === "") end--;
  return lines.slice(start, end).map(line => line.trim() === "" ? ">" : `> ${line}`).join("\n") + "\n\n";
}

/** How many line breaks sit at the end of `text`, counting `\r\n` as one. */
function trailingBreaks(text: string): number {
  let count = 0;
  let index = text.length;
  while (index > 0) {
    if (index >= 2 && text[index - 2] === "\r" && text[index - 1] === "\n") {
      count += 1;
      index -= 2;
    } else if (text[index - 1] === "\n" || text[index - 1] === "\r") {
      count += 1;
      index -= 1;
    } else {
      break;
    }
  }
  return count;
}

/**
 * Newlines to put in front of a quote so it does not stick to the draft.
 * Nothing before the cursor stays as it is. One break gets one more. Two or more
 * already leave a blank line.
 */
function gapBeforeQuote(before: string): string {
  if (before.length === 0) return "";
  const breaks = trailingBreaks(before);
  if (breaks >= 2) return "";
  if (breaks === 1) return "\n";
  return "\n\n";
}

function quoteOnto(prompt: string, quoted: string): string {
  return prompt + gapBeforeQuote(prompt) + quoted;
}

export function useMyMessageActions(t: (key: Feedback) => string, host?: MyMessagesComposerHost) {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  async function copyWithFeedback(text: string) {
    try {
      await copyText(text);
      toastRef.current.show(t("myMessages.copied"), { variant: "success" });
    } catch {
      toastRef.current.error(t("myMessages.copyFailed"));
    }
  }

  function copy(text: string, empty: boolean) {
    if (empty) {
      toastRef.current.show(t("myMessages.noText"), { variant: "info" });
      return;
    }
    return copyWithFeedback(text);
  }

  /**
   * Appends the quote at the end of the target conversation's draft. Returns whether the
   * draft was written, so the caller knows whether the clipboard fallback landed.
   */
  async function appendQuoteToDraft(quoted: string, agentId: string): Promise<boolean> {
    try {
      const composer = typeof host?.composers === "function" ? host.composers({ agentId })[0] : undefined;
      if (typeof composer?.focus !== "function") return false;
      await composer.focus();
      // Resolve the same agent again after navigation. Never write a stale draft snapshot.
      const live = host?.composers?.({ agentId })[0];
      if (typeof live?.prompt === "string" && typeof live.setPrompt === "function") {
        // Replace the draft with its exact current text plus the quote. Inserting at the
        // cursor would split the draft or put the quote before it after navigation.
        live.setPrompt(quoteOnto(live.prompt, quoted));
        return true;
      }
      if (typeof live?.insertText === "function" && !live.prompt) {
        live.insertText(quoted);
        return true;
      }
    } catch {
      // A missing or failed composer leaves the outcome to the caller.
    }
    return false;
  }

  /** Opens the conversation and puts the cursor in its composer without changing the draft. */
  async function openAndFocus(agentId: string, openConversation?: () => void) {
    try {
      openConversation?.();
    } catch {
      // A navigation failure must not undo the copied quote.
    }
    try {
      const composer = typeof host?.composers === "function" ? host.composers({ agentId })[0] : undefined;
      if (typeof composer?.focus === "function") await composer.focus();
    } catch {
      // The conversation still opens without focus; the quote is already copied.
    }
  }

  async function quote(text: string, agentId: string, openConversation?: () => void) {
    if (isEmptyMessageText(text)) {
      toastRef.current.show(t("myMessages.quoteNoText"), { variant: "info" });
      return;
    }
    const quoted = quoteLines(text);
    let copied = false;
    try {
      await copyText(quoted);
      copied = true;
    } catch {
      copied = false;
    }
    if (copied) {
      toastRef.current.show(t("myMessages.quotePasteHint"), { variant: "success", durationMs: 4000 });
      await openAndFocus(agentId, openConversation);
      return;
    }
    // A failed clipboard write falls back to the end of the draft, never a silent no-op.
    if (await appendQuoteToDraft(quoted, agentId)) {
      toastRef.current.show(t("myMessages.quoteDraftFallback"), { variant: "info" });
      return;
    }
    try {
      openConversation?.();
    } catch {
      // A navigation failure must not hide the clipboard error.
    }
    toastRef.current.error(t("myMessages.copyFailed"));
  }

  return { copy, quote };
}
