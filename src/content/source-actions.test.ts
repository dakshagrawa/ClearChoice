import { afterEach, expect, it, vi } from 'vitest';
import { detectRecurringCharges } from '../core/detector';
import { buildLiveFindingBatchWithSources } from './candidates';
import { createSourceActions, clearSourceActions, isOwnedSourceMutation } from './source-actions';
import { renderPanel, removePanel } from './panel';
async function mount() {
 vi.stubGlobal('navigation', Object.assign(new EventTarget(), {currentEntry:{key:'source-test'}}));
 document.body.innerHTML = '<main><section>Membership renews automatically for $12/mo until cancelled.</section><input><textarea>private</textarea></main>';
 const getter = vi.spyOn(HTMLInputElement.prototype, 'value', 'get').mockImplementation(() => {throw new Error('input read');});
 const textarea = vi.spyOn(HTMLTextAreaElement.prototype, 'value', 'get').mockImplementation(() => {throw new Error('textarea read');});
 const source = document.querySelector('section')!;
 const scroll = vi.fn(); Object.assign(source, {scrollIntoView:scroll});
 const built = await buildLiveFindingBatchWithSources(detectRecurringCharges(document.documentElement), 'source-click');
 expect(built.batch.findings).toHaveLength(1);
 const original = window.getComputedStyle.bind(window);
 vi.spyOn(window,'getComputedStyle').mockImplementation(el=>{
  const style=original(el);
  return new Proxy(style,{get(target,key){
   if(key==='getPropertyValue')return(name:string)=>el.getAttribute('style')?.includes(name)?target.getPropertyValue(name):name==='-webkit-text-fill-color'?'rgb(0, 0, 0)':name==='-webkit-text-stroke-width'?'0px':target.getPropertyValue(name);
   if(key==='color' && (!style.color || style.color==='canvastext'))return 'rgb(0, 0, 0)';
   const defaults:Record<string,string>={fontSize:'16px',opacity:'1',visibility:'visible',contentVisibility:'visible',textShadow:'none',clipPath:'none',clip:'auto',filter:'none',maskImage:'none',transform:'none',translate:'none',rotate:'none',scale:'none',perspective:'none',overflowX:(el as HTMLElement).style?.overflow||'visible',overflowY:(el as HTMLElement).style?.overflow||'visible'};
   return Reflect.get(target,key,target)||defaults[String(key)];
  }});
 });
 vi.spyOn(source,'getBoundingClientRect').mockReturnValue({left:0,top:0,right:100,bottom:20,width:100,height:20,x:0,y:0,toJSON(){}});
 const actions = createSourceActions(built.eligibleFindings);
 const panel = renderPanel({findings:built.eligibleFindings}, () => undefined, [0], actions.show, actions.stop);
 const show = panel.shadowRoot!.querySelector<HTMLButtonElement>('[data-show-on-page]')!;
 panel.shadowRoot!.querySelector<HTMLButtonElement>('[data-finding-disclosure]')!.click();
 return {source,show,panel,scroll,getter,textarea};
}
afterEach(() => { removePanel(); clearSourceActions(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren(); });
it('actual accepted row scrolls and outlines without field reads, host mutation, storage or focus theft', async () => {
 const {source,show,scroll,getter,textarea} = await mount();
 const host = document.createElement('div'); host.dataset.clearchoiceSourceOutline = ''; document.body.append(host);
 const before = document.querySelector('main')!.outerHTML; const focus = document.createElement('button'); document.body.append(focus); focus.focus();
 show.click(); expect(scroll).toHaveBeenCalledOnce(); expect(document.activeElement).toBe(focus);
 const overlay = Array.from(document.querySelectorAll<HTMLElement>('[data-clearchoice-source-outline]')).find(el => el !== host)!;
 expect(overlay.style.pointerEvents).toBe('none'); expect(overlay.getAttribute('aria-hidden')).toBe('true'); expect(overlay.hasAttribute('tabindex')).toBe(false);
 expect(source.getAttribute('style')).toBeNull(); expect(document.querySelector('main')!.outerHTML).toBe(before);
 expect(getter).not.toHaveBeenCalled(); expect(textarea).not.toHaveBeenCalled(); removePanel(); expect(overlay.isConnected).toBe(false); expect(host.isConnected).toBe(true);
});
it.each(['text','replacement','hidden','unsafe-tail'])('stale %s refuses the exact source without borrowing a sibling', async mode => {
 const {source,show,scroll} = await mount();
 if (mode === 'text') source.textContent += 'changed';
 if (mode === 'replacement') source.replaceWith(source.cloneNode(true));
 if (mode === 'hidden') source.setAttribute('hidden','');
 if (mode === 'unsafe-tail') source.textContent += ' '.repeat(170) + 'example.com/private';
 show.click(); expect(show.textContent).toBe('Source unavailable'); expect(scroll).not.toHaveBeenCalled(); expect(document.querySelector('[data-clearchoice-source-outline]')).toBeNull();
});
it.each(['dismiss','pagehide','popstate','supersession','source-loss'])('cleans overlays on %s and keeps forged host outlines', async mode => {
 const {show,panel,source} = await mount(); const fake = document.createElement('div'); fake.dataset.clearchoiceSourceOutline=''; document.body.append(fake);
 show.click();
 if (mode === 'dismiss') panel.shadowRoot!.querySelector<HTMLButtonElement>('[data-clearchoice-dismiss]')!.click();
 if (mode === 'pagehide' || mode === 'popstate') window.dispatchEvent(new Event(mode));
 if (mode === 'supersession') renderPanel({findings:[]},()=>undefined);
 if (mode === 'source-loss') source.remove();
 await vi.waitFor(() => expect(document.querySelectorAll('[data-clearchoice-source-outline]')).toHaveLength(1)); expect(fake.isConnected).toBe(true);
});
it('recognizes ownership by private identity only', async () => {
 const {show} = await mount(); const records: MutationRecord[]=[]; const observer = new MutationObserver(items=>records.push(...items)); observer.observe(document.documentElement,{childList:true});
 show.click(); await Promise.resolve(); expect(records.some(isOwnedSourceMutation)).toBe(true);
 const fake=document.createElement('div');fake.dataset.clearchoiceSourceOutline='';document.documentElement.append(fake);await Promise.resolve(); expect(isOwnedSourceMutation(records.at(-1)!)).toBe(false);observer.disconnect();fake.remove();
});

it.each(['entry-change','navigation-event','missing-identity'])('source lifetime refuses %s without caching a URL', async mode => {
 const {show,scroll} = await mount();
 const nav = (window as Window & {navigation?: EventTarget & {currentEntry?: {key:string}}}).navigation!;
 if (mode === 'entry-change') nav.currentEntry = {key:'another-entry'};
 if (mode === 'navigation-event') nav.dispatchEvent(new Event('navigate'));
 if (mode === 'missing-identity') nav.currentEntry = undefined;
 show.click(); expect(show.textContent).toBe('Source unavailable'); expect(scroll).not.toHaveBeenCalled();
});

it.each(['zero-font','transparent','clip','overflow'])('refuses visually stale %s at the actual action', async mode => {
 const {source,show,scroll,getter,textarea} = await mount();
 if(mode==='zero-font')source.style.fontSize='0px';
 if(mode==='transparent')source.style.setProperty('-webkit-text-fill-color','transparent');
 if(mode==='clip')source.style.clipPath='inset(100%)';
 if(mode==='overflow')source.style.overflow='hidden';
 show.click();expect(show.textContent).toBe('Source unavailable');expect(scroll).not.toHaveBeenCalled();expect(document.querySelector('[data-clearchoice-source-outline]')).toBeNull();expect(getter).not.toHaveBeenCalled();expect(textarea).not.toHaveBeenCalled();
});
it.each(['zero-font','transparent','clip'])('clears the active outline when the accepted source becomes %s', async mode=>{
 const {source,show}=await mount();show.click();expect(document.querySelector('[data-clearchoice-source-outline]')).not.toBeNull();
 if(mode==='zero-font')source.style.fontSize='0px';if(mode==='transparent')source.style.setProperty('-webkit-text-fill-color','transparent');if(mode==='clip')source.style.clipPath='inset(100%)';
 await vi.waitFor(()=>expect(document.querySelector('[data-clearchoice-source-outline]')).toBeNull());
});

it.each(['source', 'ancestor', 'descendant'] as const)('does not read text when %s becomes an ARIA textbox after analysis', async scope => {
 const {source,show,scroll,getter,textarea} = await mount();
 const text = source.firstChild!;
 let editable: Element = source;
 if (scope === 'ancestor') editable = source.parentElement!;
 if (scope === 'descendant') {
  editable = document.createElement('span');
  source.append(editable);
  editable.append(text);
 }
 editable.setAttribute('role', 'group \tTeXtBoX');
 const peek = vi.spyOn(text, 'nodeValue', 'get');
 show.click();
 expect(peek).not.toHaveBeenCalled();
 expect(show.textContent).toBe('Source unavailable');
 expect(scroll).not.toHaveBeenCalled();
 expect(document.querySelector('[data-clearchoice-source-outline]')).toBeNull();
 expect(getter).not.toHaveBeenCalled();
 expect(textarea).not.toHaveBeenCalled();
});

it('retires an active outline without rereading its source when the source becomes a textbox', async () => {
 const {source,show,scroll} = await mount();
 show.click();
 expect(document.querySelector('[data-clearchoice-source-outline]')).not.toBeNull();
 const peek = vi.spyOn(source.firstChild!, 'nodeValue', 'get');
 source.setAttribute('role','textbox');
 await Promise.resolve();
 expect(peek).not.toHaveBeenCalled();
 expect(document.querySelector('[data-clearchoice-source-outline]')).toBeNull();
 expect(scroll).toHaveBeenCalledOnce();
});
