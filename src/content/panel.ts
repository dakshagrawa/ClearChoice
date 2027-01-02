import { liveReasons } from './observations';
import type { ViewResult } from './observations';
import { isOwnedSourceMutation } from './source-actions';
import { CLEARCHOICE_MARK_SVG, extractSummaryCue } from '../shared/brand';
import { registerOwnedPanel } from '../core/owned-panel';
import { hasSensitiveSourceEvidence } from '../core/sensitive';
import { buildStructuredSummary, isStructuredSummary } from '../core/structured-summary';
import panelCss from './panel.css?inline';

const panelCleanup = new WeakMap<HTMLElement, () => void>();
const extensionPanels = new WeakSet<HTMLElement>();
let activePanel: HTMLElement | undefined;

function contentRoot(panel: HTMLElement): ShadowRoot | HTMLElement {
  if (typeof panel.attachShadow === 'function') return panel.attachShadow({ mode: 'open' });
  return panel;
}

export function removePanel(): void {
  const panel = activePanel;
  if (!panel || !extensionPanels.has(panel)) return;
  panelCleanup.get(panel)?.();
  panel.remove();
}

/** Ignore extension-owned changes but not host nodes with a colliding attribute. */
export function isOwnedPanelMutation(record: MutationRecord): boolean {
  if (isOwnedSourceMutation(record)) return true;
  const owned = (node: Node): boolean => {
    for (let element = node instanceof Element ? node : node.parentElement; element; element = element.parentElement) {
      if (extensionPanels.has(element as HTMLElement)) return true;
    }
    return extensionPanels.has(node as HTMLElement);
  };
  if (owned(record.target)) return true;
  return record.type === 'childList' && [...record.addedNodes, ...record.removedNodes].every(owned);
}

export function renderAutomaticDiagnostic(onDismiss: () => void): HTMLElement {
  const panel = renderPanel({ findings: [] }, onDismiss);
  const message = document.createElement('p');
  message.className = 'clearchoice-diagnostic';
  message.textContent = 'ClearChoice findings could not be saved. No partial results are shown.';
  (panel.shadowRoot ?? panel).querySelector('.clearchoice-body')?.prepend(message);
  return panel;
}

export function renderPanel(
  result: ViewResult,
  onDismiss: () => void,
  pageOnlyOrShow: readonly number[] | ((findingId: string) => boolean | void) = [],
  showCallback?: (findingId: string) => boolean | void,
  onCleanup?: () => void,
  groups?: readonly (readonly number[])[],
): HTMLElement {
  const pageOnlyIndices = typeof pageOnlyOrShow === 'function' ? [] : pageOnlyOrShow;
  const onShowOnPage = typeof pageOnlyOrShow === 'function' ? pageOnlyOrShow : showCallback;
  const groupIndexes = groups ?? result.findings.map((_, index) => [index]);
  const flattened = groupIndexes.flat();
  if (flattened.length !== result.findings.length || new Set(flattened).size !== flattened.length
    || flattened.some((i) => !Number.isInteger(i) || i < 0 || i >= result.findings.length)
    || groupIndexes.some((group) => !group.length)) {
    throw new Error('Invalid view groups');
  }
  removePanel();

  const panel = document.createElement('aside');
  extensionPanels.add(panel);
  registerOwnedPanel(panel);
  activePanel = panel;
  panel.dataset.clearchoicePanel = '';
  panel.setAttribute('aria-live', 'polite');
  panel.setAttribute('aria-label', 'ClearChoice findings');

  const root = contentRoot(panel);
  const style = document.createElement('style');
  style.textContent = panelCss;
  root.append(style);

  const container = document.createElement('section');
  container.className = 'clearchoice-panel';

  const header = document.createElement('div');
  header.className = 'clearchoice-header';
  const brand = document.createElement('div');
  brand.className = 'clearchoice-brand';
  brand.innerHTML = CLEARCHOICE_MARK_SVG;
  const titles = document.createElement('div');
  titles.className = 'clearchoice-titles';
  const heading = document.createElement('h2');
  heading.textContent = 'ClearChoice findings';
  const countLine = document.createElement('p');
  countLine.className = 'clearchoice-count';
  const signalCount = result.findings.length;
  if (signalCount > 0) {
    const savedCount = signalCount - pageOnlyIndices.length;
    countLine.textContent = `${signalCount} ${signalCount === 1 ? 'notice' : 'notices'}`
      + (pageOnlyIndices.length > 0 && savedCount > 0
        ? ` · ${savedCount} saved, ${pageOnlyIndices.length} page-only`
        : pageOnlyIndices.length === signalCount
          ? ' · page-only'
          : '');
  } else {
    countLine.textContent = 'Diagnostic notice';
  }
  titles.append(heading, countLine);
  brand.append(titles);

  const headerActions = document.createElement('div');
  headerActions.className = 'clearchoice-header-actions';

  let dismissed = false;
  let removalObserver: MutationObserver | undefined;
  const dismissPanel = () => {
    if (dismissed || !panel.isConnected) return;
    dismissed = true;
    cleanup();
    panel.remove();
    onDismiss();
  };
  const onKeydown = (event: KeyboardEvent) => {
    if (event.key.localeCompare('Escape') === 0 || event.code === 'Escape') dismissPanel();
  };
  const cleanup = () => {
    onCleanup?.();
    removalObserver?.disconnect();
    removalObserver = undefined;
    document.removeEventListener('keydown', onKeydown);
    panelCleanup.delete(panel);
    if (activePanel === panel) activePanel = undefined;
  };

  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.textContent = 'Dismiss';
  dismiss.dataset.clearchoiceDismiss = '';
  dismiss.setAttribute('aria-label', 'Dismiss ClearChoice findings');
  dismiss.addEventListener('click', dismissPanel);

  const collapse = document.createElement('button');
  collapse.type = 'button';
  collapse.textContent = 'Collapse';
  collapse.dataset.clearchoiceCollapse = '';
  collapse.setAttribute('aria-label', 'Collapse ClearChoice findings');

  headerActions.append(dismiss, collapse);
  header.append(brand, headerActions);

  const body = document.createElement('div');
  body.className = 'clearchoice-body';

  const chip = document.createElement('div');
  chip.className = 'clearchoice-chip';
  chip.hidden = true;
  const open = document.createElement('button');
  open.type = 'button';
  open.dataset.clearchoiceOpen = '';
  open.innerHTML = `${CLEARCHOICE_MARK_SVG}<span></span>`;
  open.querySelector('span')!.textContent = signalCount > 0 ? `ClearChoice · ${signalCount}` : 'Open ClearChoice';
  open.setAttribute('aria-label', signalCount > 0 ? `Open ClearChoice (${signalCount} ${signalCount === 1 ? 'notice' : 'notices'})` : 'Open ClearChoice');
  chip.append(open);

  collapse.addEventListener('click', () => { container.hidden = true; chip.hidden = false; open.focus(); });
  open.addEventListener('click', () => { chip.hidden = true; container.hidden = false; collapse.focus(); });

  const containers = new Map<number, HTMLElement>();
  for (const members of groupIndexes) {
    if (members.length === 1) { containers.set(members[0], body); continue; }
    const group = document.createElement('section');
    group.dataset.offerGroup = '';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', `One selected offer — ${members.length} related signals`);
    const groupHeading = document.createElement('h3');
    groupHeading.textContent = 'One selected offer';
    const summary = document.createElement('p');
    summary.textContent = `${members.length} related signals for this offer. Review each excerpt.`;
    group.append(groupHeading, summary);
    for (const member of members) containers.set(member, group);
  }

  for (const [index, finding] of result.findings.entries()) {
    const isPageOnly = pageOnlyIndices.includes(index);
    const summary = isStructuredSummary(finding.evidence, finding.kind, finding.reason) && !hasSensitiveSourceEvidence(finding.evidence)
      ? finding.evidence
      : buildStructuredSummary(
          finding.kind,
          finding.reason,
          hasSensitiveSourceEvidence(finding.evidence) || isStructuredSummary(finding.evidence) ? '' : finding.evidence,
        );
    const cue = extractSummaryCue(finding.kind, summary);
    const tone = finding.kind === 'preselected-addon' || finding.kind === 'disclosed-fee' || finding.kind === 'deadline-countdown-message' || finding.kind === 'cancellation-restriction' ? 'warn' : 'info';

    const findingElement = document.createElement('article');
    const rowBar = document.createElement('div');
    rowBar.className = 'cc-row-bar';

    const disclosure = document.createElement('button');
    disclosure.type = 'button';
    disclosure.className = 'disclosure';
    disclosure.dataset.findingDisclosure = '';
    disclosure.setAttribute('aria-label', finding.title);
    disclosure.setAttribute('aria-expanded', 'false');

    const dot = document.createElement('span');
    dot.className = 'cc-row-dot';
    dot.dataset.tone = tone;
    dot.setAttribute('aria-hidden', 'true');

    const textWrap = document.createElement('span');
    textWrap.className = 'disclosure-text';
    const headRow = document.createElement('span');
    headRow.className = 'disclosure-head';
    const titleText = document.createElement('span');
    titleText.className = 'disclosure-title';
    titleText.textContent = finding.title;
    headRow.append(titleText);
    if (cue) {
      const cueTag = document.createElement('span');
      cueTag.className = 'cc-cue';
      cueTag.textContent = cue;
      headRow.append(cueTag);
    }
    textWrap.append(headRow);
    disclosure.append(dot, textWrap);

    const details = document.createElement('div');
    details.id = `clearchoice-finding-${index}`;
    details.className = 'finding-details';
    details.hidden = true;
    disclosure.setAttribute('aria-controls', details.id);
    disclosure.addEventListener('click', () => {
      details.hidden = !details.hidden;
      disclosure.setAttribute('aria-expanded', String(!details.hidden));
    });

    const title = document.createElement('h3');
    title.append(disclosure);

    const show = document.createElement('button');
    show.type = 'button';
    show.className = 'cc-show-btn';
    show.dataset.showOnPage = '';
    show.textContent = onShowOnPage ? 'Show' : 'Unavailable';
    show.setAttribute('aria-label', onShowOnPage ? `Show ${finding.title} on page` : `Show on page unavailable for ${finding.title}`);
    show.disabled = !onShowOnPage;
    show.addEventListener('click', () => {
      const shown = onShowOnPage?.(finding.id);
      if (shown === false) {
        show.textContent = 'Source unavailable';
        show.disabled = true;
      } else if (shown === true) {
        show.textContent = 'Highlighted on page';
        window.setTimeout(() => {
          if (show.isConnected && !show.disabled) show.textContent = 'Show';
        }, 2500);
      }
    });

    rowBar.append(title, show);

    const evidence = document.createElement('p');
    evidence.className = 'evidence';
    evidence.textContent = summary;

    const explanation = document.createElement('p');
    explanation.className = 'explanation';
    explanation.textContent = finding.explanation;

    const reasonHeading = document.createElement('h4');
    reasonHeading.textContent = 'Why this was flagged';
    const reason = document.createElement('p');
    reason.className = 'reason';
    reason.textContent = liveReasons[finding.reason];

    const footerRow = document.createElement('div');
    footerRow.className = 'finding-footer';

    const statusTag = document.createElement('span');
    statusTag.className = isPageOnly ? 'cc-page-only-tag' : 'cc-page-only-tag cc-saved-tag';
    statusTag.textContent = isPageOnly ? 'Page-only — not saved' : 'Saved to review history';

    footerRow.append(statusTag);
    details.append(evidence, explanation, reasonHeading, reason, footerRow);
    findingElement.append(rowBar, details);

    const target = containers.get(index)!;
    if (target !== body && !target.isConnected && !target.parentElement) body.append(target);
    target.append(findingElement);
  }

  const scope = document.createElement('p');
  scope.dataset.inspectionScope = '';
  scope.textContent = 'Accessible top-level English checkout text only. Frames and shadow-root content are not inspected. Findings are advisory, not a safety guarantee.';

  container.append(header, body, scope);
  root.append(container, chip);
  document.documentElement.append(panel);
  removalObserver = new MutationObserver((records) => {
    if (records.some((record) => Array.from(record.removedNodes).includes(panel))) cleanup();
  });
  removalObserver.observe(document.documentElement, { childList: true });
  document.addEventListener('keydown', onKeydown);
  panelCleanup.set(panel, cleanup);
  return panel;
}
