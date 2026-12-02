import {
  createContext,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
} from 'react';

/** `polite` waits for the screen reader to finish; `assertive` interrupts. */
export type Politeness = 'polite' | 'assertive';

export type AnnouncerHandle = {
  announce(message: string, politeness?: Politeness): void;
  /**
   * Empties the region if `message` is still the last one announced there,
   * so a message that no longer holds doesn't linger in it.
   */
  clear(message: string, politeness?: Politeness): void;
};

/**
 * Screen reader live regions, hidden visually. Screen readers only announce
 * changes to a live region that was already in the DOM, so these are rendered
 * once, empty, and only their text is changed, through the handle.
 */
export function Announcer({ ref }: { ref: Ref<AnnouncerHandle> }) {
  const polite = useRef<HTMLDivElement>(null);
  const assertive = useRef<HTMLDivElement>(null);
  const pending = useRef<Record<Politeness, number | undefined>>({
    polite: undefined,
    assertive: undefined,
  });
  // The last message announced in each region, shown or pending.
  const latest = useRef<Record<Politeness, string | undefined>>({
    polite: undefined,
    assertive: undefined,
  });
  const regionOf = (politeness: Politeness) =>
    (politeness === 'assertive' ? assertive : polite).current;
  const cancelPending = (politeness: Politeness) => {
    const previous = pending.current[politeness];
    if (previous !== undefined) cancelAnimationFrame(previous);
    pending.current[politeness] = undefined;
  };

  useImperativeHandle(
    ref,
    () => ({
      announce(message, politeness = 'polite') {
        const region = regionOf(politeness);
        if (!region) return;
        // Clear, then set on the next frame, so a message that repeats the
        // previous one is still announced. A newer message replaces a pending
        // one.
        cancelPending(politeness);
        region.textContent = '';
        latest.current[politeness] = message;
        pending.current[politeness] = requestAnimationFrame(() => {
          region.textContent = message;
        });
      },
      clear(message, politeness = 'polite') {
        const region = regionOf(politeness);
        if (!region || latest.current[politeness] !== message) return;
        cancelPending(politeness);
        region.textContent = '';
        latest.current[politeness] = undefined;
      },
    }),
    []
  );

  return (
    <>
      <div ref={polite} className="sr-only" role="status" />
      <div ref={assertive} className="sr-only" role="alert" />
    </>
  );
}

const AnnounceContext = createContext<AnnouncerHandle | null>(null);

/**
 * Mounts the view's one `Announcer` before anything else renders and gives
 * descendants its `announce` through `useAnnounce`.
 */
export function AnnouncerProvider({ children }: { children: ReactNode }) {
  const handle = useRef<AnnouncerHandle>(null);
  const announce = useCallback<AnnouncerHandle['announce']>(
    (message, politeness) => handle.current?.announce(message, politeness),
    []
  );
  const clear = useCallback<AnnouncerHandle['clear']>(
    (message, politeness) => handle.current?.clear(message, politeness),
    []
  );
  const value = useMemo(() => ({ announce, clear }), [announce, clear]);

  return (
    <AnnounceContext value={value}>
      <Announcer ref={handle} />
      {children}
    </AnnounceContext>
  );
}

function useAnnouncer() {
  const handle = useContext(AnnounceContext);
  if (!handle) throw new Error('useAnnounce needs an AnnouncerProvider');
  return handle;
}

/** `announce(message, politeness)`. Call it from events or effects. */
export function useAnnounce() {
  return useAnnouncer().announce;
}

/**
 * Announces `message` whenever it changes, for text derived from state (e.g.
 * the current step). Nothing is announced while it is empty. When the message
 * changes or goes away, the old one is cleared from its region unless
 * something else was announced there since, so an alert for a failure that
 * has recovered doesn't linger. For events, such as a button's result, call
 * `useAnnounce()` from the handler instead, so a repeated result is announced
 * again.
 */
export function useAnnouncement(
  message: string | undefined,
  politeness: Politeness = 'polite'
) {
  const { announce, clear } = useAnnouncer();
  useEffect(() => {
    if (!message) return;
    announce(message, politeness);
    return () => clear(message, politeness);
  }, [announce, clear, message, politeness]);
}
