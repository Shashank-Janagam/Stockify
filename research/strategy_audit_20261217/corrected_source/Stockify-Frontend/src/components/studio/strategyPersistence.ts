type Rule = { operator?: string; conditions?: Rule[]; indicator?: string; comparison?: string; value?: unknown };

function checkGroup(group: Rule, depth = 0): void {
  if (depth > 12 || !['AND', 'OR'].includes(group?.operator ?? '') ||
      !Array.isArray(group.conditions) || !group.conditions.length) {
    throw new Error('Each buy and sell group needs at least one condition.');
  }
  for (const item of group.conditions) {
    if (item?.operator) {
      checkGroup(item, depth + 1);
    } else if (!item?.indicator || !['>', '<', '>=', '<=', '==', '!=', 'crosses_above', 'crosses_below'].includes(item.comparison ?? '') ||
        (!Number.isFinite(item.value) && !(item.value as Rule)?.indicator)) {
      throw new Error('Check the indicator, comparison and value in each condition.');
    }
  }
}

export function validateStrategy(data: Record<string, any>) {
  if (!data.name?.trim() || !Array.isArray(data.tickers) || !data.tickers.length)
    throw new Error('Enter a name and select at least one ticker.');
  if (!Number.isFinite(data.capital) || data.capital <= 0) throw new Error('Enter positive capital.');
  if (data.startDate && data.endDate && data.startDate > data.endDate)
    throw new Error('Start date must be on or before end date.');
  if (data.stopLossType !== 'none' && !(data.stopLossPct > 0 && data.stopLossPct <= 100))
    throw new Error('Stop loss must be above 0% and at most 100%.');
  for (const key of ['buyDsl', 'sellDsl']) {
    let group;
    try { group = JSON.parse(data[key]); }
    catch { throw new Error('Invalid ' + key.slice(0, -3) + ' JSON. Check the JSON editor.'); }
    checkGroup(group);
  }
}

export async function persistStrategy(host: string, data: Record<string, any>, id?: string | null) {
  validateStrategy(data);
  const response = await fetch(host + '/api/paperbull/strategy' + (id ? '/' + encodeURIComponent(id) : ''), {
    method: id ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(15000),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.success !== true || !(id || result.id)) {
    throw new Error(result?.message || result?.error || 'Save could not be verified. Check your saved strategies.');
  }
  return { ...data, _id: id || result.id };
}
