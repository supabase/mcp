import { describe, expect, it } from 'vitest';
import {
  EmptyMessageError,
  MessageTooLongError,
} from '../../shared/send-message';
import {
  type Handoff,
  handoffFailure,
  ownedBy,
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

describe('ownedBy', () => {
  const bar = { from: 'selection_bar' } as const;
  const detailOf = (issue: 'security:a' | 'security:b') =>
    ({ from: 'detail', issue }) as const;

  it('is nothing while no hand-off has been sent', () => {
    expect(ownedBy({ status: 'idle' }, bar)).toBeUndefined();
    expect(ownedBy(undefined, detailOf('security:a'))).toBeUndefined();
  });

  it("is the selection bar's own hand-off there, and not a detail's", () => {
    const handoff: Handoff = { status: 'handed', ...bar };
    expect(ownedBy(handoff, bar)).toBe(handoff);
    expect(ownedBy(handoff, detailOf('security:a'))).toBeUndefined();
  });

  it("is a detail's own hand-off only in that issue's detail", () => {
    const handoff: Handoff = {
      status: 'failed',
      message: SEND_FAILED_MESSAGE,
      ...detailOf('security:a'),
    };
    expect(ownedBy(handoff, detailOf('security:a'))).toBe(handoff);
    expect(ownedBy(handoff, detailOf('security:b'))).toBeUndefined();
    expect(ownedBy(handoff, bar)).toBeUndefined();
  });

  it('keeps a hand-off while it is sent', () => {
    const handoff: Handoff = { status: 'sending', ...bar };
    expect(ownedBy(handoff, bar)).toBe(handoff);
  });
});
