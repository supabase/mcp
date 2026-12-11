import {
  type ComponentType,
  type Ref,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import {
  BarChartIcon,
  type IconProps,
  LineChartIcon,
  SlidersIcon,
  TableIcon,
} from '../../shared/icons';

/** How the rows are shown. */
export type Display = 'table' | 'chart';

export type ChartType = 'bar' | 'line';

/** What a chart plots: its kind, and the columns on each axis. */
export type ChartSettings = { type: ChartType; x?: string; y?: string };

type Choice<T extends string> = {
  value: T;
  label: string;
  Icon: ComponentType<IconProps>;
};

const DISPLAYS: Choice<Display>[] = [
  { value: 'table', label: 'Table', Icon: TableIcon },
  { value: 'chart', label: 'Chart', Icon: BarChartIcon },
];

const CHART_TYPES: Choice<ChartType>[] = [
  { value: 'bar', label: 'Bar', Icon: BarChartIcon },
  { value: 'line', label: 'Line', Icon: LineChartIcon },
];

/** The header's button that shows or hides the display options. */
function DisplayOptionsToggle({
  ref,
  isOpen,
  controlsId,
  onToggle,
}: {
  ref?: Ref<HTMLButtonElement>;
  isOpen: boolean;
  /** The ID of the panel it shows. */
  controlsId: string;
  onToggle: () => void;
}) {
  return (
    <button
      ref={ref}
      type="button"
      className="ghost"
      data-size="sm"
      data-slot="toggle-options"
      aria-expanded={isOpen}
      aria-controls={controlsId}
      aria-label="Display options"
      title="Display options"
      onClick={onToggle}
    >
      <SlidersIcon />
    </button>
  );
}

/**
 * The header's button for choosing how the rows are shown, and the panel it
 * opens under the header, at its end. The panel floats, and a view cannot draw
 * outside its own frame, so the view keeps a minimum height that holds it (see
 * view.css). It stays open while the user chooses, and closes on Escape and on
 * a press outside.
 */
export function DisplayOptions(props: Omit<PanelProps, 'id' | 'ref'>) {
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
    <>
      <DisplayOptionsToggle
        ref={triggerRef}
        isOpen={isOpen}
        controlsId={panelId}
        onToggle={() => setIsOpen(!isOpen)}
      />
      {isOpen && <DisplayOptionsPanel ref={panelRef} id={panelId} {...props} />}
    </>
  );
}

type PanelProps = {
  id: string;
  ref?: Ref<HTMLDivElement>;
  value: Display;
  onChange: (value: Display) => void;
  chart: ChartSettings;
  /** Every column of the rows: the choices for X. */
  columns: string[];
  /** The columns a chart can plot: the choices for Y. */
  numericColumns: string[];
  onChartChange: (chart: ChartSettings) => void;
};

/** How the rows are shown: table or chart, and for a chart its type and axes. */
function DisplayOptionsPanel({
  id,
  ref,
  value,
  onChange,
  chart,
  columns,
  numericColumns,
  onChartChange,
}: PanelProps) {
  const typeLabelId = useId();
  const xId = useId();
  const yId = useId();

  return (
    <div ref={ref} id={id} data-slot="options">
      <ChoiceGroup
        label="Show results as"
        choices={DISPLAYS}
        value={value}
        onChange={onChange}
        span="full"
      />
      {value === 'chart' && (
        <>
          <span id={typeLabelId} data-slot="field-label">
            Chart type
          </span>
          <ChoiceGroup
            labelledBy={typeLabelId}
            choices={CHART_TYPES}
            value={chart.type}
            onChange={(type) => onChartChange({ ...chart, type })}
          />
          <label htmlFor={xId} data-slot="field-label">
            X axis
          </label>
          <span data-slot="select-field">
            <select
              id={xId}
              data-slot="select"
              value={chart.x ?? ''}
              onChange={(event) =>
                onChartChange({ ...chart, x: event.target.value })
              }
            >
              {columns.map((column) => (
                <option key={column} value={column}>
                  {column}
                </option>
              ))}
            </select>
          </span>
          <label htmlFor={yId} data-slot="field-label">
            Y axis
          </label>
          <span data-slot="select-field">
            <select
              id={yId}
              data-slot="select"
              value={chart.y ?? ''}
              disabled={numericColumns.length === 0}
              onChange={(event) =>
                onChartChange({ ...chart, y: event.target.value })
              }
            >
              {numericColumns.length === 0 && (
                <option value="">No numeric columns</option>
              )}
              {numericColumns.map((column) => (
                <option key={column} value={column}>
                  {column}
                </option>
              ))}
            </select>
          </span>
        </>
      )}
    </div>
  );
}

/** Equal buttons, one pressed. */
function ChoiceGroup<T extends string>({
  label,
  labelledBy,
  choices,
  value,
  onChange,
  span,
}: {
  label?: string;
  labelledBy?: string;
  choices: Choice<T>[];
  value: T;
  onChange: (value: T) => void;
  /** `full` runs the group across both columns of the panel. */
  span?: 'full';
}) {
  return (
    <div
      role="group"
      aria-label={label}
      aria-labelledby={labelledBy}
      data-slot="choices"
      data-span={span}
    >
      {choices.map(({ value: choice, label: text, Icon }) => (
        <button
          key={choice}
          type="button"
          data-size="sm"
          data-slot="option"
          aria-pressed={value === choice}
          onClick={() => onChange(choice)}
        >
          <Icon />
          {text}
        </button>
      ))}
    </div>
  );
}
