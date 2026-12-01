export type SkillsEvent =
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
    }>;

export type SkillsEventHandler = (event: SkillsEvent) => void;

/** Refresh failure whose message is built from fixed strings, so it is safe to log. */
export class SkillsRefreshError extends Error {
  override name = 'SkillsRefreshError';
}

export function emitSkillsEvent(
  onEvent: SkillsEventHandler | undefined,
  event: SkillsEvent
): void {
  try {
    onEvent?.(event);
  } catch {
    // Observability callbacks must never break skills serving.
  }
}
