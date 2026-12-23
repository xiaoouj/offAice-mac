import {memo} from 'react';

// Etching is deterministic. Sharing the paths across all cards keeps pointer work in CSS.
function point(degrees:number,r:number) {
  const a=degrees*Math.PI/180;
  return [+(Math.cos(a)*r).toFixed(2),+(Math.sin(a)*r).toFixed(2)];
}
const path=(n:number,f:(i:number)=>string)=>Array.from({length:n},(_,i)=>f(i)).join(' ');
const ticks=path(120,i=>'M'+point(i*3,130)+'L'+point(i*3,i%5===0?122:127));
const lattices=[8,12,6,10].map((n,v)=>path(n,i=>{
  const a=360*i/n+v*9;
  return 'M'+point(a,133)+'L'+point(a+360*(v===1?3:2)/n,133)+'M'+point(a,104)+'L'+point(a+180/n,122)+'L'+point(a+360/n,104);
}));
const star='M0 -9Q.9 -1.1 7 0Q.9 1.1 0 9Q-.9 1.1 -7 0Q-.9 -1.1 0 -9Z';
const crystals=Array.from({length:4},(_,v)=>{
  let seed=197+v*31;
  function rand(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;}
  return path(200,()=>{
    const x=Math.floor(300*rand()),y=Math.floor(494*rand()),s=(rand()*1.52+.3).toFixed(2);
    return 'M'+x+' '+y+'l'+s+' '+s+'v-'+s+'z';
  });
});
export const HoloBed=memo(function HoloBed({variant:v}:{variant:number}){
  return <span className="holo-bed" aria-hidden="true">
    <svg viewBox="0 0 300 456" preserveAspectRatio="xMidYMin slice" fill="none">
      <g transform="translate(150 147)" stroke="currentColor">
        <circle r="140" strokeWidth=".7"/><circle r="137" strokeWidth=".55"/>
        <circle r="133" strokeWidth="1.15"/><circle r="119" strokeWidth=".65"/>
        <path d={ticks} strokeWidth=".9"/><path d={lattices[v]} strokeWidth=".56"/>
        <circle r="113" strokeDasharray="2 4" strokeWidth="1.2"/>
        <path d="M-148 0h296M0 -146v285" strokeWidth=".44"/>
        {[0,45,90,135,180,225,270,315].map(a=><path key={a} transform={'rotate('+a+') translate(0 -133)'} d="M0 -7L3.5 0L0 7L-3.5 0Z" fill="white" strokeWidth=".9"/>)}
      </g>
    </svg>
    <span className="holo-spectrum"/>
    <svg className="holo-flakes" viewBox="0 0 300 520" preserveAspectRatio="none" fill="currentColor">
      <path d={crystals[v]}/>
      {[[29,92],[267,68],[47,239],[254,272],[32,331],[277,347],[68,377],[233,373],[80,119],[226,167],[23,194],[270,223],[121,257],[49,297],[259,121],[164,333]].map(([x,y],i)=>
        <path key={i} d={star} transform={'translate('+x+' '+(y+(v*9+i*3)%23)+') scale('+(i%3===0?1.14:i%3===1?.48:.72)+')'}/>)}
    </svg>
  </span>;
});

export const HoloGlass=memo(function HoloGlass(){
  return <span className="holo-glass" aria-hidden="true">
    <span className="holo-filigree"/>
    <svg className="holo-etch" viewBox="0 0 300 520" fill="none" stroke="currentColor" preserveAspectRatio="none">
      {[false,true].map(right=><g key={String(right)} transform={right?'translate(300 0) scale(-1 1)':undefined}>
        <path d="M13 56V92L9 96V279L13 283V328L44 359H85M9 302L9 334L38 363H70M10 457V481L39 510H108M14 468V480L40 506H65" strokeWidth=".8"/>
        <path d="M13 68L9 75L13 82L17 75Z M13 286L9 294L13 302L17 294Z M47 359L55 356L63 359L55 362Z" strokeWidth=".9"/>
        <path d="M19 324L41 346L30 344Z M15 487L33 505L19 501Z" strokeWidth=".9"/>
        <path d="M104 10H60L57 13H35M109 510H129L141 503H150M129 510h21" strokeWidth=".9"/>
        <path d={star} transform="translate(81 359) scale(.65)" fill="currentColor" stroke="none"/>
      </g>)}
      <path d="M150 498L158 506L150 514L142 506Z" fill="none" strokeWidth=".8"/>
      <path d={star} transform="translate(150 506) scale(.54)" stroke="none" fill="currentColor"/>
    </svg>
    <span className="holo-rim"/>
  </span>;
});
