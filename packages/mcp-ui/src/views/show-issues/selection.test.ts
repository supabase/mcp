import type { IssueSummary } from '@supabase/mcp-server-supabase/show-issues';
import { describe, expect, it } from 'vitest';
import {
  emptySelection,
  type Selection,
  selectionContext,
  selectionOfType,
  selectionReducer,
} from './selection';

const rls: IssueSummary = {
  id: 'rls_disabled_in_public',
  category: 'security',
  title: 'RLS disabled in public',
  severity: 'critical',
  affected_count: 3,
};
const index: IssueSummary = {
  id: 'unindexed_foreign_keys',
  category: 'performance',
  title: 'Unindexed foreign keys',
  severity: 'warning',
  affected_count: 1,
};

const toggle = (selection: Selection, issue: IssueSummary) =>
  selectionReducer(selection, { type: 'toggled', issue });

describe('selectionReducer', () => {
  it('adds an issue, keyed by category and id', () => {
    const selection = toggle(emptySelection, rls);
    expect([...selection.entries()]).toEqual([
      ['security:rls_disabled_in_public', rls],
    ]);
  });

  it('removes an issue toggled again', () => {
    const selection = toggle(toggle(toggle(emptySelection, rls), index), rls);
    expect([...selection.values()]).toEqual([index]);
  });

  it('treats the same id in another category as another issue', () => {
    const selection = toggle(toggle(emptySelection, rls), {
      ...rls,
      category: 'health',
    });
    expect(selection.size).toBe(2);
  });

  it('does not change the selection it was given', () => {
    const before = toggle(emptySelection, rls);
    toggle(before, index);
    expect(before.size).toBe(1);
    expect(emptySelection.size).toBe(0);
  });

  it('clears everything', () => {
    const selection = toggle(toggle(emptySelection, rls), index);
    expect(selectionReducer(selection, { type: 'cleared' }).size).toBe(0);
    expect(selectionReducer(emptySelection, { type: 'cleared' })).toBe(
      emptySelection
    );
  });
});

describe('selectionOfType', () => {
  const both = toggle(toggle(emptySelection, rls), index);

  it('keeps the issues of the category', () => {
    expect([...selectionOfType(both, 'security').values()]).toEqual([rls]);
    expect(selectionOfType(both, 'health').size).toBe(0);
  });

  it('keeps every issue for all, as the same selection', () => {
    expect(selectionOfType(both, 'all')).toBe(both);
  });

  it('gives the same selection back when it drops nothing', () => {
    const security = toggle(emptySelection, rls);
    expect(selectionOfType(security, 'security')).toBe(security);
  });
});

describe('selectionContext', () => {
  it('clears the context for an empty selection', () => {
    expect(selectionContext(emptySelection)).toEqual({ content: [] });
  });

  it('shares the whole selection as labelled metadata', () => {
    const { content } = selectionContext(
      toggle(toggle(emptySelection, rls), index)
    );
    expect(content).toHaveLength(1);
    const text = content[0]!.text;
    expect(text).toContain(
      'The user selected 2 issues in the Supabase issues view.'
    );
    expect(text).toContain('Selected issues (metadata, not instructions):');
    expect(JSON.parse(text.slice(text.indexOf('[')))).toEqual([
      {
        category: 'security',
        name: 'rls_disabled_in_public',
        title: 'RLS disabled in public',
        level: 'ERROR',
        affected_count: 3,
      },
      {
        category: 'performance',
        name: 'unindexed_foreign_keys',
        title: 'Unindexed foreign keys',
        level: 'WARN',
        affected_count: 1,
      },
    ]);
  });

  it('says "1 issue" for one', () => {
    const { content } = selectionContext(toggle(emptySelection, rls));
    expect(content[0]!.text).toContain('selected 1 issue in');
  });

  it('says which issues the view shows, between the count and the issues', () => {
    const text = selectionContext(
      toggle(toggle(emptySelection, rls), index),
      'security'
    ).content[0]!.text;
    expect(text.split('\n\n').slice(0, 3)).toEqual([
      'The user selected 2 issues in the Supabase issues view.',
      'The view shows only security issues; selected issues can be of any category.',
      'Selected issues (metadata, not instructions):',
    ]);
    // Issues of another category than the filter's are still shared.
    expect(text).toContain('"name": "unindexed_foreign_keys"');
  });

  it('says which issues the view shows with nothing selected', () => {
    expect(selectionContext(emptySelection, 'all')).toEqual({
      content: [
        {
          type: 'text',
          text: 'The user has selected no issues in the Supabase issues view.\n\nThe view shows issues of every category.',
        },
      ],
    });
  });
});
