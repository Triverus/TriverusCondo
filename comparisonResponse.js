// Whitespace is legal before a JSON object. Keep slow, authenticated comparisons
// active through idle proxies without changing the JSON contract for the client.
export function comparisonResponse(res, enabled, intervalMs = 15000) {
  if (!enabled) return payload => res.status(200).json(payload);
  res.status(200).set({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store, no-transform',
    'X-Accel-Buffering': 'no',
  });
  const pulse = () => {
    if (!res.destroyed && !res.writableEnded && !res.writableNeedDrain) res.write('\n');
  };
  const timer = setInterval(pulse, intervalMs);
  res.once('close', () => clearInterval(timer));
  pulse();
  return payload => {
    clearInterval(timer);
    if (!res.destroyed && !res.writableEnded) res.end(JSON.stringify(payload));
  };
}
