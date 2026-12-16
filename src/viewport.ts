type Range = { from: number; to: number };
export type Viewport = {
  anchor: number | 'latest';
  offsets: Range;
  prices: Range | null;
};

// Logical indices move when a provider rolls its history window. Keep offsets
// relative to an actual candle, including fractional bars and empty right space.
export function captureViewport(times: number[], range: Range, prices: Range | null): Viewport {
  const last = times.length - 1;
  const follows = range.to >= last;
  const index = follows ? last : Math.max(0, Math.round((range.from + range.to) / 2));
  return {
    anchor: follows ? 'latest' : times[index],
    offsets: { from: range.from - index, to: range.to - index },
    prices,
  };
}

export function projectViewport(times: number[], view: Viewport) {
  const { anchor, offsets } = view;
  const last = times.length - 1;
  const index = anchor === 'latest' ? last : times.findIndex(time => time >= anchor);
  const center = index < 0 ? last : index;
  const from = Math.max(0, center + offsets.from);
  const clipped = index < 0 || (anchor !== 'latest' && (times[center] !== anchor || center + offsets.from < -0.001));
  return { range: { from, to: from + (offsets.to - offsets.from) }, clipped };
}
