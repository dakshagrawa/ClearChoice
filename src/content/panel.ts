import { liveReasons } from './observations';
import type { ViewResult } from './observations';
import { isOwnedSourceMutation } from './source-actions';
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
  message.textContent = 'ClearChoice findings could not be saved. No partial results are shown.';
  (panel.shadowRoot ?? panel).querySelector('section')?.append(message);
  return panel;
}

export function renderPanel(result: ViewResult, onDismiss: () => void, pageOnlyOrShow: readonly number[] | ((findingId: string) => boolean | void) = [], showCallback?: (findingId: string) => boolean | void, onCleanup?: () => void, groups?: readonly (readonly number[])[]): HTMLElement {
  const pageOnlyIndices = typeof pageOnlyOrShow === 'function' ? [] : pageOnlyOrShow;
  const onShowOnPage = typeof pageOnlyOrShow === 'function' ? pageOnlyOrShow : showCallback;
  const groupIndexes = groups ?? result.findings.map((_,index)=>[index]);
  const flattened=groupIndexes.flat();
  if(flattened.length!==result.findings.length || new Set(flattened).size!==flattened.length || flattened.some(i=>!Number.isInteger(i)||i<0||i>=result.findings.length)||groupIndexes.some(group=>!group.length))throw new Error('Invalid view groups');
  removePanel();

  const panel = document.createElement('aside');
  extensionPanels.add(panel);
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
  container.innerHTML = '<div class="clearchoice-header"><h2>ClearChoice findings</h2></div>';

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
    // Keep weak ownership through the removal mutation delivery; no strong reference survives.
    if (activePanel === panel) activePanel = undefined;
  };

  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.textContent = 'Dismiss';
  dismiss.dataset.clearchoiceDismiss = '';
  dismiss.setAttribute('aria-label', 'Dismiss ClearChoice findings');
  dismiss.addEventListener('click', dismissPanel);
  container.querySelector('.clearchoice-header')?.append(dismiss);
  const collapse = document.createElement('button');
  collapse.type = 'button'; collapse.textContent = 'Collapse';
  collapse.dataset.clearchoiceCollapse = '';
  container.querySelector('.clearchoice-header')?.append(collapse);
  const body = document.createElement('div');
  body.className = 'clearchoice-body';
  const chip = document.createElement('div');
  chip.className = 'clearchoice-chip'; chip.hidden = true;
  const open = document.createElement('button');
  open.type = 'button'; open.textContent = 'Open ClearChoice'; open.dataset.clearchoiceOpen = '';
  chip.append(open);
  collapse.addEventListener('click', () => { container.hidden = true; chip.hidden = false; open.focus(); });
  open.addEventListener('click', () => { chip.hidden = true; container.hidden = false; collapse.focus(); });

  const containers = new Map<number, HTMLElement>();
  for(const members of groupIndexes){
    if(members.length===1){containers.set(members[0],body);continue;}
    const group=document.createElement('section');group.dataset.offerGroup='';group.setAttribute('role','group');group.setAttribute('aria-label',`One selected offer — ${members.length} related signals`);
    const heading=document.createElement('h3');heading.textContent='One selected offer';
    const summary=document.createElement('p');summary.textContent=`${members.length} related signals for this offer. Review each excerpt.`;group.append(heading,summary);
    for(const member of members)containers.set(member,group);
  }
  for (const [index, finding] of result.findings.entries()) {
    const findingElement = document.createElement('article');
    const disclosure = document.createElement('button');
    disclosure.type = 'button'; disclosure.className = 'disclosure';
    disclosure.dataset.findingDisclosure = '';
    disclosure.textContent = finding.title;
    disclosure.setAttribute('aria-label', finding.title);
    disclosure.setAttribute('aria-expanded', 'false');
    const details = document.createElement('div');
    details.id = `clearchoice-finding-${index}`; details.hidden = true;
    disclosure.setAttribute('aria-controls', details.id);
    disclosure.addEventListener('click', () => {
      details.hidden = !details.hidden;
      disclosure.setAttribute('aria-expanded', String(!details.hidden));
    });
    const title = document.createElement('h3'); title.append(disclosure);
    const explanation = document.createElement('p');
    explanation.textContent = finding.explanation;
    const evidence = document.createElement('p');
    evidence.className = 'evidence';
    evidence.textContent = finding.evidence;
    const reasonHeading = document.createElement('h4');
    reasonHeading.textContent = 'Why this was flagged';
    const reason = document.createElement('p');
    reason.className = 'reason';
    reason.textContent = liveReasons[finding.reason];
    const show = document.createElement('button'); show.type = 'button'; show.dataset.showOnPage = '';
    show.textContent = onShowOnPage ? 'Show on page' : 'Show on page unavailable';
    show.disabled = !onShowOnPage;
    show.addEventListener('click', () => { if (onShowOnPage?.(finding.id) === false) { show.textContent = 'Source unavailable'; show.disabled = true; } });
    details.append(explanation, evidence, reasonHeading, reason, show);
    findingElement.append(title);
    if (pageOnlyIndices.includes(index)) {
      const label = document.createElement('p');
      label.textContent = 'Page-only observation — not saved';
      findingElement.append(label);
    }
    findingElement.append(details);
    const container=containers.get(index)!;if(container!==body&&!container.isConnected&&!container.parentElement)body.append(container);
    container.append(findingElement);
  }

  const scope = document.createElement('p');
  scope.dataset.inspectionScope = '';
  scope.textContent = 'Accessible top-level English checkout text only. Frames and shadow-root content are not inspected. Findings are advisory, not a safety guarantee.';
  body.append(scope);
  container.append(body);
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
