export const HOME_COLUMNS = 9

/**
 * Keep the original leading grid intact, then distribute overflow down each new column.
 * Keep rows separate when the final column has multiple empty cells.
 * @param apps Ordered applications in the full section.
 * @param rows Configured collapsed height in rows.
 * @param start First column to include.
 * @param columns Visible columns plus an optional partially visible trailing column.
 * @returns A bounded window into the grid, in display order.
 */
export function homeWindow<T>(
  apps: T[],
  rows: number,
  start: number,
  columns = HOME_COLUMNS
): T[][] {
  const result: T[][] = []
  for (let row = 0; row < rows; row++) {
    const cells: T[] = []
    for (let col = start; col < start + columns; col++) {
      const index =
        col < HOME_COLUMNS
          ? row * HOME_COLUMNS + col
          : HOME_COLUMNS * rows + (col - HOME_COLUMNS) * rows + row
      if (index < apps.length) cells.push(apps[index])
    }
    if (cells.length) result.push(cells)
  }
  return result
}
