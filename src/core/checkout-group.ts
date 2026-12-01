import { toScreenedCandidate } from '../shared/finding-dto';
import { indexCheckout } from './checkout-selection-index';
import { selectedOffers } from './checkout-selection';
import { recurringRecords } from './detector';
import type { Finding } from './types';

/**
 * Groups current, screened scan findings by an exclusively established offer.
 * Returns input indexes only. Throws for stale, altered, duplicate or unscreenable inputs.
 * Caller must supply eligible findings in DOM order from the current root; never persist
 * this result or its implicit DOM associations. Recompute after any DOM change.
 */
export function groupCheckoutFindings(root: Element, eligible: readonly Finding[]): number[][] {
  if (eligible.length > 100) throw new Error('Too many findings');
  const index = indexCheckout(root);
  if (!index.valid) throw new Error('Inaccessible or oversized root');
  const selections = selectedOffers(root, index);
  const recurring = recurringRecords(root, index);
  const sources = [
    ...selections.map(item => ({ finding: item.finding, element: item.control as Element, offer: item.offer })),
    ...recurring.map(item => ({ ...item, offer: null as Element | null })),
  ];
  const used = new Set<number>(); const groups: number[][] = []; const grouped = new Map<Element, number[]>();
  let previous = -1;
  eligible.forEach((finding, position) => {
    if (!toScreenedCandidate(finding, 'group-validation')) throw new Error('Finding is not screenable');
    const sourceIndex = sources.findIndex((source, i) => !used.has(i) && JSON.stringify(source.finding) === JSON.stringify(finding));
    if (sourceIndex < 0) throw new Error('Stale or invalid finding');
    used.add(sourceIndex);
    const source = sources[sourceIndex]; const nodeIndex = index.byElement.get(source.element)!;
    if (nodeIndex < previous) throw new Error('Findings are not in DOM order');
    previous = nodeIndex;
    let offer = source.offer;
    if (!offer) {
      const owners = selections.filter(item => {
        return item.regions.some(region => {
          const start = index.byElement.get(region)!;
          return nodeIndex >= start && nodeIndex <= index.nodes[start].end;
        });
      });
      if (owners.length === 1) offer = owners[0].offer;
    }
    if (!offer) { groups.push([position]); return; }
    let group = grouped.get(offer);
    if (!group) { group = []; grouped.set(offer, group); groups.push(group); }
    group.push(position);
  });
  return groups;
}

// Separate live boundary. Never widen the retained-only gate above.
import { isLiveBatch, toLiveCandidate } from '../shared/live-findings';
import type { LiveBatch, LiveKind, LiveReason } from '../shared/live-findings';
import { findingSources, findingSourceElements } from './source-provenance';
type LiveGroupFinding = Omit<Finding, 'kind' | 'reason'> & {kind: LiveKind; reason: LiveReason};
export function groupLiveCheckoutFindings(root: Element, eligible: readonly LiveGroupFinding[], batch: LiveBatch): number[][] {
  if (!isLiveBatch(batch) || batch.findings.length !== eligible.length || eligible.length > 100) throw new Error('Invalid accepted live batch');
  const index = indexCheckout(root);
  if (!index.valid) throw new Error('Inaccessible or oversized root');
  const selections = selectedOffers(root, index), recurring = recurringRecords(root, index);
  const sources = [...selections.map(item => ({finding:item.finding, element:item.control as Element, offer:item.offer as Element|null})), ...recurring.map(item=>({...item,offer:null as Element|null}))];
  const membersSeen=new Set<LiveGroupFinding>();
  const used = new Set<number>(); const groups:number[][]=[]; const grouped=new Map<Element,number[]>(); let previous=-1;
  if(Array.from(eligible).some(finding=>!finding))throw new Error('Sparse live members');
  eligible.forEach((finding,position)=>{
    if(membersSeen.has(finding))throw new Error('Duplicate live member');membersSeen.add(finding);
    const raw=findingSources(finding), elements=findingSourceElements(finding);
    if (!raw?.length || raw.length !== elements?.length || raw.some(text=>text===null) || raw.reduce<number>((n,text)=>n+(text?.length??0),0)>2048
      || raw.some(text=>!text || !toLiveCandidate({...finding,evidence:text},batch.requestId))
      || JSON.stringify(toLiveCandidate(finding,batch.requestId))!==JSON.stringify(batch.findings[position])) throw new Error('Unscreened or altered live member');
    const sourceIndexes=elements.map((element,i)=>{
      const at=index.byElement.get(element);
      if(at===undefined || !root.contains(element) || index.nodes[at].raw!==raw[i])throw new Error('Stale source');
      return at;
    });
    const nodeIndex = finding.kind==='preselected-addon'
      ? (()=>{const at=sources.findIndex((source,i)=>!used.has(i)&&JSON.stringify(source.finding)===JSON.stringify(finding));if(at<0)throw new Error('Stale offer');return index.byElement.get(sources[at].element)!;})()
      : sourceIndexes[0];
    if(nodeIndex<previous)throw new Error('Findings are not in DOM order');previous=nodeIndex;
    if(finding.kind!=='recurring-charge'&&finding.kind!=='preselected-addon'){groups.push([position]);return;}
    const at=sources.findIndex((source,i)=>!used.has(i)&&JSON.stringify(source.finding)===JSON.stringify(finding));
    if(at<0)throw new Error('Stale or duplicate finding');used.add(at);const source=sources[at];let offer=source.offer;
    if(!offer){const owners=selections.filter(item=>item.regions.some(region=>{const start=index.byElement.get(region);return start!==undefined&&nodeIndex>=start&&nodeIndex<=index.nodes[start].end;}));if(owners.length===1)offer=owners[0].offer;}
    if(!offer){groups.push([position]);return;}let group=grouped.get(offer);if(group&&group.at(-1)!==position-1)group=undefined;if(!group){group=[];grouped.set(offer,group);groups.push(group);}group.push(position);
  });
  return groups;
}
