import {createContext,useContext,useLayoutEffect,useRef} from 'react';
import type {RoomMessage} from '../shared/types';

export type VisibleTopic={
  key:string; title:string; owner?:string; messages:RoomMessage[]; summary?:string;
  more:boolean; active:boolean; writable:boolean; append:(text:string)=>void;
};
export const TopicContext=createContext<(topic?:VisibleTopic)=>void>(()=>{});

// Bind to the topic actually on screen, including archive selection and loaded history.
export function useVisibleTopic(topic:VisibleTopic){
  const publish=useContext(TopicContext);
  const append=useRef(topic.append);
  append.current=topic.append;
  useLayoutEffect(()=>{
    publish({...topic,append:text=>append.current(text)});
    return ()=>publish();
  },[publish,topic.key,topic.title,topic.owner,topic.messages,topic.summary,topic.more,topic.active,topic.writable]);
}
