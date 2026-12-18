import { describe, expect, it } from 'vitest';
import {
  EmptyMessageError,
  MessageTooLongError,
} from '../../shared/send-message';
import {
  handoffFailure,
  SEND_FAILED_MESSAGE,
  TOO_LONG_MESSAGE,
} from './handoff';

describe('handoffFailure', () => {
  it('asks for fewer issues when the message is too long', () => {
    expect(handoffFailure(new MessageTooLongError())).toEqual({
      outcome: 'invalid',
      message: TOO_LONG_MESSAGE,
    });
  });

  it('counts an empty message as invalid, and says only that sending failed', () => {
    expect(handoffFailure(new EmptyMessageError())).toEqual({
      outcome: 'invalid',
      message: SEND_FAILED_MESSAGE,
    });
  });

  it('counts anything else as refused', () => {
    for (const err of [new Error('Host refused'), 'boom']) {
      expect(handoffFailure(err)).toEqual({
        outcome: 'refused',
        message: SEND_FAILED_MESSAGE,
      });
    }
  });
});
