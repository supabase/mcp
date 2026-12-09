/**
 * Handing issues to the assistant with one message: how the last one went,
 * where it was sent from, and how this host offers it. The view machine
 * (`view-state.ts`) moves between these states.
 */
import {
  EmptyMessageError,
  MessageTooLongError,
} from '../../shared/send-message';
import type { IssueKey } from './issues-schema';

/**
 * Where a hand-off was sent from: the selection bar's "Review selected", or
 * one issue's "Review this issue" in its detail.
 */
export type HandoffOrigin =
  | { from: 'selection_bar' }
  | { from: 'detail'; issue: IssueKey };

export type Handoff =
  | { status: 'idle' }
  | ({ status: 'sending' } & HandoffOrigin)
  /**
   * The host took the message. It may still ask the user before sending it,
   * so this means "handed to chat", not "sent".
   */
  | ({ status: 'handed' } & HandoffOrigin)
  | ({ status: 'failed'; message: string } & HandoffOrigin);

/** A hand-off that has been sent, or is being sent. */
export type SentHandoff = Exclude<Handoff, { status: 'idle' }>;

/**
 * `handoff`, if it was sent from `origin`: the selection bar, or the detail
 * of that same issue. Where it was sent from shows its result; the other
 * place shows nothing of it.
 */
export function ownedBy(
  handoff: Handoff | undefined,
  origin: HandoffOrigin
): SentHandoff | undefined {
  if (!handoff || handoff.status === 'idle') return undefined;
  if (handoff.from === 'selection_bar') {
    return origin.from === 'selection_bar' ? handoff : undefined;
  }
  return origin.from === 'detail' && origin.issue === handoff.issue
    ? handoff
    : undefined;
}

/** How the user hands the selected issues to the assistant on this host. */
export type ReviewAction =
  /**
   * The host takes messages from the view: Review sends one. `handoff` is
   * how the last one went.
   */
  | { kind: 'message'; handoff: Handoff; review: () => void }
  /**
   * It doesn't, but it shows the assistant the selection
   * (`updateModelContext`): a hint says to ask about it in the chat.
   */
  | { kind: 'hint' };

export const initialHandoff: Handoff = { status: 'idle' };

/** What the view shows and announces once the host takes the message. */
export const HANDED_MESSAGE = 'Handed to chat';

export const TOO_LONG_MESSAGE =
  'Too many issues selected for one message. Select fewer.';
/**
 * Why a hand-off failed, whatever the cause: the host refused the message,
 * the connection failed, or the host can't take messages at all.
 */
export const SEND_FAILED_MESSAGE = 'Could not send message to chat.';

/**
 * How a hand-off that failed with `err` ended: `invalid` when the message
 * itself couldn't be sent (`mcp_app_followup_sent`'s outcome), and what the
 * view says.
 */
export function handoffFailure(err: unknown): {
  outcome: 'refused' | 'invalid';
  message: string;
} {
  return {
    outcome:
      err instanceof MessageTooLongError || err instanceof EmptyMessageError
        ? 'invalid'
        : 'refused',
    message:
      err instanceof MessageTooLongError
        ? TOO_LONG_MESSAGE
        : SEND_FAILED_MESSAGE,
  };
}
