import { useId } from 'react';
import {
  chartPoints,
  formatTick,
  labelStep,
  lineRuns,
  MAX_CHART_POINTS,
  niceScale,
  truncateLabel,
} from './chart-layout';
import type { ChartType } from './DisplayOptions';

const WIDTH = 640;
const HEIGHT = 220;
const MARGIN = { top: 8, right: 8, bottom: 26 };
/** The most points that still get a dot on a line. */
const MAX_DOTS = 30;
const MAX_BAR_WIDTH = 48;
/** Roughly the width of one character of a tick label, in view units. */
const CHAR_WIDTH = 6.5;

/** A bar or line chart of one column against another, drawn as SVG. */
export function Chart({
  rows,
  type,
  x,
  y,
}: {
  rows: readonly Record<string, unknown>[];
  type: ChartType;
  x: string;
  y: string;
}) {
  const titleId = useId();
  const { points, total } = chartPoints(rows, x, y);
  const values = points.flatMap((point) =>
    point.value === null ? [] : [point.value]
  );

  if (values.length === 0) {
    return (
      <div data-slot="status">
        <p>No numbers to chart in {y}.</p>
      </div>
    );
  }

  const scale = niceScale(values);
  const tickLabels = scale.ticks.map(formatTick);
  const left = 12 + CHAR_WIDTH * Math.max(...tickLabels.map((l) => l.length));
  const plotWidth = WIDTH - left - MARGIN.right;
  const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom;

  const band = plotWidth / points.length;
  const centerX = (index: number) => left + (index + 0.5) * band;
  const posY = (value: number) =>
    MARGIN.top + (plotHeight * (scale.max - value)) / (scale.max - scale.min);
  const zeroY = posY(0);

  const step = labelStep(points.length);
  const typeName = type === 'bar' ? 'Bar' : 'Line';
  const title = `${typeName} chart of ${y} by ${x}`;
  const notes = [
    total > MAX_CHART_POINTS
      ? `Showing the first ${MAX_CHART_POINTS} of ${total} rows.`
      : undefined,
  ].filter(Boolean);

  return (
    <div data-slot="chart">
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-labelledby={titleId}
      >
        <title id={titleId}>{title}</title>
        {scale.ticks.map((tick, index) => (
          <g key={tick}>
            <line
              data-slot="gridline"
              data-zero={tick === 0 ? '' : undefined}
              x1={left}
              x2={WIDTH - MARGIN.right}
              y1={posY(tick)}
              y2={posY(tick)}
            />
            <text
              data-slot="tick"
              x={left - 6}
              y={posY(tick)}
              textAnchor="end"
              dominantBaseline="middle"
            >
              {tickLabels[index]}
            </text>
          </g>
        ))}

        {type === 'bar' &&
          points.map((point, index) => {
            if (point.value === null) return null;
            const width = Math.min(band * 0.7, MAX_BAR_WIDTH);
            return (
              <rect
                // biome-ignore lint/suspicious/noArrayIndexKey: points are positional and never reorder
                key={index}
                data-slot="bar"
                x={centerX(index) - width / 2}
                y={Math.min(posY(point.value), zeroY)}
                width={width}
                height={Math.abs(zeroY - posY(point.value))}
                rx={2}
              >
                <title>{`${point.label}: ${point.value}`}</title>
              </rect>
            );
          })}

        {type === 'line' &&
          lineRuns(points).map((run) => (
            <g key={run[0]?.index}>
              {run.length > 1 && (
                <polyline
                  data-slot="line"
                  points={run
                    .map(
                      ({ index, value }) => `${centerX(index)},${posY(value)}`
                    )
                    .join(' ')}
                />
              )}
              {run.map(({ index, value }) =>
                // A lone point has no line to show it, so it always gets a dot.
                points.length <= MAX_DOTS || run.length === 1 ? (
                  <circle
                    key={index}
                    data-slot="dot"
                    cx={centerX(index)}
                    cy={posY(value)}
                    r={3}
                  >
                    <title>{`${points[index]?.label}: ${value}`}</title>
                  </circle>
                ) : null
              )}
            </g>
          ))}

        {points.map(
          (point, index) =>
            index % step === 0 && (
              <text
                // biome-ignore lint/suspicious/noArrayIndexKey: points are positional and never reorder
                key={index}
                data-slot="tick"
                x={centerX(index)}
                y={HEIGHT - MARGIN.bottom + 14}
                textAnchor="middle"
              >
                {truncateLabel(point.label)}
              </text>
            )
        )}
      </svg>
      {notes.length > 0 && <p data-slot="chart-note">{notes.join(' ')}</p>}
    </div>
  );
}
