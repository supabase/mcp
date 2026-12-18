import { describe, expect, it } from 'vitest';
import { OUT_OF_STEP_MESSAGE } from './issues-schema';
import {
  CANCELLED_MESSAGE,
  type Opening,
  openingOf,
  promptContextOf,
} from './opening';

const PROJECT = 'abcdefghijklmnopqrst';

const page = { issues: [], checks: [], next_cursor: null };

/** View data as `show_issues` sends it, with `paging` if given. */
const viewData = (
  paging?: { type: string; project_id: string | null },
  context: unknown = { project: { id: PROJECT } }
) => ({ page, ...(paging && { paging }), context });

describe('openingOf', () => {
  it('is opening until the result is in, for the type the tool was asked for', () => {
    expect(openingOf({ status: 'loading' }, { type: 'health' })).toEqual({
      status: 'opening',
      filter: 'health',
    });
    // The server's default, without input or with a type it doesn't know.
    expect(openingOf({ status: 'loading' }, undefined)).toEqual({
      status: 'opening',
      filter: 'all',
    });
    expect(openingOf({ status: 'loading' }, { type: 'critical' })).toEqual({
      status: 'opening',
      filter: 'all',
    });
  });

  it("delivers the result, for its paging's type and page query scope, whatever the input says", () => {
    const opening = openingOf(
      {
        status: 'ready',
        data: viewData({ type: 'security', project_id: PROJECT }),
      },
      { type: 'health', project_id: 'zyxwvutsrqponmlkjihg' }
    );
    expect(opening).toMatchObject({
      status: 'delivered',
      filter: 'security',
      pageQueryScope: { type: 'security', projectId: PROJECT },
      result: { data: { page }, dropped: 0 },
    });
  });

  it('asks a project-scoped server for no project', () => {
    const opening = openingOf(
      { status: 'ready', data: viewData({ type: 'all', project_id: null }) },
      undefined
    );
    expect(opening).toMatchObject({
      status: 'delivered',
      pageQueryScope: { type: 'all', projectId: undefined },
    });
  });

  it('has no page query scope for older data without paging, filed under the input type', () => {
    const opening = openingOf(
      { status: 'ready', data: viewData() },
      { type: 'performance', project_id: PROJECT }
    );
    expect(opening).toMatchObject({
      status: 'delivered',
      filter: 'performance',
    });
    expect(
      opening.status !== 'opening' && opening.pageQueryScope
    ).toBeUndefined();
  });

  it('fails with why: an error, a cancel, or a result it cannot read', () => {
    const input = { type: 'security', project_id: PROJECT };
    const pageQueryScope = { type: 'security', projectId: PROJECT };
    expect(
      openingOf({ status: 'error', message: 'Project not found' }, input)
    ).toEqual({
      status: 'failed',
      filter: 'security',
      reason: 'Project not found',
      pageQueryScope,
    });
    expect(
      openingOf({ status: 'cancelled', reason: 'Stopped' }, input)
    ).toMatchObject({ status: 'failed', reason: 'Stopped' });
    expect(openingOf({ status: 'cancelled' }, input)).toMatchObject({
      status: 'failed',
      reason: CANCELLED_MESSAGE,
    });
    expect(openingOf({ status: 'ready', data: undefined }, input)).toEqual({
      status: 'failed',
      filter: 'security',
      reason: OUT_OF_STEP_MESSAGE,
      pageQueryScope,
    });
  });

  it('can retry a failed call only once the host has sent its arguments', () => {
    expect(
      openingOf({ status: 'error', message: 'Project not found' }, undefined)
    ).toEqual({
      status: 'failed',
      filter: 'all',
      reason: 'Project not found',
      pageQueryScope: undefined,
    });
    expect(
      openingOf({ status: 'error', message: 'x' }, { project_id: 42 })
    ).toMatchObject({ pageQueryScope: { type: 'all', projectId: undefined } });
  });
});

describe('promptContextOf', () => {
  it("is the result's context, else the page query scope's project, else none", () => {
    const connection = { readOnly: true, scopedProjectId: null };
    const delivered = openingOf(
      {
        status: 'ready',
        data: viewData(
          { type: 'all', project_id: 'other-project-id-xx' },
          { project: { id: PROJECT }, connection }
        ),
      },
      undefined
    );
    expect(promptContextOf(delivered)).toEqual({
      project: { id: PROJECT },
      connection,
    });

    const unreadable = openingOf(
      {
        status: 'ready',
        data: viewData({ type: 'all', project_id: PROJECT }, 'nope'),
      },
      undefined
    );
    expect(promptContextOf(unreadable)).toEqual({ project: { id: PROJECT } });

    const failed: Opening = {
      status: 'failed',
      filter: 'all',
      reason: 'x',
      pageQueryScope: { type: 'all' },
    };
    expect(promptContextOf(failed)).toBeUndefined();
    expect(
      promptContextOf({ status: 'opening', filter: 'all' })
    ).toBeUndefined();
  });
});
