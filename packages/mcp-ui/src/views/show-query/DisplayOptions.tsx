import { type ComponentType, useEffect, useId, useRef, useState } from 'react';
import {
  BarChartIcon,
  type IconProps,
  SlidersIcon,
  TableIcon,
} from '../../shared/icons';

/** How the rows are shown. */
export type Display = 'table' | 'chart';

const OPTIONS: {
  value: Display;
  label: string;
  Icon: ComponentType<IconProps>;
}[] = [
  { value: 'table', label: 'Table', Icon: TableIcon },
  { value: 'chart', label: 'Chart', Icon: BarChartIcon },
];

/**
 * The header's button for choosing how the rows are shown, and the panel it
 * opens, centred under the button. It closes on a choice, on Escape and on a press outside.
 */
export function DisplayOptions({
  value,
  onChange,
}: {
  value: Display;
  onChange: (value: Display) => void;
}) {
  const panelId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        !panelRef.current?.contains(target) &&
        !triggerRef.current?.contains(target)
      ) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setIsOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  return (
    <span data-slot="display-options">
      <button
        ref={triggerRef}
        type="button"
        className="ghost"
        data-size="sm"
        data-slot="toggle-options"
        aria-expanded={isOpen}
        aria-controls={panelId}
        aria-label="Display options"
        title="Display options"
        onClick={() => setIsOpen(!isOpen)}
      >
        <SlidersIcon />
      </button>
      {isOpen && (
        <div
          ref={panelRef}
          id={panelId}
          role="group"
          aria-label="Show results as"
          data-slot="options"
        >
          {OPTIONS.map(({ value: option, label, Icon }) => (
            <button
              key={option}
              type="button"
              data-size="sm"
              data-slot="option"
              aria-pressed={value === option}
              onClick={() => {
                onChange(option);
                setIsOpen(false);
              }}
            >
              <Icon />
              {label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
