// The collection is a visual game only. Do not copy settings, credentials or roles into it.
export function drawPack<T extends {id:string}>(cards:T[],owned:ReadonlySet<string>,random=Math.random){
  const remaining=[...cards];
  const hand:T[]=[];
  while(hand.length<3&&remaining.length){
    const fresh=remaining.filter(c=>!owned.has(c.id));
    const candidates=fresh.length?fresh:remaining;
    const item=candidates[Math.floor(random()*candidates.length)];
    hand.push(item);
    remaining.splice(remaining.indexOf(item),1);
  }
  return hand;
}

export function packProgress(start:number,x0:number,x:number,width:number) {
  return Math.max(start,Math.min(1,start+(x0-x)/Math.max(1,width*.91)));
}
