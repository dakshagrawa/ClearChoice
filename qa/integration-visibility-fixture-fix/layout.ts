import { vi } from 'vitest';
/** jsdom layout model: disjoint actual leaf boxes, containing native controls,
 * exact Range ownership and hit testing against those boxes. No cue-text rules. */
export function installLeafLayout(): void {
 const boxes=new WeakMap<Element,DOMRect>();let nextTop=20;
 const rect=(left:number,top:number,width:number,height:number):DOMRect=>({x:left,y:top,left,top,right:left+width,bottom:top+height,width,height,toJSON(){return {left,top,width,height};}} as DOMRect);
 const box=(element:Element):DOMRect=>{
  const prior=boxes.get(element);if(prior)return prior;
  if(element.matches('html,body,form'))return rect(0,0,600,700);
  if(element.tagName==='FIELDSET'){const children=Array.from(element.children).map(child=>box(child));const left=Math.min(...children.map(r=>r.left)),top=Math.min(...children.map(r=>r.top)),right=Math.max(...children.map(r=>r.right)),bottom=Math.max(...children.map(r=>r.bottom));const result=rect(left-2,top-2,right-left+4,bottom-top+4);boxes.set(element,result);return result;}
  if(element.tagName==='INPUT'&&element.parentElement?.tagName==='LABEL'){
   const owner=box(element.parentElement);return rect(owner.left+3,owner.top+3,13,13);
  }
  const large=element.getAttribute('data-size')==='large';const width=large?220:100;const height=large?48:24;
  const result=rect(10,nextTop,width,height);nextTop+=height+20;boxes.set(element,result);return result;
 };
 // Materialize in DOM order so hit-test results never depend on call ordering.
 for(const element of Array.from(document.querySelectorAll('form,form *')))box(element);
 vi.spyOn(Element.prototype,'getBoundingClientRect').mockImplementation(function(this:Element){return box(this);});
 vi.spyOn(document,'createRange').mockImplementation(()=>{
  let selected:Node|undefined;
  return {selectNodeContents(node:Node){selected=node;},getClientRects(){
   const owner=selected?.nodeType===Node.TEXT_NODE?selected.parentElement:selected instanceof Element?selected:undefined;
   if(!owner||!owner.isConnected)return [];
   const bounds=box(owner);return [rect(bounds.left+2,bounds.top+2,bounds.width-4,bounds.height-4)];
  }} as unknown as Range;
 });
 Object.defineProperty(document,'elementFromPoint',{configurable:true,value:(x:number,y:number)=>{
  const candidates=Array.from(document.querySelectorAll('form,form *')).filter(element=>{
   const bounds=box(element);return x>=bounds.left&&x<=bounds.right&&y>=bounds.top&&y<=bounds.bottom;
  });
  // Hit testing first culls by geometry, then tests paint in reverse DOM order.
  // Computing every off-point node's CSS per sample artificially consumed the
  // production 300ms deadline in cold jsdom; no clock/deadline is mocked here.
  return candidates.reverse().find(element=>{
   if(element.closest('[hidden],[inert]'))return false;
   const style=window.getComputedStyle(element);
   return style.display!=='none'&&style.visibility==='visible';
  })??null;
 }});
}
