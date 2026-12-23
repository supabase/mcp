import { useId, useState } from 'react';
import {
  type ChartPoint,
  chartPoints,
  formatTicks,
  hitAreas,
  labelsThatFit,
  labelStep,
  lineRuns,
  niceScale,
  tickPlacement,
  tickText,
  truncateLabel,
  xPositions,
} from './chart-layout';
import type { ChartType } from './DisplayOptions';

const WIDTH = 640;
const HEIGHT = 220;
const MARGIN = { top: 8, right: 8, bottom: 26 };
/** The most points that still get a dot on a line. */
const MAX_DOTS = 30;
const MAX_BAR_WIDTH = 48;
const TOOLTIP_HEIGHT = 36;
const TOOLTIP_GAP = 8;
/** Roughly the width of one character of an axis label or the tooltip, in view units. */
const CHAR_WIDTH = 6.5;
/** The tooltip's inset from its box. */
const TOOLTIP_PADDING = 8;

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
  const [hovered, setHovered] = useState<number>();
  const { points, omitted } = chartPoints(rows, x, y);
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
  if (!scale) {
    return (
      <div data-slot="status">
        <p>The values in {y} are too large to chart.</p>
      </div>
    );
  }
  const tickLabels = formatTicks(scale.ticks);
  const left = 12 + CHAR_WIDTH * Math.max(...tickLabels.map((l) => l.length));
  const plotWidth = WIDTH - left - MARGIN.right;
  const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom;

  const band = plotWidth / points.length;
  // A line of dates is spaced by time; everything else by equal slots.
  const isByTime =
    type === 'line' && points.every((point) => point.time !== undefined);
  const xs = xPositions(points, left, plotWidth, isByTime);
  const centerX = (index: number) => xs[index] ?? left;
  const posY = (value: number) =>
    MARGIN.top + (plotHeight * (scale.max - value)) / (scale.max - scale.min);
  const zeroY = posY(0);
  const areas = hitAreas(
    xs,
    points.map((point) => posY(point.value ?? 0)),
    {
      left,
      right: left + plotWidth,
      top: MARGIN.top,
      bottom: MARGIN.top + plotHeight,
    }
  );

  // Bars label every nth slot: as many as fit side by side, at most 8.
  const widest = Math.max(...points.map((point) => tickText(point).length));
  const step = labelStep(
    points.length,
    Math.min(8, Math.floor(plotWidth / (CHAR_WIDTH * widest + 8)))
  );
  const labelled = isByTime
    ? labelsThatFit(
        xs,
        points.map(tickText),
        (label) => CHAR_WIDTH * label.length
      )
    : undefined;
  const typeName = type === 'bar' ? 'Bar' : 'Line';
  const title = `${typeName} chart of ${y} by ${x}`;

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
                data-active={hovered === index ? '' : undefined}
                x={centerX(index) - width / 2}
                y={Math.min(posY(point.value), zeroY)}
                width={width}
                height={Math.abs(zeroY - posY(point.value))}
                rx={2}
              ></rect>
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
                  ></circle>
                ) : null
              )}
            </g>
          ))}

        {points.map((point, index) => {
          if (labelled ? !labelled.has(index) : index % step !== 0) return null;
          const label = tickText(point);
          // Centred under its slot, unless that would run past the canvas
          // (the first or last slots): then it starts or ends at the edge, and
          // is not clipped.
          const { x, anchor } = tickPlacement(
            centerX(index),
            CHAR_WIDTH * label.length,
            WIDTH
          );
          return (
            <text
              // biome-ignore lint/suspicious/noArrayIndexKey: points are positional and never reorder
              key={index}
              data-slot="tick"
              x={x}
              y={HEIGHT - MARGIN.bottom + 14}
              textAnchor={anchor}
            >
              {label}
            </text>
          );
        })}
        {hovered !== undefined && (
          <Tooltip
            point={points[hovered]}
            x={centerX(hovered)}
            top={MARGIN.top}
            anchorY={posY(points[hovered]?.value ?? 0)}
            zeroY={zeroY}
            bounds={{ left, right: WIDTH - MARGIN.right }}
            showDot={type === 'line'}
          />
        )}
        {points.map((point, index) => (
          <rect
            // biome-ignore lint/suspicious/noArrayIndexKey: points are positional and never reorder
            key={index}
            data-slot="hit"
            x={areas[index]?.x}
            y={areas[index]?.y}
            width={areas[index]?.width}
            height={areas[index]?.height}
            onPointerEnter={() => setHovered(index)}
            onPointerLeave={() => setHovered(undefined)}
          />
        ))}
      </svg>
      {omitted > 0 && (
        <p data-slot="chart-note">
          {omitted === 1
            ? "1 row with no date isn't charted."
            : `${omitted} rows with no date aren't charted.`}
        </p>
      )}
    </div>
  );
}

/** The hovered slot's guide, and a box with its label and value above it. */
function Tooltip({
  point,
  x,
  top,
  anchorY,
  zeroY,
  bounds,
  showDot,
}: {
  point: ChartPoint | undefined;
  x: number;
  top: number;
  anchorY: number;
  zeroY: number;
  bounds: { left: number; right: number };
  showDot: boolean;
}) {
  if (!point) return null;
  // A date's full text is kept: it is what tells two ticks apart.
  const label =
    point.time === undefined ? truncateLabel(point.label, 24) : point.label;
  const value =
    point.value === null
      ? 'No value'
      : point.value.toLocaleString('en', { maximumFractionDigits: 20 });
  const width =
    CHAR_WIDTH * Math.max(label.length, value.length) + 2 * TOOLTIP_PADDING;
  const boxX = Math.min(
    Math.max(x - width / 2, bounds.left),
    bounds.right - width
  );
  const aboveY = Math.min(anchorY, zeroY) - TOOLTIP_HEIGHT - TOOLTIP_GAP;
  // Above the point; below the top of the chart there is no room, so overlap it.
  const boxY = Math.max(aboveY, top);

  return (
    <g data-slot="tooltip" pointer-events="none">
      <line
        data-slot="guide"
        x1={x}
        x2={x}
        y1={top}
        y2={HEIGHT - MARGIN.bottom}
      />
      {showDot && point.value !== null && (
        <circle data-slot="dot" data-active="" cx={x} cy={anchorY} r={4} />
      )}
      <rect
        data-slot="tooltip-box"
        x={boxX}
        y={boxY}
        width={width}
        height={TOOLTIP_HEIGHT}
        rx={4}
      />
      <text data-slot="tooltip-label" x={boxX + TOOLTIP_PADDING} y={boxY + 14}>
        {label}
      </text>
      <text data-slot="tooltip-value" x={boxX + TOOLTIP_PADDING} y={boxY + 28}>
        {value}
      </text>
    </g>
  );
}
