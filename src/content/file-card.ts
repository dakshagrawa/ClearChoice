import { liveTitles, liveReasons } from './observations';
import { FILE_CARD_ALIVE_PORT, type FileFinding } from '../shared/messages';
import { CLEARCHOICE_MARK_SVG, extractSummaryCue } from '../shared/brand';
import { registerOwnedPanel } from '../core/owned-panel';
import { hasSensitiveSourceEvidence } from '../core/sensitive';
import { buildStructuredSummary, isStructuredSummary } from '../core/structured-summary';
import panelCss from './panel.css?inline';

let owned: HTMLElement | undefined;
let cleanup: (() => void) | undefined;

export function removeFileCard(): void {
  cleanup?.();
  cleanup = undefined;
  owned?.remove();
  owned = undefined;
}

export function renderFileCard(
  findings: FileFinding[],
  status: 'supported' | 'unsupported-context',
  dismiss: () => void,
  show?: (index: number) => boolean,
  onCleanup?: () => void,
  groups?: readonly (readonly number[])[],
): void {
  const groupIndexes = groups ?? findings.map((_, index) => [index]);
  const flat = groupIndexes.flat();
  if (flat.length !== findings.length || new Set(flat).size !== flat.length
    || flat.some((i) => !Number.isInteger(i) || i < 0 || i >= findings.length)
    || groupIndexes.some((group) => !group.length)) {
    throw new Error('Invalid view groups');
  }
  removeFileCard();
  cleanup = onCleanup;

  const host = document.createElement('div');
  host.dataset.clearchoicePanel = '';
  registerOwnedPanel(host);
  owned = host;
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = panelCss;

  const card = document.createElement('section');
  card.className = 'clearchoice-panel';
  card.setAttribute('aria-label', 'ClearChoice findings');
  card.setAttribute('aria-live', 'polite');

  const header = document.createElement('div');
  header.className = 'clearchoice-header';
  const brand = document.createElement('div');
  brand.className = 'clearchoice-brand';
  brand.innerHTML = CLEARCHOICE_MARK_SVG;
  const titles = document.createElement('div');
  titles.className = 'clearchoice-titles';
  const title = document.createElement('h2');
  title.textContent = 'ClearChoice';
  const subtitle = document.createElement('p');
  subtitle.className = 'clearchoice-count';
  subtitle.textContent = status === 'unsupported-context'
    ? 'Unsupported file'
    : findings.length > 0
      ? `${findings.length} ${findings.length === 1 ? 'notice' : 'notices'} · not saved`
      : 'No signals · not saved';
  titles.append(title, subtitle);
  brand.append(titles);

  const actions = document.createElement('div');
  actions.className = 'clearchoice-header-actions';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Dismiss';
  button.setAttribute('aria-label', 'Dismiss ClearChoice findings');
  button.addEventListener('click', dismiss);
  const collapse = document.createElement('button');
  collapse.type = 'button';
  collapse.textContent = 'Collapse';
  collapse.dataset.clearchoiceCollapse = '';
  collapse.setAttribute('aria-label', 'Collapse ClearChoice findings');
  actions.append(button, collapse);
  header.append(brand, actions);

  const body = document.createElement('div');
  body.className = 'clearchoice-body';

  if (status === 'unsupported-context' || findings.length === 0) {
    const emptyMsg = document.createElement('p');
    emptyMsg.className = 'clearchoice-diagnostic';
    emptyMsg.textContent = status === 'unsupported-context'
      ? 'This is not a supported English checkout context.'
      : 'No matching signals in inspected content. This is not a safety guarantee.';
    body.append(emptyMsg);
  }

  const containers = new Map<number, HTMLElement>();
  for (const members of groupIndexes) {
    if (members.length === 1) { containers.set(members[0], body); continue; }
    const group = document.createElement('section');
    group.dataset.offerGroup = '';
    const groupHeading = document.createElement('h3');
    groupHeading.textContent = 'One selected offer';
    const groupSummary = document.createElement('p');
    groupSummary.textContent = `${members.length} related signals for this offer. Review each excerpt.`;
    group.append(groupHeading, groupSummary);
    for (const member of members) containers.set(member, group);
  }

  findings.forEach((finding, index) => {
    const item = document.createElement('article');
    const summary = isStructuredSummary(finding.screenedExcerpt, finding.kind, finding.reason) && !hasSensitiveSourceEvidence(finding.screenedExcerpt)
      ? finding.screenedExcerpt
      : buildStructuredSummary(
          finding.kind,
          finding.reason,
          hasSensitiveSourceEvidence(finding.screenedExcerpt) || isStructuredSummary(finding.screenedExcerpt) ? '' : finding.screenedExcerpt,
        );
    const cue = extractSummaryCue(finding.kind, summary);
    const labelText = liveTitles[finding.kind];
    const tone = finding.kind === 'preselected-addon' || finding.kind === 'disclosed-fee' || finding.kind === 'deadline-countdown-message' || finding.kind === 'cancellation-restriction' ? 'warn' : 'info';

    const rowBar = document.createElement('div');
    rowBar.className = 'cc-row-bar';

    const disclosure = document.createElement('button');
    disclosure.type = 'button';
    disclosure.className = 'disclosure';
    disclosure.dataset.findingDisclosure = '';
    disclosure.setAttribute('aria-label', labelText);
    disclosure.setAttribute('aria-expanded', 'false');

    const dot = document.createElement('span');
    dot.className = 'cc-row-dot';
    dot.dataset.tone = tone;
    dot.setAttribute('aria-hidden', 'true');

    const textWrap = document.createElement('span');
    textWrap.className = 'disclosure-text';
    const headRow = document.createElement('span');
    headRow.className = 'disclosure-head';
    const titleSpan = document.createElement('span');
    titleSpan.className = 'disclosure-title';
    titleSpan.textContent = labelText;
    headRow.append(titleSpan);
    if (cue) {
      const cueTag = document.createElement('span');
      cueTag.className = 'cc-cue';
      cueTag.textContent = cue;
      headRow.append(cueTag);
    }
    textWrap.append(headRow);
    disclosure.append(dot, textWrap);

    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'cc-show-btn';
    action.dataset.showOnPage = '';
    action.textContent = show ? 'Show' : 'Unavailable';
    action.setAttribute('aria-label', show ? `Show ${labelText} on page` : `Show on page unavailable for ${labelText}`);
    action.disabled = !show;
    action.addEventListener('click', () => {
      const shown = show?.(index);
      if (shown === false) {
        action.textContent = 'Source unavailable';
        action.disabled = true;
      } else if (shown === true) {
        action.textContent = 'Highlighted on page';
        window.setTimeout(() => {
          if (action.isConnected && !action.disabled) action.textContent = 'Show';
        }, 2500);
      }
    });

    const excerpt = document.createElement('p');
    excerpt.className = 'evidence';
    excerpt.textContent = summary;
    const reason = document.createElement('p');
    reason.className = 'reason';
    reason.textContent = liveReasons[finding.reason];

    const footerRow = document.createElement('div');
    footerRow.className = 'finding-footer';
    const tag = document.createElement('span');
    tag.className = 'cc-page-only-tag';
    tag.textContent = 'Page-only — not saved';
    footerRow.append(tag);

    const details = document.createElement('div');
    details.id = `file-finding-${index}`;
    details.className = 'finding-details';
    details.hidden = true;
    details.append(excerpt, reason, footerRow);
    disclosure.setAttribute('aria-controls', details.id);
    disclosure.addEventListener('click', () => {
      details.hidden = !details.hidden;
      disclosure.setAttribute('aria-expanded', String(!details.hidden));
    });

    const heading = document.createElement('h3');
    heading.append(disclosure);
    rowBar.append(heading, action);
    item.append(rowBar, details);

    const target = containers.get(index)!;
    if (target !== body && !target.isConnected && !target.parentElement) body.append(target);
    target.append(item);
  });

  const scope = document.createElement('p');
  scope.dataset.inspectionScope = '';
  scope.textContent = 'Advisory findings for this document only. Not saved.';

  const chip = document.createElement('div');
  chip.className = 'clearchoice-chip';
  chip.hidden = true;
  const open = document.createElement('button');
  open.type = 'button';
  open.dataset.clearchoiceOpen = '';
  open.innerHTML = `${CLEARCHOICE_MARK_SVG}<span></span>`;
  open.querySelector('span')!.textContent = findings.length > 0 ? `ClearChoice · ${findings.length}` : 'Open ClearChoice';
  chip.append(open);

  collapse.addEventListener('click', () => { card.hidden = true; chip.hidden = false; open.focus(); });
  open.addEventListener('click', () => { chip.hidden = true; card.hidden = false; collapse.focus(); });

  card.append(header, body, scope);
  shadow.append(style, card, chip);
  document.documentElement.append(host);

  const observer = new MutationObserver(() => {
    if (!host.isConnected && owned === host) removeFileCard();
  });
  observer.observe(document.documentElement, { childList: true });
  let alivePort: chrome.runtime.Port | undefined;
  let closingAlivePort = false;
  const onAliveDisconnect = () => {
    if (closingAlivePort) return;
    // Only auto-remove when the extension context is invalidated (e.g., file URL access revoked or extension reloaded),
    // not on a benign MV3 service worker idle sleep.
    const runtimeAlive = typeof chrome !== 'undefined' && typeof chrome.runtime?.id === 'string' && chrome.runtime.id.length > 0;
    if (!runtimeAlive && owned === host) removeFileCard();
  };
  try {
    if (typeof chrome !== 'undefined' && typeof chrome.runtime?.connect === 'function') {
      const candidate = chrome.runtime.connect({ name: FILE_CARD_ALIVE_PORT });
      if (candidate?.name === FILE_CARD_ALIVE_PORT) {
        alivePort = candidate;
        alivePort.onDisconnect?.addListener(onAliveDisconnect);
      }
    }
  } catch {
    alivePort = undefined;
  }
  cleanup = () => {
    observer.disconnect();
    if (alivePort) {
      closingAlivePort = true;
      alivePort.onDisconnect?.removeListener?.(onAliveDisconnect);
      const port = alivePort;
      alivePort = undefined;
      try { port.disconnect?.(); } catch { /* ignore */ }
    }
    onCleanup?.();
  };
}
