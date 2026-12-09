import { describe, expect, it } from 'vitest';
import { OUT_OF_STEP_MESSAGE, parseViewData } from './query-schema';

describe('parseViewData', () => {
  it('needs only the rows; the rest falls back', () => {
    expect(parseViewData({ rows: [{ id: 1 }], duration_ms: 'slow' })).toEqual({
      sql: '',
      rows: [{ id: 1 }],
      truncated: false,
    });
  });

  it('is out of step when there is no data or the rows are not objects', () => {
    for (const raw of [undefined, {}, { rows: [1, 2] }]) {
      expect(() => parseViewData(raw)).toThrow(OUT_OF_STEP_MESSAGE);
    }
  });
});
