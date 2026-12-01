import {afterEach,expect,it,vi} from 'vitest';
import {categoryDom,renderedFixture} from '../../qa/category-source-integration/dom-fixture';
import {observeCheckout} from './observations';
import {buildLiveFindingBatchWithSources} from './candidates';
import {isLiveCandidate,isLiveBatch,partitionLiveBatch} from '../shared/live-findings';
import {isFindingsBatchRequest,isFilePortResponse,isFilePortResponseV2} from '../shared/messages';
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();document.body.replaceChildren();});
it.each(['separator','tail','long','hidden','report','foreign'])('integrated source refuses %s',async mode=>{
 renderedFixture();categoryDom('A service fee applies to this order.');const source=document.querySelectorAll('p')[1];
 if(mode==='separator')source.textContent+='\u2028';if(mode==='tail')source.textContent+=' example.com/private';if(mode==='long')source.textContent+=' '.repeat(2050);
 if(mode==='hidden')source.hidden=true;if(mode==='report')document.querySelector('form')!.className='report';if(mode==='foreign')document.querySelector('button')!.setAttribute('form','missing');
 expect((await buildLiveFindingBatchWithSources(await observeCheckout(document.documentElement),'category-source')).batch.findings).toEqual([]);
});
it('integrated async source mutation abstains and field getters remain untouched',async()=>{
 renderedFixture();categoryDom('A service fee applies to this order.');const input=document.createElement('input');document.querySelector('form')!.append(input);
 const getter=vi.spyOn(input,'value','get').mockImplementation(()=>{throw new Error('field read');});const pending=observeCheckout(document.documentElement);document.querySelectorAll('p')[1].textContent='Changed';expect(await pending).toEqual([]);expect(getter).not.toHaveBeenCalled();
});
it('new pairs remain page-only and malformed/sparse/old peers fail exact validation',()=>{
 const item={version:3 as const,requestId:'new-category',kind:'disclosed-fee' as const,reason:'stated-additional-fee' as const,screenedExcerpt:'A service fee applies to this order.'};
 const batch={type:'CLEARCHOICE_FINDINGS_BATCH' as const,version:3 as const,requestId:item.requestId,findings:[item]};
 expect(isLiveBatch(batch)).toBe(true);expect(partitionLiveBatch(batch)).toEqual({retained:[],pageOnlyIndices:[0]});expect(isFindingsBatchRequest(batch)).toBe(false);
 expect(isLiveCandidate({...item,reason:'renewal-language'})).toBe(false);expect(isLiveBatch({...batch,findings:Array(1)})).toBe(false);
 const response={type:'FILE_RESULT',version:2,intentId:'a'.repeat(32),status:'supported',findingCount:1,findings:[{kind:item.kind,reason:item.reason,screenedExcerpt:item.screenedExcerpt}]};
 expect(isFilePortResponseV2(response)).toBe(true);expect(isFilePortResponse({...response,version:1})).toBe(false);expect(isFilePortResponseV2({...response,findings:Array(1)})).toBe(false);
});
