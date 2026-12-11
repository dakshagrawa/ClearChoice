import { expect, it } from 'vitest';
import { detectPreselectedAddons } from '../core/detector';
import { findingSources } from '../core/source-provenance';
import { buildFindingBatchWithSources, buildLiveFindingBatchWithSources } from './candidates';

const marker = 'SyntheticQzxAd';
const variants = [
  ['ordinary name with recurring cost', 'VIP offer', 'Monthly cost', 1],
  ['credential label ending before linked price source', 'Access token:', marker, 0],
  ['password label ending before linked price source', 'Password:', marker, 0],
  ['missing credential delimiter is not a credential assignment', 'Password guidance', 'Monthly cost', 1],
] as const;

it.each(variants)('uses naturally recorded producer sources: %s', async (_name, name, pricePrefix, admitted) => {
  const root = document.createElement('div');
  root.innerHTML = `<input type="checkbox" checked aria-labelledby="name" aria-describedby="price"><span id="name">${name}</span><span id="price">${pricePrefix} $8 per month</span>`;
  Object.defineProperty(root.querySelector('input')!, 'value', { get() { throw new Error('form value read'); } });
  const findings = detectPreselectedAddons(root);
  expect(findings.length).toBe(1);
  if (findings.length !== 1) return;
  const captured = findingSources(findings[0]);
  expect(captured?.length).toBe(2);
  const v2 = await buildFindingBatchWithSources(findings, 'test');
  const v3 = await buildLiveFindingBatchWithSources(findings, 'test');
  const counts = [v2.batch.findings.length, v3.batch.findings.length];
  const leak = [v2.batch, v3.batch].map(batch => JSON.stringify(batch).includes(marker));
  expect({ counts, leak }).toEqual({ counts: [admitted, admitted], leak: [false, false] });
});
