import { liveTitles, liveReasons } from './observations';
import type { FileFinding } from '../shared/messages';

let owned: HTMLElement | undefined;
let cleanup: (() => void) | undefined;
export function removeFileCard(): void { cleanup?.(); cleanup = undefined; owned?.remove(); owned = undefined; }
export function renderFileCard(findings: FileFinding[], status: 'supported' | 'unsupported-context', dismiss: () => void, show?: (index: number) => boolean, onCleanup?: () => void, groups?: readonly (readonly number[])[]): void {
  const groupIndexes=groups??findings.map((_,index)=>[index]);const flat=groupIndexes.flat();
  if(flat.length!==findings.length||new Set(flat).size!==flat.length||flat.some(i=>!Number.isInteger(i)||i<0||i>=findings.length)||groupIndexes.some(group=>!group.length))throw new Error('Invalid view groups');
  removeFileCard();
  cleanup = onCleanup;
  const host = document.createElement('div'); owned = host;
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = `:host{all:initial;position:fixed;z-index:2147483647;right:12px;bottom:12px;width:min(384px,calc(100vw - 24px));font:14px/1.45 system-ui;color-scheme:light dark}.card,.chip{box-sizing:border-box;background:#fff;color:#172033;border:1px solid #aab3c3;border-radius:10px;box-shadow:0 8px 30px #0004;padding:14px 16px;max-height:calc(100dvh - 24px);overflow:auto}header{display:flex;align-items:center;gap:4px;border-bottom:1px solid #c7ccd3}h2{font-size:16px;flex:1;margin:0}p{margin:8px 0}ul{padding:0;margin:0;list-style:none}li{border-bottom:1px solid #c7ccd3;overflow-wrap:anywhere}.disclosure{display:block;text-align:left;width:100%;background:transparent;border:0;border-radius:0;padding:12px 0;font-weight:650}.disclosure::after{content:'⌄';float:right}.excerpt{border-left:2px solid #83929a;padding:2px 0 2px 12px;margin:0 0 14px}button{font:inherit;min-height:44px;min-width:44px;padding:0 8px;border:1px solid #526078;border-radius:6px;background:#fff;color:#172033;cursor:pointer}button:focus-visible{outline:3px solid #376be6;outline-offset:2px}[hidden]{display:none!important}@media(prefers-color-scheme:dark){.card,.chip{background:#202328;color:#f4f4f3;border-color:#8190ab}button{background:#202328;color:#f4f4f3;border-color:#aab8cc}.disclosure{background:transparent}li,header{border-color:#626971}}`;
  const card = document.createElement('section'); card.className = 'card'; card.setAttribute('aria-label', 'ClearChoice findings'); card.setAttribute('aria-live', 'polite');
  const header = document.createElement('header');
  const title = document.createElement('h2'); title.textContent = 'ClearChoice';
  const button = document.createElement('button'); button.type = 'button'; button.textContent = 'Dismiss'; button.addEventListener('click', dismiss);
  const collapse = document.createElement('button'); collapse.type = 'button'; collapse.textContent = 'Collapse'; collapse.dataset.clearchoiceCollapse = '';
  header.append(title, button, collapse);
  const scope = document.createElement('p'); scope.textContent = 'Advisory findings for this document only. Not saved.';
  const summary = document.createElement('p'); summary.textContent = status === 'unsupported-context' ? 'This is not a supported English checkout context.' : findings.length ? 'Possible signals to review:' : 'No matching signals in inspected content. This is not a safety guarantee.';
  const list = document.createElement('ul');
  const containers=new Map<number,HTMLElement>();
  for(const members of groupIndexes){if(members.length===1){containers.set(members[0],list);continue;}
    const group=document.createElement('li');group.dataset.offerGroup='';const heading=document.createElement('h3');heading.textContent='One selected offer';const summary=document.createElement('p');summary.textContent=`${members.length} related signals for this offer. Review each excerpt.`;const nested=document.createElement('ul');group.append(heading,summary,nested);for(const member of members)containers.set(member,nested);
  }
  findings.forEach((finding, index) => {
    const item = document.createElement('li');
    const disclosure = document.createElement('button'); disclosure.type = 'button'; disclosure.className = 'disclosure'; disclosure.dataset.findingDisclosure = '';
    disclosure.textContent = liveTitles[finding.kind];
    disclosure.setAttribute('aria-label', liveTitles[finding.kind]);
    disclosure.setAttribute('aria-expanded', 'false');
    const excerpt = document.createElement('p'); excerpt.className = 'excerpt'; excerpt.textContent = finding.screenedExcerpt;
    const label = document.createElement('p'); label.textContent = 'Page-only observation — not saved';
    const reason = document.createElement('p'); reason.textContent = liveReasons[finding.reason];
    const action = document.createElement('button'); action.type = 'button'; action.dataset.showOnPage = ''; action.textContent = show ? 'Show on page' : 'Show on page unavailable'; action.disabled = !show;
    action.addEventListener('click', () => { if (show?.(index) === false) { action.textContent = 'Source unavailable'; action.disabled = true; } });
    const details = document.createElement('div'); details.id = `file-finding-${index}`; details.hidden = true; details.append(excerpt, reason, action);
    disclosure.setAttribute('aria-controls', details.id);
    disclosure.addEventListener('click', () => { details.hidden = !details.hidden; disclosure.setAttribute('aria-expanded', String(!details.hidden)); });
    item.append(disclosure, label, details);const target=containers.get(index)!;if(target!==list&&!target.parentElement!.parentElement)list.append(target.parentElement!);target.append(item);
  });
  const chip = document.createElement('div'); chip.className = 'chip'; chip.hidden = true;
  const open = document.createElement('button'); open.type = 'button'; open.textContent = 'Open ClearChoice'; open.dataset.clearchoiceOpen = ''; chip.append(open);
  collapse.addEventListener('click', () => { card.hidden = true; chip.hidden = false; open.focus(); });
  open.addEventListener('click', () => { chip.hidden = true; card.hidden = false; collapse.focus(); });
  card.append(header, scope, summary, list); shadow.append(style, card, chip); document.documentElement.append(host);
  const observer = new MutationObserver(() => { if (!host.isConnected && owned === host) removeFileCard(); });
  observer.observe(document.documentElement, {childList:true});
  cleanup = () => { observer.disconnect(); onCleanup?.(); };
}
