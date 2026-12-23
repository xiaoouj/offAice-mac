import test from 'node:test';
import assert from 'node:assert/strict';
import {drawPack,packProgress} from '../src/shared/card-pack';
import {PORTRAITS} from '../src/shared/portraits';

test('every preset and extra portrait can be collected, with no duplicate in a hand',()=>{
  const pool=[...Object.keys(PORTRAITS),'member-hidden'].map(id=>({id}));
  const owned=new Set<string>();
  const order=pool.map(c=>c.id);
  for(let i=0;i<Math.ceil(pool.length/3)+2;i++){
    const hand=drawPack(pool,owned,()=>i%2?.999:0);
    assert.equal(hand.length,3);
    assert.equal(new Set(hand.map(c=>c.id)).size,3);
    assert.equal(hand.filter(c=>!owned.has(c.id)).length,Math.min(3,pool.length-owned.size));
    hand.forEach(c=>owned.add(c.id));
  }
  assert.deepEqual(owned,new Set(order));
  assert.deepEqual(pool.map(c=>c.id),order);
});
test('opening a small or empty catalogue does not insert placeholders',()=>{
  assert.deepEqual(drawPack([],new Set()),[]);
  const card={id:'one'};
  assert.deepEqual(drawPack([card],new Set(['one'])),[card]);
});
test('tear resumes at the release point, cannot untear, and stops at the left edge',()=>{
  const half=packProgress(0,310,219,200);
  assert.equal(half,.5);
  assert.equal(packProgress(half,195,208,200),half);
  assert.equal(packProgress(half,195,104,200),1);
  assert.equal(packProgress(half,195,-100,200),1);
});
