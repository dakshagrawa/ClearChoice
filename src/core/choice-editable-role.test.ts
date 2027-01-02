import { afterEach, expect, it, vi } from 'vitest';
import { observeChoiceSize } from './checkout-choice-measurement';

afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

function fixture() {
  const ancestor = document.createElement('section');
  const group = document.createElement('fieldset');
  const legend = document.createElement('legend');
  const wrapper = document.createElement('span');
  wrapper.textContent = 'Synthetic choice prompt';
  legend.append(wrapper);
  group.append(legend);
  for (const word of ['Premium', 'Standard']) {
    const label = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio'; radio.name = 'synthetic-choice';
    label.append(radio, word);
    group.append(label);
  }
  ancestor.append(group);
  document.body.append(ancestor);
  // Count reads without returning any original subtree text or a field value.
  const legendRead = vi.fn(() => 'Synthetic choice prompt');
  Object.defineProperty(legend, 'textContent', { get: legendRead, configurable: true });
  return { ancestor, group, legend, wrapper, legendRead };
}

it.each([
  ['ancestor', 'textbox\tnote'],
  ['group', 'group  textbox'],
  ['legend', 'textbox\nheading'],
  ['wrapper', 'note\tTEXTBOX'],
  ['legend', 'textbox'],
] as const)('rejects textbox role ambiguity before reading legend text: %s (%s)', async (where, role) => {
  const item = fixture();
  item[where].setAttribute('role', role);
  expect(await observeChoiceSize(item.group)).toBeNull();
  expect(item.legendRead).not.toHaveBeenCalled();
});

it('still reads the plain synthetic legend when a non-textbox role is present', async () => {
  const item = fixture();
  item.wrapper.setAttribute('role', 'note');
  await observeChoiceSize(item.group);
  expect(item.legendRead).toHaveBeenCalled();
});
