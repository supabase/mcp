import { CheckIcon, XCircleIcon } from '../../shared/icons';
import { HANDED_MESSAGE, type SentHandoff } from './handoff';

/**
 * The result of a hand-off, where it was sent from (see `ownedBy`): that it
 * was handed, or why it failed, on one line each, the same but for the tone.
 * Nothing while it is sent.
 */
export function HandoffNotice({ handoff }: { handoff?: SentHandoff }) {
  switch (handoff?.status) {
    case 'failed':
      return (
        <p data-slot="handoff" data-tone="danger">
          <XCircleIcon slot="handoff-icon" size={12} />
          {handoff.message}
        </p>
      );
    case 'handed':
      return (
        <p data-slot="handoff" data-tone="success">
          <CheckIcon slot="handoff-icon" size={12} />
          {HANDED_MESSAGE}
        </p>
      );
    default:
      return null;
  }
}
