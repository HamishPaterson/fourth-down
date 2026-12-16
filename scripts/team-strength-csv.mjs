// One CSV line into cells. Play descriptions hold commas and doubled quotes but no line breaks.
export function splitCsvLine(line) {
  const cells = [];
  let quoted = false, start = 0;
  for (let i = 0; i <= line.length; i += 1) {
    const at = line.charCodeAt(i);
    if (at === 34) quoted = !quoted;
    else if (i === line.length || (at === 44 && !quoted)) {
      const cell = line.slice(start, i);
      cells.push(cell.charCodeAt(0) === 34 ? cell.slice(1, -1).replace(/""/g, '"') : cell);
      start = i + 1;
    }
  }
  return cells;
}
