import { type ComponentType, useId } from 'react';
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
export function DisplayOptionsToggle({
  isOpen,
  controlsId,
  onToggle,
}: {
  isOpen: boolean;
  /** The ID of the panel it shows. */
  controlsId: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className="ghost"
      data-size="sm"
      data-slot="toggle-options"
      aria-expanded={isOpen}
      aria-controls={isOpen ? controlsId : undefined}
      aria-label="Display options"
      title="Display options"
      onClick={onToggle}
    >
      <SlidersIcon />
    </button>
  );
}

type PanelProps = {
  id: string;
  value: Display;
  onChange: (value: Display) => void;
  chart: ChartSettings;
  /** Every column of the rows: the choices for X. */
  columns: string[];
  /** The columns a chart can plot: the choices for Y. */
  numericColumns: string[];
  onChartChange: (chart: ChartSettings) => void;
};

/**
 * How the rows are shown: table or chart, and for a chart its type and axes.
 * It sits in the flow beside the results (below them when the view is narrow),
 * as hosts clip a view at its frame and discourage floating layers. It stays open
 * while the user chooses.
 */
export function DisplayOptionsPanel({
  id,
  value,
  onChange,
  chart,
  columns,
  numericColumns,
  onChartChange,
}: PanelProps) {
  const titleId = useId();
  const typeLabelId = useId();
  const xId = useId();
  const yId = useId();

  return (
    <div id={id} data-slot="options" role="group" aria-labelledby={titleId}>
      <h3 id={titleId} data-slot="options-title">
        Display options
      </h3>
      <ChoiceGroup
        label="Show results as"
        choices={DISPLAYS}
        value={value}
        onChange={onChange}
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
}: {
  label?: string;
  labelledBy?: string;
  choices: Choice<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      aria-labelledby={labelledBy}
      data-slot="choices"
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
