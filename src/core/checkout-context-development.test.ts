// @vitest-environment jsdom
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { assessCheckoutContext, classifyCheckoutContext } from './context';

it('measures the development corpus without changing labels', () => {
  const cases = JSON.parse(readFileSync('qa/recognition/development-cases.json', 'utf8')) as Array<{id: string; label: 'positive' | 'negative' | 'ambiguous'; markup: string}>;
  expect(cases).toHaveLength(90);
  expect(new Set(cases.map(item => item.id)).size).toBe(90);
  const rows = cases.map(item => {
    document.body.innerHTML = item.markup;
    const assessment = assessCheckoutContext(document.body);
    return { id: item.id, label: item.label, status: assessment.status, reason: assessment.reason, legacy: classifyCheckoutContext(document.body) };
  });
  const count = (label: string, status: string) => rows.filter(row => row.label === label && row.status === status).length;
  const tp = count('positive', 'supported');
  const fp = count('negative', 'supported');
  const positives = rows.filter(row => row.label === 'positive').length;
  const negatives = rows.filter(row => row.label === 'negative').length;
  const ambiguous = rows.filter(row => row.label === 'ambiguous').length;
  const report = { total: rows.length, positives, negatives, ambiguous, tp, fp, precision: tp / (tp + fp), recall: tp / positives, specificity: (negatives - fp) / negatives, uncertainByClass: { positive: count('positive', 'uncertain'), negative: count('negative', 'uncertain'), ambiguous: count('ambiguous', 'uncertain') }, ambiguousUncertainRate: count('ambiguous', 'uncertain') / ambiguous, falsePositiveIds: rows.filter(row => row.label === 'negative' && row.status === 'supported').map(row => row.id), rows };
  writeFileSync('qa/recognition/development-results.json', `${JSON.stringify(report, null, 2)}\n`);
  expect(rows.every(row => row.legacy === (row.status === 'supported' ? 'supported' : 'unsupported'))).toBe(true);
});
