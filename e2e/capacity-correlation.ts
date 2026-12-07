// Test-only: correlate bounded read-only debugger projections, never raw replies.
function ownData(input: unknown, keys: readonly string[]) {
  if (typeof input !== 'object' || input === null || Array.isArray(input)
    || Reflect.ownKeys(input).length !== keys.length) return undefined;
  const data: Record<string, unknown> = {};
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(input, key);
    if (!field || !Object.hasOwn(field, 'value')) return undefined;
    data[key] = field.value;
  }
  return data;
}

export function isCorrelatedCapacityRefusal(worker: unknown, content: unknown,
  expected: { origin: string; generation: number; count: 1 | 2 }): boolean {
  const branch = ownData(worker, ['requestId', 'candidateCount', 'retainedCount', 'matches']);
  const original = ownData(content, ['requestId', 'origin', 'generation', 'findings', 'pending', 'aborted', 'reply']);
  const reply = ownData(original?.reply, ['ok', 'error']);
  return !!branch && !!original && !!reply
    && typeof branch.requestId === 'string' && /^[a-f0-9]{32}$/.test(branch.requestId)
    && original.requestId === branch.requestId && original.origin === expected.origin
    && Number.isSafeInteger(expected.generation) && expected.generation > 0 && original.generation === expected.generation
    && branch.candidateCount === 501 && branch.matches === true
    && (expected.count === 1 || expected.count === 2)
    && branch.retainedCount === expected.count && original.findings === expected.count
    && original.pending === true && original.aborted === false
    && reply.ok === false && reply.error === 'request-failed';
}
