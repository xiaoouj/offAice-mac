import {createRoot, type Root} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {Icons, Sidebar, Overview, type SidebarData, type OverviewData} from './Workbench.tsx';

const roots=new WeakMap<HTMLElement,{root:Root; snapshot:string}>();
export function unmount(el:HTMLElement | null) {
  if (!el) return;
  roots.get(el)?.root.unmount();
  roots.delete(el);
}
export function mount(el:HTMLElement, data:SidebarData | OverviewData, icons:Record<string,string>) {
  const snapshot=JSON.stringify(data);
  let entry=roots.get(el);
  if (entry?.snapshot===snapshot) return;
  if (!entry) {
    entry={root:createRoot(el),snapshot:''};
    roots.set(el,entry);
  }
  const {root}=entry;
  // Legacy handlers restore scroll and focus synchronously after render().
  flushSync(()=>root.render(<Icons.Provider value={icons}>
    {'rooms' in data ? <Sidebar {...data}/> : <Overview {...data}/>}
  </Icons.Provider>));
  entry.snapshot=snapshot;
}
export {conversation,streamText} from './Conversation.tsx';
