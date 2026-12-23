import {useId} from 'react';

export function RoomGem({meeting=false,compact=false}:{meeting?:boolean;compact?:boolean}){
  const id=useId();
  const paint=(name:string)=>'url(#'+id+name+')';
  const size=compact?21:38;
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 48 48" style={{flex:'none'}}>
    <defs>
      <linearGradient id={id+'tile'} x2=".35" y2="1">
        <stop stopColor={meeting?'#abe4ff':'#ffe4a9'}/><stop offset=".54" stopColor={meeting?'#7a94f4':'#ffa068'}/><stop offset="1" stopColor={meeting?'#5349bb':'#cd5551'}/>
      </linearGradient>
      <linearGradient id={id+'china'} x2=".25" y2="1">
        <stop stopColor="#fff"/><stop offset=".55" stopColor={meeting?'#e6f8ff':'#fff5df'}/><stop offset="1" stopColor={meeting?'#98c9f7':'#ffbf8b'}/>
      </linearGradient>
    </defs>
    <rect x="1" y="1" width="46" height="46" rx="14" fill={paint('tile')}/>
    <rect x="2" y="2" width="44" height="44" rx="13" fill="none" stroke="#ffffff66"/>
    {meeting?<g>
      <ellipse cx="24" cy="35" rx="15" ry="5" fill="#33218f77"/>
      <path d="M20 26h8l2 10H18z" fill="#acc5ff"/>
      {[14,34].map(x=><rect key={x} x={x-5} y="11" width="10" height="14" rx="4" fill="#384599"/>)}
      <circle cx="24" cy="12" r="6" fill="#ffe0a2"/>
      <ellipse cx="24" cy="25" rx="18" ry="9" fill="#6180d6"/>
      <ellipse cx="24" cy="23" rx="18" ry="9" fill={paint('china')}/>
      <path d="m25 18 7 2-4 4-7-2z" fill="#869fec"/>
      {[12,36].map(x=><rect key={x} x={x-5} y="28" width="10" height="11" rx="4" fill="#4547a8" stroke="#aabaff" strokeWidth="1.5"/>)}
    </g>:<g>
      <ellipse cx="24" cy="37" rx="16" ry="5" fill="#9d302aa6"/>
      <ellipse cx="24" cy="35" rx="16" ry="4" fill={paint('china')}/>
      <path d="M33 20C44 16 42 30 32 30" stroke="#ffedd0" strokeWidth="4" fill="none"/>
      <path d="M9 19H35Q35 36 22 36T9 19" fill={paint('china')}/>
      <ellipse cx="22" cy="19" rx="12" ry="4" fill="#994523" stroke="#fff" strokeWidth="2"/>
      <path d="M18 13c-4-4 3-4 0-8m8 8c-4-4 3-4 0-8" stroke="white" strokeWidth="2.6" strokeLinecap="round" fill="none"/>
      <path d="M22 32l-4-4c-2-3 2-5 4-2 2-3 6-1 4 2z" fill="#ef7255"/>
    </g>}
  </svg>;
}
