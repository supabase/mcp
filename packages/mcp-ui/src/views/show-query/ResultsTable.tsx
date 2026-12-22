import { columnsOf, formatCell } from './format-cell';

/**
 * A query's rows. The region scrolls (a result can be wide), so it is
 * focusable for keyboard users and named for screen readers.
 */
export function ResultsTable({
  rows,
  label,
}: {
  rows: readonly Record<string, unknown>[];
  /** Names the region, e.g. the query's title. */
  label: string;
}) {
  const columns = columnsOf(rows);
  return (
    <div data-slot="scroll" role="region" aria-label={label} tabIndex={0}>
      <table className="results-table">
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col" data-slot="column" title={column}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            // Rows have no identity of their own, and are never reordered.
            <tr key={index}>
              {columns.map((column) => {
                const { text, kind } = formatCell(row[column]);
                return (
                  <td
                    key={column}
                    data-slot="cell"
                    data-kind={kind}
                    title={text}
                  >
                    {text}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
