type Triple = readonly [number, number, number];

const parse = (version: string): Triple | undefined => {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(version);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
};

/** The minimum from an `engines.node` range of the form `>=X.Y.Z`. */
export const minimumNode = (range: string): string => {
  const parsed = parse(range);
  if (!parsed) throw new Error(`Unsupported engines.node range: ${range}`);
  return parsed.join('.');
};

export const isAtLeast = (current: string, minimum: string): boolean => {
  const a = parse(current);
  const b = parse(minimum);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i]! !== b[i]!) return a[i]! > b[i]!;
  }
  return true;
};
