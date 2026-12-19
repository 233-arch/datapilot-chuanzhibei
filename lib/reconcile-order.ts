function magnitude(delta: string) {
  const unsigned = delta.startsWith("-") ? delta.slice(1) : delta;
  const separator = unsigned.indexOf(".");
  return { integerDigits: separator < 0 ? unsigned.length : separator, unsigned };
}

// Reconciliation deltas are canonical fixed-point strings. Comparing their
// magnitude directly also handles totals beyond an individual cell's precision.
export function orderByReconcileDifference<T>(entries: readonly T[], difference: (entry: T) => string | undefined): T[] {
  return entries.map((entry, position) => {
    const delta = difference(entry);
    return { entry, position, amount: delta === undefined ? null : magnitude(delta) };
  }).sort((a, b) => {
    if (!a.amount || !b.amount) return Number(!!b.amount) - Number(!!a.amount) || a.position - b.position;
    return b.amount.integerDigits - a.amount.integerDigits ||
      (a.amount.unsigned < b.amount.unsigned ? 1 : a.amount.unsigned > b.amount.unsigned ? -1 : 0) || a.position - b.position;
  }).map(({ entry }) => entry);
}
