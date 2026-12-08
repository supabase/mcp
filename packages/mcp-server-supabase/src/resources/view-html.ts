/**
 * The HTML documents of the MCP Apps views.
 *
 * `@supabase/mcp-ui` builds each view into one self-contained document, which
 * tsup inlines as a string. The imports are dynamic so each document lands in
 * its own chunk: a server without apps never parses a view, and a
 * `resources/read` for one view does not load the others. The promise is
 * cached, so a view is read once per process and a failed read is retried.
 */

export type ViewName = 'create-branch' | 'create-project' | 'show-issues';

const loaders: Record<ViewName, () => Promise<{ default: string }>> = {
  'create-branch': () => import('@supabase/mcp-ui/create-branch.html'),
  'create-project': () => import('@supabase/mcp-ui/create-project.html'),
  'show-issues': () => import('@supabase/mcp-ui/show-issues.html'),
};

const loaded = new Map<ViewName, Promise<string>>();

/** The document of a view, read and inlined on first use. */
export function loadViewHtml(view: ViewName): Promise<string> {
  const cached = loaded.get(view);
  if (cached) return cached;

  const pending = loaders[view]().then(
    (module) => module.default,
    (error: unknown) => {
      // Do not cache a failure: the next read should try again.
      loaded.delete(view);
      throw error;
    }
  );
  loaded.set(view, pending);
  return pending;
}
