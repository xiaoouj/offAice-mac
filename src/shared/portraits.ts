/** A portrait is only a visual preset. It never selects a provider or account. */
export const PORTRAITS = {
  codex: {name:'GPT', color:'#7b6fd6', motto:'交给我，代码我来理顺。'},
  dsh: {name:'大肥鱼', color:'#3c66d9', motto:'收到！马上开工～'},
  gemini: {name:'Gemini', color:'#9d64e5', motto:'喵 ฅ(>ω<)ฅ，我是 Gemini'},
  claude: {name:'Claudia', color:'#d9692f', motto:'翻开书，先把问题想清楚。'},
  grok: {name:'Grok', color:'#635e8f'},
  kimi: {name:'Kimi', color:'#4984dd'},
  glm: {name:'GLM', color:'#4679be'},
  qwen: {name:'Qwen', color:'#7765dd'},
  seed: {name:'Seed', color:'#409797'},
  mistral: {name:'Mistral', color:'#d77732'},
  llama: {name:'Llama', color:'#6470c8'},
  minimax: {name:'MiniMax', color:'#d35b7a'},
  hunyuan: {name:'混元', color:'#4d96a7'},
};
export type PortraitId = keyof typeof PORTRAITS;
export function isPortraitId(v:unknown): v is PortraitId {
  return typeof v === 'string' && Object.hasOwn(PORTRAITS,v);
}
