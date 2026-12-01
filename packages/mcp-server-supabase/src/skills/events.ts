export type SkillsEvent =
  | Readonly<{
      type: 'cache_hit';
      stale: boolean;
      skillCount: number;
    }>
  | Readonly<{
      type: 'refresh_succeeded';
      background: boolean;
      durationMs: number;
      skillCount: number;
      fetchedArchives: number;
      reusedArchives: number;
    }>
  | Readonly<{
      type: 'refresh_failed';
      background: boolean;
      durationMs: number;
      message: string;
    }>
  | Readonly<{
      type: 'skill_skipped';
      skillName: string;
      reason: 'max_files' | 'max_bytes';
      actual: number;
      limit: number;
    }>;

export type SkillsEventHandler = (event: SkillsEvent) => void;

/**
 * Error constructed solely from fixed strings and validated fields (e.g. HTTP
 * status, SHA-256 hex digest) so its message is safe to forward to `onEvent`.
 */
export class SkillsRefreshError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SkillsRefreshError';
  }
}

export function sanitizeSkillsErrorMessage(error: unknown): string {
  if (error instanceof SkillsRefreshError) {
    return error.message;
  }
  if (error instanceof Error) {
    if (error.name === 'ZodError') {
      return 'skills index failed schema validation';
    }
    if (
      error.message === 'skills index fetch timed out' ||
      error.message === 'skill archive download timed out'
    ) {
      return error.message;
    }
  }
  return 'Skills refresh failed';
}

export function emitSkillsEvent(
  onEvent: SkillsEventHandler | undefined,
  event: SkillsEvent
): void {
  if (!onEvent) return;
  try {
    const result: unknown = onEvent(event);
    if (
      typeof result === 'object' &&
      result !== null &&
      'then' in result &&
      typeof (result as PromiseLike<unknown>).then === 'function'
    ) {
      void Promise.resolve(result).catch(() => {});
    }
  } catch {
    // Observability callbacks must never break skills serving.
  }
}
