const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const mdInline = text => esc(text)
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
const mdTableCells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
// Keep the original message in storage. Only break very dense prose; never
// reflow source code, tables, existing lists or a deliberately short answer.
function readableParagraphs(value){
  let code=false;
  return String(value||'').split('\n').map(line=>{
    if(/^\s*(?:```|~~~)/.test(line)){code=!code;return line}
    if(code||line.length<150||/^\s*(?:\||[-*+]\s|#{1,6}\s|>|[\d]+[.)]\s|[{[]|<)/.test(line)||line.includes('`'))return line;
    const blocks=[];
    let out='';
    for(const sentence of line.split(/(?<=[。！？])(?=[^”’）〉】」』])/)){
      if(out&&(out.length>100||/^(?:依据|风险|原因|结论|建议|下一步|影响|优先|依赖面|兼容性|数据丢失与一致性|监控验证|未执行|待确认|待核对|注意)[：:]/.test(sentence.trimStart()))){
        blocks.push(out.trim());out='';
      }
      out+=sentence;
    }
    if(out)blocks.push(out.trim());
    return blocks.join('\n\n');
  }).join('\n');
}
// Give a plain-text report a scan path without changing its wording or interpreting a tool call.
function teamReportMarkdown(value){
  let fenced=false;
  const text=readableParagraphs(value).split('\n').map(line=>{
    if(/^\s*(?:```|~~~)/.test(line)){fenced=!fenced;return line}
    if(fenced)return line;
    const match=line.match(/^(结论|核心结论|建议|风险|依据|影响|依赖面|兼容性|数据丢失与一致性|监控验证|数据风险|回滚|未执行|下一步|待确认|待核对)[：:]\s*(.+)$/);
    return match?'## '+match[1]+'\n'+match[2]:line;
  }).join('\n');
  return renderMarkdown(text);
}
function visibleStream(value){
  const match=/<\/?\s*[|｜]{1,2}(?:\s*DSML|\s*d?s?m?l?$)/i.exec(value);
  if(match)return value.slice(0,match.index).trimEnd();
  return value.replace(/<$/,'');
}
function renderMarkdown(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (/^```/.test(line.trim())) {
      const body = [];
      index += 1;
      while (index < lines.length && !/^```/.test(lines[index].trim())) body.push(lines[index++]);
      index += 1;
      out.push(`<pre class="md-code"><code>${esc(body.join('\n'))}</code></pre>`);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{3,}/.test(lines[index + 1] || '')) {
      const head = mdTableCells(line);
      const rows = [];
      index += 2;
      while (index < lines.length && /^\s*\|.*\|\s*$/.test(lines[index])) rows.push(mdTableCells(lines[index++]));
      out.push(`<div class="md-table"><table><thead><tr>${head.map(cell => `<th>${mdInline(cell)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${mdInline(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      out.push(`<h${heading[1].length + 2} class="md-h">${mdInline(heading[2])}</h${heading[1].length + 2}>`);
      index += 1;
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items = [];
      while (index < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[index])) items.push(lines[index++].replace(/^\s*([-*+]|\d+[.)])\s+/, ''));
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.map(item => `<li>${mdInline(item)}</li>`).join('')}</${tag}>`);
      continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      out.push('<hr>');
      index += 1;
      continue;
    }
    if (!line.trim()) {
      index += 1;
      continue;
    }
    const para = [];
    while (index < lines.length && lines[index].trim() && !/^(```|#{1,4}\s|\s*([-*+]|\d+[.)])\s+|\s*\|.*\|\s*$)/.test(lines[index])) para.push(lines[index++]);
    if (!para.length) para.push(lines[index++]);
    out.push(`<p>${para.map(mdInline).join('<br>')}</p>`);
  }
  return out.join('');
}
const csrfToken = document.querySelector('meta[name="airoom-csrf"]')?.getAttribute('content') || '';
const shellBridge = window.airoomDesktop;
const desktopBridge = typeof shellBridge?.rpc === 'function' ? shellBridge : null;
if (shellBridge?.platform === 'darwin') {
  document.documentElement.classList.add('desktop-darwin');
}

const icons = {
  alert: '<path d="M12 3 2 20h20z"/><path d="M12 10v4"/><path d="M12 17.5v.01"/>',
  logo: '<path d="M3 20h18M6 20v-9a6 6 0 0 1 12 0v9M10 20v-8a2 2 0 0 1 4 0v8"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>',
  folder: '<path d="M3 6h7l2 3h9v10H3z"/>',
  box: '<path d="m3 7 9-4 9 4-9 4zM3 7v10l9 4 9-4V7M12 11v10"/>',
  model: '<path d="M12 2v20M2 12h20M5 5l14 14M19 5 5 19"/><circle cx="12" cy="12" r="5"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 19v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2m1-14a3 3 0 0 1 0 6m1 2a4 4 0 0 1 4 4v2"/>',
  round: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/>',
  cup: '<path d="M4 9h13v5a6 6 0 0 1-6 6h-1a6 6 0 0 1-6-6zm13 1h2a2 2 0 0 1 0 4h-2M8 3v3m5-3v3"/>',
  cards: '<rect x="7" y="5" width="13" height="16" rx="2"/><path d="M16 2H5a2 2 0 0 0-2 2v12m8-4h5m-2.5-2.5v5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="m9 3-.5 3-2 1.2-2.7-1-2 3.6 2.3 1.9v2.4L1.8 16l2 3.5 2.8-1 2 1.2.4 2.3h4l.5-2.4 2-1.2 2.7 1 2-3.5-2.3-1.9v-2.4l2.3-1.9-2-3.5-2.8 1-2-1.2L13 3z"/>',
  play: '<path d="m8 5 11 7-11 7z"/>',
  send: '<path d="M12 19V5m0 0-6 6m6-6 6 6"/>',
  pause: '<path d="M9 5v14m6-14v14"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  shield: '<path d="m12 3 8 3v6a10 10 0 0 1-8 9 10 10 0 0 1-8-9V6zM9 12l2 2 4-4"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  check: '<path d="m5 12 4 4 10-10"/>',
  file: '<path d="M6 3h8l4 4v14H6zm8 0v5h4m-9 4h6m-6 4h6"/>',
  diff: '<path d="M6 3h8l4 4v14H6zm8 0v5h4m-9 4h6m-3-3v6m-3 3h6"/>',
  spark: '<path d="M12 3l2.2 6.2L20 12l-5.8 2.8L12 21l-2.2-6.2L4 12l5.8-2.8z"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  'terminal-mark': '<path d="m5 6 6 6-6 6m8 0h6"/>',
  flip: '<path d="M4 12a8 8 0 0 1 13.7-5.6L20 8.5M20 4v4.5h-4.5M20 12a8 8 0 0 1-13.7 5.6L4 15.5M4 20v-4.5h4.5"/>',
  upload: '<path d="M12 15V4m0 0-4 4m4-4 4 4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>',
  compose: '<path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/><path d="M17.5 3.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z"/>',
  more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  'chevron-right': '<path d="m10 7 5 5-5 5"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
  activity: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
  arrowUp: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  zap: '<path d="M13 2 4 14h7l-1 8 10-12h-7z"/>',
  db: '<ellipse cx="12" cy="5.5" rx="7.5" ry="3"/><path d="M4.5 5.5v13c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3v-13M4.5 12c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="m7.5 9.5 3 2.5-3 2.5M12.5 14.5h4"/>',
  pin: '<path d="m12 17v5M9 4h6l1 6 2 2v2H6v-2l2-2z"/>',
  archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8M10 12h4"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-14M10 11v6M14 11v6"/>',
  restore: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5"/>',
  edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  move: '<path d="M4 7h10l3 3h3v9H4zM12 12l3 3-3 3m-4-3h7"/>',
  briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a13.5 13.5 0 0 0 0 18 13.5 13.5 0 0 0 0-18z"/>',
  plug: '<path d="M12 22v-5M9 8V2M15 8V2M7 8h10v4a5 5 0 0 1-10 0z"/>',
};
const icon = name => `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24">${icons[name] || ''}</svg>`;
const btn = (label, action, opts = {}) =>
  `<button type="button" class="btn ${opts.className || ''}" data-action="${action}"` +
  (opts.id == null ? '' : ` data-id="${esc(opts.id)}"`) + (opts.disabled ? ' disabled' : '') +
  `>${opts.icon ? icon(opts.icon) : ''}${esc(label)}</button>`;
const badge = (text, tone = '') => `<span class="badge ${tone}">${esc(text)}</span>`;

/**
 * Built-in Official v2 Character Roster (bundled locally from chen-006/meow-ai-arena/art/v2, MIT).
 * Automatically matched when selecting corresponding model families, and customizable via upload.
 */
const BUILTIN_CHARACTERS = [
  {
    id: 'codex', name: 'Codex', theme: 'codex', code: 'NO.011 · CODEX', badgeNum: '11', badgeTag: 'CDX',
    shortLabel: '工程搭档', modelMatch: 'codex|gpt-|chatgpt|\\bo[134](?:-|$)', defaultModel: 'gpt-4.1-mini',
    desc: '把需求拆成可验证的变更，读代码、定位问题，并交付可审阅的实现。',
    story: '夜班的 Astra 喜欢把报错画成星图。最后一颗星亮起时，她才肯合上电脑。',
    skills: ['代码与工程分析', '问题定位与实现', '变更审阅与验证'],
    defaultPerms: ['授权文件只读', '生成 Diff 提案', '只读 Git'],
  },
  {
    id: 'opus', name: 'Opus', theme: 'opus', code: 'NO.001 · CLAUDE', badgeNum: '01', badgeTag: 'OPUS',
    shortLabel: '主控规划', modelMatch: 'claude|opus|sonnet|haiku', defaultModel: 'claude-sonnet-4-6',
    desc: '沉稳统筹全局的主控助手，擅长目标拆解、架构设计与多模型编排。',
    story: 'Opus 的桌上总有一壶热茶。等大家说完，她才翻开写满分工的手账。',
    skills: ['目标拆解与多模型编排', '高质量长文与代码架构', '变更提案统筹'],
    defaultPerms: ['工作区只读', '生成 Diff 提案', '只读 Git', '编排调度'],
  },
  {
    id: 'gemini', name: 'Gemini', theme: 'gemini', code: 'NO.002 · GOOGLE', badgeNum: '02', badgeTag: 'GEM',
    shortLabel: '长文研究', modelMatch: 'gemini|google', defaultModel: 'gemini-2.5-pro',
    desc: '百万上下文资料检索专家，擅长通读整仓文档、精准引用出处并起草方案。',
    story: 'Gemini 收集不同颜色的书签。两本书说法相左时，她会给它们系上同一条丝带。',
    skills: ['超长上下文资料提取', '多文件交叉引用', '规格缺口识别'],
    defaultPerms: ['授权文件只读', '生成 Diff 提案', '提交交接单'],
  },
  {
    id: 'deepseek', name: 'DeepSeek', theme: 'deepseek', code: 'NO.003 · DEEPSEEK', badgeNum: '03', badgeTag: 'R1',
    shortLabel: '深度审校', modelMatch: 'deepseek|(?:^|/)r1(?:-|$)', defaultModel: 'deepseek-reasoner',
    desc: '冷静严谨的深度推理审校官，专挑规格漏洞、参数编造与逻辑边界问题。',
    story: 'DeepSeek 爱下盲棋。每当她把棋子放回盒里，就有人发现自己漏算了一步。',
    skills: ['深度链式逻辑推演', '异构模型独立严审', '退回修订与风控'],
    defaultPerms: ['授权文件只读', '审校与退回交接', '只读 Git Diff'],
  },
  {
    id: 'fable', name: 'Fable', theme: 'fable', code: 'NO.004 · FABLE', badgeNum: '04', badgeTag: 'FAB',
    shortLabel: '创意方案', modelMatch: 'fable', defaultModel: 'gpt-4.1-mini',
    desc: '敏锐的叙事与产品表达专家，擅长把枯燥技术参数打磨成可读性极高的文档。',
    story: 'Fable 随身带着一本只有开头的故事集。每次遇见新朋友，就请对方续写一句。',
    skills: ['产品文案与结构化表达', '多视角方案构思', '会议纪要提炼'],
    defaultPerms: ['授权文件只读', '生成 Diff 提案'],
  },
  {
    id: 'kimi', name: 'Kimi', theme: 'kimi', code: 'NO.005 · MOONSHOT', badgeNum: '05', badgeTag: 'K2',
    shortLabel: '长文档分析', modelMatch: 'kimi|moonshot', defaultModel: 'kimi-k2',
    desc: '条理清晰的长文档速读高手，擅长多份说明书、合同与规格表的对比整理。',
    story: 'Kimi 能记住每本书里折角的那一页。她说，那是上一个读者留下的路标。',
    skills: ['超长文档对比', '结构化表格提取', '资料归档'],
    defaultPerms: ['授权文件只读', '生成 Diff 提案'],
  },
  {
    id: 'glm', name: 'GLM', theme: 'glm', code: 'NO.006 · ZHIPU', badgeNum: '06', badgeTag: 'GLM',
    shortLabel: '全栈工程', modelMatch: 'glm|zhipu', defaultModel: 'glm-4.5',
    desc: '稳健务实的工程实现伙伴，擅长工具调用、脚本编写与跨端兼容性排查。',
    story: 'GLM 的抽屉里都是拆开的旧钟。偶尔在深夜，整间办公室会同时响起整点报时。',
    skills: ['工程代码实现', '工具调用编排', '构建与配置核查'],
    defaultPerms: ['授权文件只读', '生成 Diff 提案', '只读 Git'],
  },
  {
    id: 'grok', name: 'Grok', theme: 'grok', code: 'NO.007 · XAI', badgeNum: '07', badgeTag: 'GRK',
    shortLabel: '犀利洞察', modelMatch: 'grok|xai', defaultModel: 'grok-3',
    desc: '直击痛点的发散思考者，适合在圆桌比稿中提供打破常规的备选视角。',
    story: 'Grok 总坐在会议桌的另一头。全票通过时，她会笑着举起一张反对票。',
    skills: ['反直觉视角挑战', '快速定位瓶颈', '圆桌方案破局'],
    defaultPerms: ['授权文件只读', '生成 Diff 提案'],
  },
  {
    id: 'qwen', name: 'Qwen', theme: 'qwen', code: 'NO.008 · ALIBABA', badgeNum: '08', badgeTag: 'QWN',
    shortLabel: '中文工程', modelMatch: 'qwen|tongyi', defaultModel: 'qwen3-coder',
    desc: '精通中文技术生态与代码重构的全能队员，兼顾编码速度与说明规范。',
    story: 'Qwen 喜欢给新工具取中文小名。她的第一本词典里，还夹着手写的程序。',
    skills: ['中文工程文档与编码', '本地工具高效调用', '多语言术语校对'],
    defaultPerms: ['授权文件只读', '生成 Diff 提案', '只读 Git'],
  },
  {
    id: 'mimo', name: 'MiMo', theme: 'mimo', code: 'NO.009 · XIAOMI', badgeNum: '09', badgeTag: 'MMO',
    shortLabel: '轻量高速', modelMatch: 'mimo|xiaomi', defaultModel: 'mimo-v2',
    desc: '轻巧敏捷的快速响应队员，适合高频小任务、摘要提取与快速校验。',
    story: 'MiMo 滑着轮滑鞋穿过走廊。等电梯到达时，她已经送完了今天的第一叠便签。',
    skills: ['高速轻量响应', '批量条目整理', '格式一致性检查'],
    defaultPerms: ['授权文件只读', '生成 Diff 提案'],
  },
  {
    id: 'ernie', name: 'Ernie', theme: 'ernie', code: 'NO.010 · BAIDU', badgeNum: '10', badgeTag: 'ERN',
    shortLabel: '知识校对', modelMatch: 'ernie|wenxin|baidu', defaultModel: 'ernie-4.5',
    desc: '细致的知识归纳与中文措辞校对官，擅长把关技术手册的专业术语规范。',
    story: 'Ernie 在窗边养了一盆薄荷。每找到一个更贴切的词，她就摘一片放进茶里。',
    skills: ['术语与知识核查', '中文润色校对', '结构化目录编排'],
    defaultPerms: ['授权文件只读', '生成 Diff 提案'],
  },
  {
    id:'minimax', name:'MiniMax', theme:'minimax', code:'NO.011 · MINIMAX', badgeNum:'11', badgeTag:'MMX',
    shortLabel:'应用开发', modelMatch:'mini[-_ ]?max', defaultModel:'minimax-m4',
    desc:'把产品需求拆成用户能试用、团队能验收的改动。',
    story:'开会前，MiniMax 会把要验证的操作按顺序写在便签上。',
    skills:['界面流程梳理','应用开发','交互验收'], defaultPerms:['授权文件只读','生成 Diff 提案'],
  },
];

// Map legacy demo role IDs transparently to the new built-in v2 characters
const LEGACY_ROLE_ALIAS = { luma: 'opus', iris: 'gemini', vela: 'deepseek' };

const statusLabels = {
  ready: ['待运行', ''],
  planned: ['待确认计划', 'amber'],
  waiting: ['等待交接', 'amber'],
  running: ['思考与执行中', 'blue'],
  paused: ['已暂停', 'amber'],
  pending_approval: ['待审变更', 'amber'],
  done: ['回复完成', 'mint'],
  failed: ['运行失败', 'red'],
  cancelling: ['停止中', 'red'],
  cancelled: ['已取消', 'red'],
  needs_check: ['需核对', 'amber'],
  review: ['待交接', 'amber'],
};

const engineLabels = {
  builtin: 'AI ROOM 内置引擎', pi: '内置引擎', 'builtin-pi': '内置引擎',
  vercel: '内置引擎', readonly: '只读引擎',
  'acp:claude': 'Claude Code', 'acp:codex': 'Codex CLI',
  'acp:gemini': 'Gemini CLI', 'acp:opencode': 'OpenCode', 'acp:custom': '自定义 CLI',
  'builtin-vercel': '内置引擎',
  'builtin-demo': '演示模式',
};

const modeLabels = { solo: '单人对话', auto: '自动编排', manual: '手动分派' };

const rooms = {
  meeting: { label: '会议室', icon: 'users', title: '开一场有结论的会' },
  roundtable: { label: '圆桌', icon: 'round', title: '同一个问题，各自作答' },
  lounge: { label: '闲聊室', icon: 'cup', title: '茶歇闲聊室' },
};

// Rooms that are not built yet. They stay visible but greyed out and never enterable, so the UI
// only promises what it can deliver. The old room.start/reveal/summarize flow is kept in place
// (renderRoom and its handlers) for the real meeting room / roundtable work later.
// Lounge is not listed: it is a plain chat with the lead role and works today.
const COMING_SOON_ROOMS = {};
const isComingSoon = id => Object.hasOwn(COMING_SOON_ROOMS, id);

// Settings search index: every setting item (not only page names), so the search box can find
// "通知声音" or "超时" and jump to the item. `label` is the row title shown on the page.
const SETTINGS_INDEX = [
  { tab: 'general', label: '界面布局', kw: '知识工作 软件工程 布局 简洁 遥测' },
  { tab: 'permissions', label: '文件写入保护', kw: 'diff 提案 落盘 写入 审批 检查点 硬拦截' },
  { tab: 'general', label: '发送消息', kw: 'enter 回车 cmd 快捷键 发送' },
  { tab: 'general', label: '实时遥测指标栏', kw: '遥测 指标 吞吐 缓存 上下文' },
  { tab: 'general', label: '按模型自动匹配角色', kw: '角色 匹配 模型' },
  { tab: 'appearance', label: '角色卡渲染模式', kw: '3d 光栅 卡牌 视差' },
  { tab: 'appearance', label: '办公室视图', kw: '画板 工作室 紧凑 卡片' },
  { tab: 'appearance', label: '主控角色形象', kw: '主控 角色 形象 切换' },
  { tab: 'appearance', label: '角色卡馆', kw: '卡馆 立绘 上传' },
  { tab: 'shortcuts', label: '发送消息', kw: 'enter 快捷键 发送' },
  { tab: 'shortcuts', label: '输入框换行', kw: 'shift enter 换行' },
  { tab: 'shortcuts', label: '快捷处理审批卡', kw: '数字键 审批 1 2 3' },
  { tab: 'shortcuts', label: '收起浮层 / 退出搜索', kw: 'esc 浮层 搜索' },
  { tab: 'shortcuts', label: '打开设置', kw: 'cmd 逗号 设置' },
  { tab: 'shortcuts', label: '折叠 / 展开左侧栏', kw: 'cmd b 侧栏 折叠' },
  { tab: 'shortcuts', label: '搜索会话', kw: 'cmd k 搜索 会话' },
  { tab: 'notifications', label: '任务完成时通知', kw: '通知 完成' },
  { tab: 'notifications', label: '等待审批时提醒', kw: '通知 审批 提醒' },
  { tab: 'notifications', label: '轻柔提示音', kw: '声音 提示音 音效 通知' },
  { tab: 'notifications', label: '发送测试通知', kw: '测试 通知 权限' },
  { tab: 'models', label: '服务商与 API Key', kw: '模型 服务商 api key 密钥 接口地址 协议 magpie openai anthropic deepseek' },
  { tab: 'models', label: '执行引擎', kw: '引擎 pi vercel' },
  { tab: 'models', label: '模型参数', kw: '上下文窗口 最大输出 温度 思考深度 模型 id' },
  { tab: 'network', label: '启用联网检索与网页抓取', kw: '联网 网络 搜索 网页 抓取 互联网' },
  { tab: 'network', label: '默认搜索引擎', kw: '搜索 引擎 检索 端点' },
  { tab: 'network', label: 'HTTP/HTTPS 代理地址', kw: '代理 proxy http https' },
  { tab: 'network', label: '域名访问策略', kw: '域名 白名单 黑名单 ssrf 隔离' },
  { tab: 'network', label: '抓取网页前弹窗审批', kw: '抓取 网页 审批 安全' },
  { tab: 'mcp', label: 'MCP 扩展服务', kw: 'mcp server stdio http sse 扩展 插件' },
  { tab: 'mcp', label: '已发现技能包（Skills）', kw: 'skills 技能 skill.md 指令' },
  { tab: 'mcp', label: '额外技能扫描目录', kw: '技能 目录 扫描 路径' },
  { tab: 'memory', label: '长期偏好记忆', kw: '记忆 memory 偏好 规则 上下文' },
  { tab: 'permissions', label: '默认执行权限', kw: '权限 请求批准 帮我批准 完全访问 自动编辑 全自动 worktree 主控代批 代审批' },
  { tab: 'permissions', label: '终端命令审批策略', kw: '审批 白名单 命令 语法检查 node --check' },
  { tab: 'permissions', label: '审批记录', kw: '主控 代批 依据 操作 批准人' },
  { tab: 'permissions', label: '单轮最大工具步数', kw: '步数 工具 不限 护栏' },
  { tab: 'permissions', label: '单轮 Token 预算', kw: 'token 预算 不限 护栏' },
  { tab: 'permissions', label: '单轮时间预算（分钟）', kw: '超时 时间 预算 分钟 不限' },
  { tab: 'permissions', label: '命令超时上限（秒）', kw: '超时 命令 秒' },
  { tab: 'permissions', label: '已挂载的 Harness 工具集', kw: '工具 挂载 harness run_command 派遣' },
  { tab: 'environment', label: '守护进程 PID', kw: 'pid 守护进程 内核' },
  { tab: 'environment', label: '本地 IPC 通道', kw: 'ipc socket 通道' },
  { tab: 'environment', label: '当前活跃线路', kw: '线路 提供方' },
  { tab: 'environment', label: '运行状态与待审闸门', kw: '运行 待审 闸门' },
  { tab: 'environment', label: '本机外部 CLI 检测', kw: 'codex claude gemini opencode agy dsh cli 检测 安装 沙箱 登录' },
  { tab: 'environment', label: '敏感文件拦截', kw: '敏感 文件 拦截 密钥' },
  { tab: 'environment', label: '命令环境变量脱敏', kw: '环境变量 脱敏' },
  { tab: 'environment', label: '外部 CLI 环境变量白名单', kw: 'acp cli 环境变量 白名单 脱敏' },
  { tab: 'environment', label: '外部 CLI MCP 进度桥接', kw: 'mcp 桥接 进度 report_progress complete_task acp' },
  { tab: 'environment', label: '只读引擎与房间讨论硬隔离', kw: '只读 房间 硬拦截 隔离' },
  { tab: 'environment', label: '密钥存储方式', kw: 'vault 保险箱 密钥 存储' },
  { tab: 'sessions', label: '活跃会话', kw: '会话 活跃' },
  { tab: 'sessions', label: '已归档会话', kw: '归档 会话' },
  { tab: 'sessions', label: '回收站', kw: '回收站 清空 删除' },
  { tab: 'sessions', label: '历史演示对话', kw: '演示 清理' },
];
const SETTINGS_TAB_NAMES = {
  general: '通用', appearance: '外观与角色', shortcuts: '快捷键', notifications: '通知', models: '引擎配置',
  network: '网络与搜索', mcp: 'MCP 与技能', memory: '长期记忆',
  permissions: '权限与审批', environment: '环境与内核', sessions: '会话列表',
};
/** Pure: every whitespace-separated word of the query must appear in the text (case-insensitive).
 *  A long CJK word also matches when all of its 2-character chunks appear, so 「通知声音」 finds 提示音. */
function settingsMatchesQuery(text, query) {
  const words = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hay = String(text || '').toLowerCase();
  const hit = word => hay.includes(word)
    || (word.length > 2 && /[\u4e00-\u9fff]/.test(word) && (word.match(/.{1,2}/gu) || []).every(chunk => hay.includes(chunk)));
  return words.length > 0 && words.every(hit);
}
/** Pure: setting items matching the query, capped so the nav stays short. */
function settingsItemHits(query, limit = 12) {
  if (!String(query || '').trim()) return [];
  return SETTINGS_INDEX.filter(item => settingsMatchesQuery(`${item.label} ${item.kw}`, query)).slice(0, limit);
}

const ui = {
  view: 'home',          // home | session | office | desk | roles | meeting | roundtable | lounge
  surface: 'personal', benchStep: null, benchTab: 'result', folded: new Set(), expandedMembers: new Set(),
  leadCharId: 'opus',    // active Personal Agent character (auto-matched by selected model!)
  desk: 'gemini',
  activeSessionId: null,
  draft: '',
  draftAttachments: [],   // pasted images / files staged for the next message
  draftCaret: 0,
  completionMenu: null,   // { kind:'mention'|'slash', query, matches, index }
  lastSentMessage: '',    // for ArrowUp recall
  modelFanScope: 'global',// 'global' | 'session'
  composeMode: 'solo', leadPins:[],leadReview:true,leadForSession:null,
  initialPermission: null,
  directDrafts: new Map(),
  jobDrafts: new Map(),
  selectedWorkspaceId: null,
  officeLayout: 'map',
  inspectorOpen: false,
  inspectorTab: 'harness',
  sessionTools: null,
  sessionToolMutation: false,
  selectedDiffId: null,
  cardMode: '3d',
  flippedCards: new Set(),
  gitOutput: '',
  gitCmd: 'status',
  streamingText: '',
  liveUsage: null,
  navOpen: false,
  sidebarCollapsed: false,
  searchOpen: false,
  sessionQuery: '',
  sessionWs: 'all',
  sessionTab: 'active',  // active | archived | deleted
  trashState: { archived: [], deleted: [], counts: { archived: 0, deleted: 0 } },
  sessionMenu: null,     // { sessionId, x, y }
  modelOptions: [],
  deskDrafts: new Map(),
  modelFanOpen: false,
  modelFanFilter: '',
  discoveredModels: [],
  discoveringModels: false,
  settingsTab: 'models',
  settingsEngine: null,
  settingsService: {},
  draftExecution: null,
  manualLeadDraft: null,
  fanEngine: null,
  settingsQuery: '',
  settingsAdvancedOpen: false, // keep the 高级 fold open across re-renders while editing
  settingsHit: null,           // label of the row a search hit should reveal and highlight
  networkSettings: { enabled: true, searchProvider: 'auto', customSearchEndpoint: '', proxyUrl: '', allowedDomains: [], blockedDomains: [], requireFetchApproval: false, timeoutMs: 15000, maxFetchBytes: 524288 },
  mcpServers: [],
  skillsState: { globalDirs: [], extraDirs: [], skills: [] },
  personalMemory: { content: '', updatedAt: null },
  harnessSettings: { maxStepsPerRun: 0, commandTimeoutMs: 120000, commandApprovalPolicy: 'always_ask', defaultPermission: 'ask', maxTokensPerRun: 0, maxMinutesPerRun: 30, defaultSoloBudget: 20 },
  appPrefs: {
    layoutMode: 'engineering',
    sendKey: 'enter',
    queueMode: 'queue',
    showTelemetry: true,
    autoMatchCharacter: true,
    cardMode: '3d',
    officeLayout: 'map',
    notifyOnComplete: true,
    notifyOnApproval: true,
    soundEffects: false,
    leadCharId: null,
    selectedWorkspaceId: null,
  },
  lastSessionStatuses: new Map(),
  lastAutoMatchModel: undefined, // `${provider}:${modelId}` seen by the last refresh, to detect a model switch
  streamStartAt: 0,
  streamChars: 0,
  liveTps: 0,
  allCommandApprovals: [],
  cliStatus: null,
  customAcp: { label: '自定义 ACP CLI', command: '', args: [], envAllow: [] },
  roles: [],
  roomActiveRoles: [],
  roomParticipants: {},
  daemon: null,
  providers: { activeProvider: 'demo', defaultEngine: 'builtin-pi', profiles: [] },
  characterConfig: { overrides: {}, customCharacters: [], officeRoster: ['opus', 'gemini', 'deepseek'] },
  workspaces: [],
  sessions: [],
  activeDetail: null,
  workspaceFiles: [],
  allChangesets: [],
  roomStates: {},
  roomDrafts: {},
  draftSource: null,
};

const dialog = $('#dialog');
let toastTimer;

function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

/** Strip Electron IPC wrapping so users see a clean, friendly message. */
function cleanErrorMessage(err) {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  return raw
    .replace(/^Error invoking remote method '[^']*':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .replace(/^Error invoking remote method '[^']*':\s*Error:\s*/i, '')
    .trim() || '操作失败，请稍后重试';
}

async function rpc(method, params = {}) {
  if (desktopBridge) {
    try { return await desktopBridge.rpc(method, params); }
    catch (err) { throw new Error(cleanErrorMessage(err)); }
  }
  const res = await fetch('/api/rpc', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-airoom-token': csrfToken },
    body: JSON.stringify({ method, params }),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error?.message || `RPC ${method} failed`);
  return data.result;
}

// ---- Character & Art Helpers ----
function normalizeCharId(rawId) {
  if (!rawId) return ui.leadCharId || 'opus';
  return LEGACY_ROLE_ALIAS[rawId] || rawId;
}

function allCharacters() {
  const customs = (ui.characterConfig.customCharacters || []).map((c, idx) => ({
    id: c.id,
    name: c.name,
    theme: 'qwen',
    code: `CUSTOM · #${idx + 1}`,
    badgeNum: `C${idx + 1}`,
    badgeTag: 'USER',
    shortLabel: c.shortLabel || '自定义助手',
    modelMatch: c.modelMatch || '',
    desc: c.desc || '用户自定义角色卡',
    skills: ['自定义角色设定', '授权目录只读与提案'],
    defaultPerms: ['工作区只读', '生成 Diff 提案'],
    isCustomCharacter: true,
  }));
  return [...BUILTIN_CHARACTERS, ...customs];
}

function getCharacter(rawId,modelId) {
  const id = normalizeCharId(rawId);
  const role=allCharacters().find(c => c.id === id) || BUILTIN_CHARACTERS[0];
  if(typeof modelId!=='string'||!modelId)return role;
  const name=editionName(role,{modelId});
  return name===role.name?role:{...role,name};
}

function strictMatchCharacterForModel(modelId) {
  const probe = String(modelId || '').trim().toLowerCase();
  if (!probe) return null;
  if(/(?:^|[-_./])fable(?:[-_.:]|$)/.test(probe))return 'fable';
  for (const ch of allCharacters()) {
    if (!ch.modelMatch) continue;
    try {
      const regex = new RegExp(ch.modelMatch, 'i');
      if (regex.test(probe)) return ch.id;
    } catch {
      // Ignore malformed custom user regex
    }
  }
  return null;
}

function matchCharacterForModel(provider, modelId) {
  return strictMatchCharacterForModel(modelId) || (provider === 'anthropic' ? 'opus' : 'opus');
}

function modelMonogram(modelId, displayName) {
  const raw = String(displayName || modelId || '').trim();
  // Strip common router prefixes like "auto/" or "group/" to pick the model's own head letter
  const tail = raw.includes('/') ? raw.split('/').pop() || raw : raw;
  const letterMatch = tail.match(/[a-zA-Z]/);
  const letter = (letterMatch ? letterMatch[0] : (raw[0] || 'M')).toUpperCase();
  let hash = 0;
  for (let i = 0; i < tail.length; i++) hash = (hash * 31 + tail.charCodeAt(i)) >>> 0;
  return { letter, tone: hash % 6 };
}

// Model art is a display variant only. Never change the role, engine or grant.
function modelArtwork(id,modelId) {
  const slug=String(modelId||'').toLowerCase().split('/').pop();
  if(id==='codex' && /(?:^|[-_.])sol(?:[-_.:]|$)/.test(slug))return 'sol';
  if(id==='opus' && /(?:^|[-_.])sonnet(?:[-_.:]|$)/.test(slug))return 'sonnet';
  if(id==='gemini' && /(?:^|[-_.])hydrogen(?:[-_.:]|$)/.test(slug))return 'hydrogen';
  return id;
}

function portraitUrlFor(rawId, modelId) {
  const ch = getCharacter(rawId);
  const ov = ui.characterConfig.overrides?.[ch.id];
  if (ov?.portraitUrl) return { url: ov.portraitUrl, isCustom: true };
  if (ch.isCustomCharacter) return { url: `/assets/characters/opus/portrait.png`, isCustom: false };
  const artId=modelArtwork(ch.id, modelId);
  return { url: `/assets/characters/${artId}/portrait.png`, isCustom: false, artId };
}

function avatarUrlFor(rawId, mood = 'avatar', modelId) {
  const ch = getCharacter(rawId);
  const ov = ui.characterConfig.overrides?.[ch.id];
  if (ov?.avatarUrl) return ov.avatarUrl;
  if (ov?.portraitUrl) return ov.portraitUrl;
  if (ch.isCustomCharacter) return `/assets/characters/opus/avatar.png`;
  const validMoods = ['avatar', 'idle', 'thinking', 'happy', 'proud', 'sleepy'];
  const file = validMoods.includes(mood) ? `${mood}.png` : 'avatar.png';
  const artId=modelArtwork(ch.id,modelId);
  if(artId==='sonnet')return '/assets/characters/sonnet/portrait.png';
  if(['hydrogen','minimax'].includes(artId) && file==='avatar.png')return `/assets/characters/${artId}/idle.png`;
  return `/assets/characters/${artId}/${file}`;
}

function avatar(rawId, mood = 'avatar', modelId) {
  const ch = getCharacter(rawId,modelId);
  return `<span class="avatar" aria-hidden="true"><img src="${esc(avatarUrlFor(ch.id, mood, modelId))}" alt="${esc(ch.name)}"></span>`;
}

function officeRosterCharacters() {
  const ids = ui.characterConfig.officeRoster?.length ? ui.characterConfig.officeRoster : ['opus', 'gemini', 'deepseek'];
  return ids.slice(0, 3).map(id => getCharacter(id));
}

function stage() {
  return ui.surface;
}

function activeProfile() {
  return ui.providers.profiles.find(p => p.provider === ui.providers.activeProvider) || {
    provider: 'demo', modelId: 'local-demo-v1', hasApiKey: true, defaultEngine: 'builtin-demo',
  };
}

const engineLabel = engine => engineLabels[engine] || engine;
/** Engine new sessions will use: the active service's own engine, else the global default. */
function effectiveEngine() {
  return ui.providers.activeEngine || ui.providers.defaultEngine;
}
const engineKind = value => String(value || '').replace(/^builtin-/, '');
const FALLBACK_ENGINE_PROFILES = {
  pi: { id: 'pi', label: 'Pi Agent', description: '内置完整 Agent 内核 · 原生工具、自动上下文压缩、检查点回滚与团队派遣', isExternalCli: false, supportedProviders: ['openai', 'anthropic'], supportsLocalLogin: false, supportsDispatch: true, supportsCompaction: true, readonly: false },
  vercel: { id: 'vercel', label: '内置引擎', description: '内置兼容引擎 · 适合轻量问答、工具调用与自定义兼容网关', isExternalCli: false, supportedProviders: ['openai', 'anthropic'], supportsLocalLogin: false, supportsDispatch: true, supportsCompaction: false, readonly: false },
  'acp:claude': { id: 'acp:claude', label: 'Claude Code', description: '外部 CLI（ACP）· 支持本机 Claude 登录或 Anthropic 兼容网关', isExternalCli: true, supportedProviders: ['anthropic'], supportsLocalLogin: true, supportsDispatch: false, supportsCompaction: false, readonly: false },
  'acp:codex': { id: 'acp:codex', label: 'Codex CLI', description: '外部 CLI · 原生 OpenAI Codex 执行内核', isExternalCli: true, supportedProviders: ['openai'], supportsLocalLogin: true, supportsDispatch: false, supportsCompaction: false, readonly: false },
  'acp:gemini': { id: 'acp:gemini', label: 'Antigravity / Gemini CLI', description: '外部 CLI（ACP）· 支持本机登录或兼容接口', isExternalCli: true, supportedProviders: ['openai', 'anthropic'], supportsLocalLogin: true, supportsDispatch: false, supportsCompaction: false, readonly: false },
  'acp:opencode': { id: 'acp:opencode', label: 'OpenCode', description: '外部 CLI（ACP）· 支持多模型兼容接口与本机配置', isExternalCli: true, supportedProviders: ['openai', 'anthropic'], supportsLocalLogin: true, supportsDispatch: false, supportsCompaction: false, readonly: false },
  'acp:custom': { id: 'acp:custom', label: '自定义 ACP CLI', description: '外部 CLI（ACP）· 接入任意兼容 Agent Client Protocol 的本地执行器', isExternalCli: true, supportedProviders: ['openai', 'anthropic'], supportsLocalLogin: true, supportsDispatch: false, supportsCompaction: false, readonly: false },
  readonly: { id: 'readonly', label: '只读引擎', description: '安全审阅内核 · 仅允许探索工作区与生成 Diff 提案，硬拦截命令与直接写入', isExternalCli: false, supportedProviders: ['openai', 'anthropic'], supportsLocalLogin: false, supportsDispatch: false, supportsCompaction: false, readonly: true },
};
function engineProfileFor(engine) {
  const k = engineKind(engine);
  return ui.providers?.engineProfiles?.[k] || FALLBACK_ENGINE_PROFILES[k] || null;
}
const engineGroup = engine => ['pi','vercel'].includes(engineKind(engine)) ? 'builtin' : engineKind(engine);
const modeName = engine => ({pi:'标准', vercel:'轻量'})[engineKind(engine)] || '';
const routeLabel = engine => modeName(engine) ? '内置引擎 · ' + modeName(engine) : engineLabel(engine);

function availableEnginePages() {
  const available = (ui.providers.availableEngines || []).map(engineKind);
  const ordered = ['pi', 'vercel', 'acp:claude', 'acp:codex', 'acp:gemini', 'acp:opencode', 'acp:custom', 'readonly'];
  const seen = new Set();
  const ids = [...ordered.filter(id => available.includes(id)), ...available.filter(id => !ordered.includes(id) && id !== 'demo')];
  return ids.filter(id => { if (seen.has(id)) return false; seen.add(id); return Boolean(engineProfileFor(id)); })
    .map(id => engineProfileFor(id));
}
function enginePages() {
  const pages = availableEnginePages();
  const modes = pages.filter(p => engineGroup(p.id) === 'builtin');
  if (!modes.length) return pages;
  return [{ ...modes[0], id:'builtin', label:engineLabel('builtin'), supportsCompaction:false,
    description:'连接本地网关、OpenAI 或 Anthropic。可在服务商的高级设置中选择执行模式。',
    modes:modes.map(p => p.id) }, ...pages.filter(p => engineGroup(p.id) !== 'builtin')];
}
function draftProfile() {
  const selected = ui.draftExecution;
  return selected ? { ...selected, hasApiKey: true } : activeProfile();
}

// The model picker belongs to this draft. A manual portrait stays in effect until the next pick.
function draftLeadChar() {
  const draft = ui.draftExecution;
  if (!draft || draft === ui.manualLeadDraft || !ui.appPrefs.autoMatchCharacter) return ui.leadCharId;
  return cardFamily(draft.modelId) || ui.leadCharId;
}

function chooseDraftModel(execution) {
  ui.draftExecution = execution;
  ui.modelFanOpen = false;
  if (ui.view === 'desk') ui.desk = cardFamily(execution.modelId) || ui.desk;
}

function contextLimitFor(modelId, serviceId = ui.providers.activeService) {
  const service = ui.providers.services?.[serviceId];
  const saved = service?.models?.[modelId]?.contextWindow;
  if (saved > 0) return saved;
  if (/claude/i.test(modelId)) return 200_000;
  if (/gpt-4\.1|gemini/i.test(modelId)) return 1_000_000;
  return 128_000;
}

function formatNum(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function computeRoleState(charId) {
  const cid = normalizeCharId(charId);
  const assignments = (ui.assignments || []).filter(item => normalizeCharId(item.roleId) === cid);
  const assignedSessions = new Set(assignments.map(item => item.sessionId));
  const activeSessions = new Set(assignments.filter(item => item.status === 'running').map(item => item.sessionId));
  const roleSessions = ui.sessions.filter(t => normalizeCharId(t.displayRoleId||t.leadRoleId) === cid || assignedSessions.has(t.id));
  const running = roleSessions.find(t => t.status === 'running' && (t.mode === 'solo' || activeSessions.has(t.id)));
  const roomActive = (ui.roomActiveRoles || []).find(r => normalizeCharId(r.roleId) === cid);
  const pendingChg = ui.allChangesets.filter(c => normalizeCharId(c.roleId) === cid && (c.status === 'pending' || c.status === 'conflict'));
  const waiting = roleSessions.find(t => t.status === 'waiting' || t.status === 'planned');
  if (running) return { state: 'running', mood: 'thinking', text: `正在处理：${running.title}`, short: '思考中', sessions: roleSessions };
  if (roomActive) {
    const roomVerb = roomActive.room === 'meeting' ? '会议发言中' : roomActive.room === 'roundtable' ? '圆桌作答中' : '闲聊回复中';
    return { state: 'running', mood: 'thinking', text: `${roomVerb}：${roomActive.title}`, short: roomVerb, sessions: roleSessions };
  }
  if (pendingChg.length) return { state: 'pending', mood: 'proud', text: `${pendingChg.length} 份文件提案待审批`, short: `待审 ${pendingChg.length}`, sessions: roleSessions };
  if (waiting) return { state: 'pending', mood: 'thinking', text: `等待确认/交接：${waiting.title}`, short: '待确认', sessions: roleSessions };
  const completed = roleSessions.find(t => t.mode === 'solo' ? t.status === 'done' : assignments.some(a => a.sessionId === t.id && a.status === 'done'));
  if (completed) return { state: 'done', mood: 'happy', text: `最近完成：${completed.title}`, short: '就绪', sessions: roleSessions };
  return { state: 'idle', mood: 'avatar', text: '空闲待命，随时可派发', short: '空闲', sessions: roleSessions };
}

function computeContextStats(detail) {
  const prof = detail?.session || draftProfile();
  const live = detail?.session.status==='running' && ui.liveUsage?.sessionId === detail.session.id ? ui.liveUsage : null;
  const limit = live?.contextMax || detail?.session.contextMaxTokens || contextLimitFor(prof.modelId, prof.serviceId);
  const runs = detail?.runs || [];
  const totalIn = runs.reduce((s, r) => s + (r.inputTokens || 0), 0);
  const totalOut = runs.reduce((s, r) => s + (r.outputTokens || 0), 0);
  const totalCache = runs.reduce((s, r) => s + (r.cacheReadTokens || 0), 0);
  const cumulativeTokens = totalIn + totalOut;
  const msgChars = (detail?.messages || []).reduce((s, m) => s + (m.content?.length || 0), 0);
  const isRunning = detail?.session.status === 'running';
  const liveCtx = typeof live?.contextUsed === 'number' && live.contextUsed > 0
    ? live.contextUsed
    : 0;
  const persistedCtx = typeof detail?.session.contextUsedTokens === 'number' && detail.session.contextUsedTokens > 0
    ? detail.session.contextUsedTokens
    : 0;
  // P0-2: Active context occupancy is distinct from cumulative session spend!
  // Prefer live/persisted true context occupancy; only fall back to message text estimate if never reported.
  const contextPending = Boolean(detail?.session.lastCompaction && !liveCtx && !persistedCtx);
  const contextTokens = contextPending ? 0 : liveCtx || persistedCtx || (detail ? Math.round(msgChars * 0.75) + 420 : 0);
  const estTokens = contextTokens;
  const contextReported = Boolean(liveCtx || persistedCtx);
  const pct = contextPending ? 0 : Math.min(100, Math.max(0, Math.round((contextTokens / Math.max(1, limit)) * 1000) / 10));
  const budget = detail ? (detail.session.budgetCalls || ui.harnessSettings.defaultSoloBudget || 12) : (ui.harnessSettings.defaultSoloBudget || 12);
  const spent = detail
    ? (detail.session.mode === 'auto' ? detail.session.spentCalls : runs.length)
    : 0;
  const remainingCalls = Math.max(0, budget - spent);
  const quotaPct = Math.max(0, Math.min(100, Math.round((remainingCalls / Math.max(1, budget)) * 100)));
  const cachePct = totalIn > 0 && totalCache > 0 ? Math.min(100, Math.round((totalCache / totalIn) * 100)) : null;
  const latestRun = runs[0];
  const tps = isRunning
    ? (ui.streamSession === detail?.session.id ? ui.liveTps || 0 : 0)
    : (latestRun?.tokensPerSec ? Math.round(latestRun.tokensPerSec) : 0);
  // Budget (token/time/steps). Token budget is enforced per-run; show per-run projected usage.
  const hs2 = ui.harnessSettings || {};
  const tokenBudget = Number(hs2.maxTokensPerRun) || 0;
  const maxSteps = Number(hs2.maxStepsPerRun) || 12;
  const maxMinutes = Number(hs2.maxMinutesPerRun) || 5;
  const liveIn = live?.inputTokens || 0;
  const liveOut = live?.outputTokens || 0;
  const runTokens = isRunning
    ? (live ? liveIn + liveOut : 0)
    : ((latestRun?.inputTokens || 0) + (latestRun?.outputTokens || 0));
  const tokenPct = tokenBudget > 0 ? Math.round(runTokens / tokenBudget * 1000)/10 : null;
  return { limit, estTokens, contextTokens, contextReported, contextPending, cumulativeTokens, pct, totalIn, totalOut, totalCache, cachePct, budget, spent, remainingCalls, quotaPct, tps,
    tokenBudget, maxSteps, maxMinutes, runTokens, tokenPct };
}

function scrollChatToBottom() {
  const stream = document.getElementById('chat-stream');
  if (stream) stream.scrollTop = stream.scrollHeight;
}

let sessionToolRead = 0;
async function refreshSessionTools(sessionId = ui.activeSessionId) {
  if (!sessionId) return;
  const read = ++sessionToolRead;
  const load = method => rpc(method, { sessionId }).then(rows => Array.isArray(rows) ? { rows } : { error: true }, () => ({ error: true }));
  const [checkpoints, dispatches] = await Promise.all([load('checkpoint.list'), load('dispatch.list')]);
  const owner = ui.activeDetail?.session?.id === sessionId && ui.activeDetail.session.parentSessionId;
  const family = owner ? await rpc('dispatch.list', {sessionId:owner}).catch(() => []) : [];
  if (read === sessionToolRead && ui.activeSessionId === sessionId) ui.sessionTools = { sessionId, checkpoints, dispatches,
    ownTask:family.find(t => t.taskId === sessionId) };
}

function sessionToolsFor(session) {
  return session && ui.activeSessionId === session.id && ui.sessionTools?.sessionId === session.id ? ui.sessionTools : null;
}

// ---- Persisted UI choices (appPreferences): lead character and default workspace ----
const prefWriteToken = { leadCharId: 0, selectedWorkspaceId: 0 };
function rememberAppPref(key, value) {
  const token = ++prefWriteToken[key];
  ui.appPrefs = { ...ui.appPrefs, [key]: value };
  return rpc('settings.updateApp', { [key]: value })
    .then(prefs => { if (prefWriteToken[key] === token) ui.appPrefs = { ...ui.appPrefs, ...prefs }; })
    .catch(() => {}); // the choice still applies to this window; a failed write must not block the user
}
function rememberLeadChar(id, manual = false) {
  if (manual) ui.manualLeadDraft = ui.draftExecution;
  ui.leadCharId = id;
  return rememberAppPref('leadCharId', id);
}
function rememberSelectedWorkspace(id) {
  ui.selectedWorkspaceId = id || null;
  return rememberAppPref('selectedWorkspaceId', ui.selectedWorkspaceId);
}

let refreshVersion = 0;
async function ensureCliStatus(force = false) {
  if (!force && Array.isArray(ui.cliStatus)) return ui.cliStatus;
  try {
    const [list, customAcp] = await Promise.all([
      rpc('environment.cliStatus'),
      rpc('settings.getCustomAcp').catch(() => ui.customAcp),
    ]);
    ui.cliStatus = Array.isArray(list) ? list : [];
    if (customAcp && typeof customAcp === 'object') ui.customAcp = customAcp;
  } catch {
    if (!Array.isArray(ui.cliStatus)) ui.cliStatus = [];
  }
  return ui.cliStatus;
}

async function refreshAll(keepDetail = true) {
  const version = ++refreshVersion;
  const target = ui.activeSessionId;
  const stale = () => version !== refreshVersion || target !== ui.activeSessionId;
  const [daemon, providers, characterConfig, workspaces, board, allChangesets, harnessSettings, allCommandApprovals, trashState, appPrefs, roles, networkSettings, mcpServers, skillsState, personalMemory] = await Promise.all([
    rpc('daemon.status'),
    rpc('provider.list'),
    rpc('character.config'),
    rpc('workspace.list'),
    rpc('session.projectBoard'),
    rpc('changeset.list'),
    rpc('settings.getHarness').catch(() => ui.harnessSettings),
    rpc('command.list').catch(() => []),
    rpc('trash.list').catch(() => ui.trashState),
    rpc('settings.getApp').catch(() => ui.appPrefs),
    rpc('role.list').catch(() => ui.roles || []),
    rpc('settings.getNetwork').catch(() => ui.networkSettings),
    rpc('mcp.list').catch(() => ui.mcpServers || []),
    rpc('skills.list', { workspaceId: ui.selectedWorkspaceId }).catch(() => ui.skillsState),
    rpc('memory.get').catch(() => ui.personalMemory),
  ]);
  if (stale()) return;
  const prevStatuses = ui.lastSessionStatuses;
  ui.daemon = daemon;
  ui.providers = providers;
  ui.characterConfig = characterConfig;
  ui.workspaces = workspaces;
  ui.sessions = board.sessions;
  ui.assignments = board.assignments;
  ui.officeTools = board.officeTools || {};
  ui.roomActiveRoles = Array.isArray(board.roomActiveRoles) ? board.roomActiveRoles : [];
  ui.allChangesets = allChangesets;
  ui.harnessSettings = harnessSettings || ui.harnessSettings;
  ui.allCommandApprovals = Array.isArray(allCommandApprovals) ? allCommandApprovals : [];
  ui.trashState = trashState || ui.trashState;
  ui.roles = Array.isArray(roles) ? roles : [];
  if (networkSettings) ui.networkSettings = networkSettings;
  if (Array.isArray(mcpServers)) ui.mcpServers = mcpServers;
  if (skillsState) ui.skillsState = skillsState;
  if (personalMemory) ui.personalMemory = personalMemory;
  if (appPrefs) {
    ui.appPrefs = { ...ui.appPrefs, ...appPrefs };
    ui.cardMode = ui.appPrefs.cardMode;
    ui.officeLayout = ui.appPrefs.officeLayout;
    const savedLead = ui.appPrefs.leadCharId;
    if (savedLead && allCharacters().some(ch => ch.id === savedLead)) ui.leadCharId = savedLead;
    const savedWorkspace = ui.appPrefs.selectedWorkspaceId;
    ui.selectedWorkspaceId = savedWorkspace && workspaces.some(item => item.id === savedWorkspace) ? savedWorkspace : null;
  }

  // Trigger optional desktop notification / sound when a running session finishes or requests approval
  for (const t of ui.sessions) {
    const prev = prevStatuses.get(t.id);
    if (prev === 'running' && (t.status === 'done' || t.status === 'failed')) {
      if (ui.appPrefs.notifyOnComplete) notifyDesktop('AI ROOM', `会话「${t.title}」${t.status === 'done' ? '已完成' : '运行失败'}`);
    } else if (prev === 'running' && t.status === 'pending_approval') {
      if (ui.appPrefs.notifyOnApproval) notifyDesktop('AI ROOM · 待审批', `会话「${t.title}」有变更等待你的批准`);
    }
    prevStatuses.set(t.id, t.status);
  }

  // Auto-match Personal Agent character ONLY when enabled and active model explicitly maps to a character.
  // A choice made in 外观与角色 is kept until the model changes; with nothing saved, auto-match fills the gap.
  const prof = activeProfile();
  const modelKey = `${prof.provider}:${prof.modelId}`;
  const modelChanged = ui.lastAutoMatchModel !== undefined && ui.lastAutoMatchModel !== modelKey;
  ui.lastAutoMatchModel = modelKey;
  if (prof.provider !== 'demo' && ui.appPrefs.autoMatchCharacter) {
    const strictChar = strictMatchCharacterForModel(prof.modelId);
    if (strictChar && (modelChanged || !ui.appPrefs.leadCharId)) void rememberLeadChar(strictChar);
  }

  if (ui.selectedWorkspaceId && !workspaces.some(item => item.id === ui.selectedWorkspaceId)) ui.selectedWorkspaceId = null;
  if (keepDetail && ui.activeSessionId) {
    const previous=ui.activeDetail?.session.id===target ? ui.activeDetail : null;
    const [detail, permission] = await Promise.all([rpc('session.sync', { sessionId:target, cursor:previous?.cursor || 0 }),
      rpc('session.permissionInfo', { sessionId:target }).catch(() => null)]);
    if (stale()) return;
    if(detail?.delta && previous) {
      detail.messages=previous.messages.concat(detail.messages);
      detail.events=detail.events.concat(previous.events).slice(0,200);
    }
    ui.activeDetail = detail;
    ui.permissionInfo = permission;
    if (!detail && ui.view === 'session') {
      ui.activeSessionId = null;
      ui.view = stage() === 'office' ? 'office' : 'home';
      ui.inspectorOpen = false;
      render();
      return;
    }
  } else if (!ui.activeSessionId) {
    ui.permissionInfo = null;
  }
  if (keepDetail && ui.activeSessionId) await refreshSessionTools();
  if (stale()) return;
  const activeWsId = displayedWorkspaceId();
  if (activeWsId !== ui.lastFilesWorkspace) ui.gitOutput = '';
  ui.lastFilesWorkspace = activeWsId;
  if (activeWsId) {
    const files = await rpc('workspace.files', {workspaceId:activeWsId}).catch(() => []);
    if (stale() || displayedWorkspaceId() !== activeWsId) return;
    ui.workspaceFiles = files;
  } else {
    ui.workspaceFiles = [];
  }
  const room = ui.view;
  if (Object.hasOwn(rooms, room)) {
    const state = await rpc('room.state', { room });
    if (stale() || ui.view !== room) return;
    ui.roomStates[room] = state;
  }
  const editing = document.activeElement?.id === 'room-input' ? document.activeElement : null;
  render();
  if (editing && $('#room-input')) { $('#room-input').focus(); $('#room-input').setSelectionRange(editing.selectionStart, editing.selectionEnd); }
  if (ui.view === 'session'&&!$('#chat-stream')?.dataset.preserve) scrollChatToBottom();
}

function connectEvents() {
  let refreshTimer;
  let pollingTimer;
  const refresh = () => (ui.view === 'roles' || ui.view === 'settings') ? Promise.resolve() : refreshAll(true).catch(() => {});
  const onMessage = msg => {
    if (msg.kind === 'event_appended' && msg.event?.eventType === 'task_dispatched' && !msg.event.payload?.orchestrated && !ui.activeDetail?.team
        && stage() === 'personal' && ui.view === 'session' && msg.sessionId === ui.activeSessionId && !dialog.open) {
      const child = msg.event.payload?.taskId;
      if (child) {
        switchSurface('office');
        Object.assign(ui, { view:'session', activeSessionId:child, activeDetail:null, draft:'', draftAttachments:[],
          draftSource:null, draftExecution:null, benchStep:null, benchTab:'result', inspectorTab:'team',
          inspectorOpen:window.innerWidth >= 1060 });
        void refresh();
        return;
      }
    }
    if (msg.kind === 'text_delta' && msg.sessionId === ui.activeSessionId) {
      const chunk = msg.delta || '';
      if (!ui.streamStartAt || ui.streamSession!==msg.sessionId) { ui.streamSession=msg.sessionId; ui.streamStartAt = Date.now(); ui.streamChars = 0; ui.liveTps=0; }
      ui.streamChars += chunk.length;
      const sec = (Date.now() - ui.streamStartAt) / 1000;
      if (sec > 0.15) ui.liveTps = Math.max(1, Math.round((ui.streamChars * 0.55) / sec));
      ui.streamingText += chunk;
      const box = document.getElementById('live-stream-text');
      if (box) {
        const record = box.closest('.wb-scroll');
        const follow = record && record.scrollHeight - record.scrollTop - record.clientHeight < 44;
        if(box.closest('[data-conversation]'))RoomWorkbench.streamText(visibleStream(ui.streamingText));
        else box.textContent = visibleStream(ui.streamingText);
        if (follow) record.scrollTop = record.scrollHeight;
        else if(!$('#chat-stream')?.dataset.preserve)scrollChatToBottom();
      }
      const tpsEl = document.getElementById('live-tps-value');
      if (tpsEl && ui.liveTps > 0) tpsEl.textContent = `≈${ui.liveTps} tok/s`;
      return;
    }
    if (msg.kind === 'usage_delta' && msg.sessionId === ui.activeSessionId) {
      ui.liveUsage = { sessionId: msg.sessionId, inputTokens: msg.inputTokens || 0, outputTokens: msg.outputTokens || 0,
        cacheReadTokens: msg.cacheReadTokens || 0, contextUsed: msg.contextUsed, contextMax: msg.contextMax };
      if(ui.activeDetail?.session.id===msg.sessionId){
        const stats=computeContextStats(ui.activeDetail);
        for(const el of document.querySelectorAll('[data-gauge]')){
          const key=el.dataset.gauge;
          const reading=gaugeReading(stats,key);
          el.title=reading.tip;
          el.classList.toggle('warn',reading.value>=80);
          el.classList.toggle('empty',reading.value===0);
          el.querySelector('strong').textContent=reading.text;
          el.querySelector('.orbit-fill').style.strokeDashoffset=String(100-reading.value);
        }
        const used=$('#live-run-used');
        if(used)used.textContent=gaugeReading(stats,'budget').tip;
        const ctx=$('#live-ctx-used');
        if(ctx)ctx.textContent=gaugeReading(stats,'ctx').tip;
      }
      return;
    }
    if (msg.kind === 'session_updated' || msg.kind === 'changeset_updated' || msg.kind === 'event_appended' || msg.kind === 'command_approval_updated') {
      if ((msg.kind === 'session_updated' || msg.kind === 'event_appended') && msg.sessionId === ui.activeSessionId) {
        // tool.output / tool.start rows stream live: refresh the activity panel without clearing text.
        if (msg.kind === 'event_appended' && msg.event && (msg.event.eventType === 'tool_output' || msg.event.eventType === 'tool_call_start')) {
          if (refreshTimer) return;
          refreshTimer = setTimeout(() => { refreshTimer = undefined; void refresh(); }, 60);
          scrollChatToBottom();
          return;
        }
      }
      if (msg.kind === 'session_updated' && msg.sessionId === ui.activeSessionId) {
        ui.streamingText = '';
        ui.streamSession=null; ui.liveTps=0;
        ui.streamStartAt = 0;
        ui.streamChars = 0;
        ui.liveUsage = null;
      }
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => { refreshTimer = undefined; void refresh(); }, 75);
    }
  };

  if (desktopBridge) {
    const setPolling = connected => {
      clearInterval(pollingTimer);
      if (!connected) pollingTimer = setInterval(refresh, 1_250);
      void refresh();
    };
    desktopBridge.onRuntimeEvent(onMessage);
    desktopBridge.onRuntimeStatus(setPolling);
    // Also permits a new renderer to attach to an older already-running Runtime.
    pollingTimer = setInterval(refresh, 1_250);
    return;
  }
  const es = new EventSource(`/api/events?token=${encodeURIComponent(csrfToken)}`);
  es.onmessage = evt => {
    try { onMessage(JSON.parse(evt.data)); } catch {}
  };
}

function renderDiff(unifiedDiff) {
  return unifiedDiff.split('\n').map(line => {
    if (line.startsWith('---') || line.startsWith('+++') || line.startsWith('@@')) {
      return `<span class="diff-line-hdr">${esc(line)}</span>`;
    }
    if (line.startsWith('+')) return `<span class="diff-line-add">${esc(line)}</span>`;
    if (line.startsWith('-')) return `<span class="diff-line-del">${esc(line)}</span>`;
    return esc(line);
  }).join('\n');
}

const NEEDS_YOU_STATUSES = new Set(['planned', 'waiting', 'pending_approval', 'needs_check', 'review', 'paused', 'failed']);
const WORKING_STATUSES = new Set(['running', 'cancelling']);

function relTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const dayMs = 86_400_000;
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (date.getTime() >= startOfToday) return date.toTimeString().slice(0, 5);
  if (date.getTime() >= startOfToday - dayMs) return '昨天';
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

function pendingChangesFor(sessionId) {
  return ui.allChangesets.filter(c => c.sessionId === sessionId && (c.status === 'pending' || c.status === 'conflict'));
}

function pendingCommandsFor(sessionId) {
  return (ui.allCommandApprovals || []).filter(c => c.sessionId === sessionId && c.status === 'pending');
}

function sessionBucket(session) {
  if (pendingCommandsFor(session.id).length) return 'needs';
  if(pendingChangesFor(session.id).length||session.teamBlocked||['review','outdated'].includes(session.teamDelivery))return 'needs';
  if(session.status==='waiting'&&(session.teamPhase==='executing'||session.parentSessionId&&session.dispatchDependsOn))return 'working';
  if (WORKING_STATUSES.has(session.status)) return 'working';
  if (NEEDS_YOU_STATUSES.has(session.status)) return 'needs';
  return 'settled';
}

function workspaceName(id) {
  return ui.workspaces.find(w => w.id === id)?.displayName || '未选目录';
}

function findSessionById(sessionId) {
  return ui.sessions.find(t => t.id === sessionId)
    || (ui.trashState?.archived || []).find(t => t.id === sessionId)
    || (ui.trashState?.deleted || []).find(t => t.id === sessionId)
    || (ui.activeDetail?.session.id === sessionId ? ui.activeDetail.session : null);
}

function renderSessionRow(session, bucket, listKind = 'active') {
  const active = ui.view === 'session' && ui.activeSessionId === session.id;
  const menuOpen = ui.sessionMenu?.sessionId === session.id;
  const pending = listKind === 'active' ? pendingChangesFor(session.id).length : 0;
  const pendingCmds = listKind === 'active' ? pendingCommandsFor(session.id).length : 0;
  let meta = `<span class="session-time">${esc(relTime(session.updatedAt))}</span>`;
  if (listKind === 'active' && bucket === 'working') meta = '<span class="spinner" aria-label="运行中"></span>';
  if (listKind === 'active' && bucket === 'needs') {
    const label = pendingCmds ? `待批命令` : pending ? `待审 ${pending}` : session.teamPhase ? workStatus(session,session) : (statusLabels[session.status] || [session.status])[0];
    meta = `<span class="session-flag"><i></i>${esc(label)}</span>`;
  }
  const actionsHtml = listKind === 'archived'
    ? `<button type="button" class="row-mini-btn" data-action="task-unarchive" data-id="${esc(session.id)}" title="取消归档">${icon('restore')}</button>
       <button type="button" class="row-mini-btn danger" data-action="task-delete" data-id="${esc(session.id)}" title="移入回收站">${icon('trash')}</button>`
    : listKind === 'deleted'
      ? `<button type="button" class="row-mini-btn" data-action="task-restore" data-id="${esc(session.id)}" title="恢复会话">${icon('restore')}</button>
         <button type="button" class="row-mini-btn danger" data-action="task-purge" data-id="${esc(session.id)}" title="永久删除">${icon('trash')}</button>`
      : `<button type="button" class="row-mini-btn" data-action="task-archive" data-id="${esc(session.id)}" title="归档">${icon('archive')}</button>
         <button type="button" class="row-mini-btn" data-action="open-session-menu" data-id="${esc(session.id)}" title="更多操作（置顶/重命名/移动/删除）">${icon('more')}</button>`;
  return `<div class="session-row-wrap ${menuOpen ? 'menu-open' : ''}" data-session-ctx="${esc(session.id)}">
    <button class="session-row ${active ? 'active' : ''} ${bucket}" data-action="open-task" data-id="${esc(session.id)}" title="${esc(session.title)}">
      <img class="session-glyph" src="${esc(avatarUrlFor(session.displayRoleId||session.leadRoleId,'avatar',session.modelId))}" alt="">
      ${session.pinned && listKind === 'active' ? `<span class="session-pin-mark" title="已置顶">${icon('pin')}</span>` : ''}
      <span class="session-title">${esc(session.title)}</span>
      ${session.provider === 'demo' ? '<span class="session-tag">演示</span>' : (session.source === 'cli' ? '<span class="session-tag">CLI</span>' : '')}
      ${meta}
    </button>
    <div class="session-row-actions">${actionsHtml}</div>
  </div>`;
}

function renderPersonalSessions() {
  const personal = ui.sessions.filter(s => !isTeamSession(s) && s.origin !== 'room');
  const counts = ui.trashState?.counts || { archived: 0, deleted: 0 };
  const tabsHtml = `<div class="session-tabs" role="tablist" aria-label="会话分类">
    <button type="button" class="session-tab ${ui.sessionTab === 'active' ? 'active' : ''}" data-action="session-tab" data-id="active">活跃<em>${personal.length}</em></button>
    <button type="button" class="session-tab ${ui.sessionTab === 'archived' ? 'active' : ''}" data-action="session-tab" data-id="archived">归档${counts.archived ? `<em>${counts.archived}</em>` : ''}</button>
    <button type="button" class="session-tab ${ui.sessionTab === 'deleted' ? 'active' : ''}" data-action="session-tab" data-id="deleted">回收站${counts.deleted ? `<em>${counts.deleted}</em>` : ''}</button>
  </div>`;

  const query = ui.sessionQuery.trim().toLowerCase();
  if (ui.sessionTab === 'archived') {
    const list = (ui.trashState?.archived || []).filter(t =>
      !query || t.title.toLowerCase().includes(query) || t.prompt.toLowerCase().includes(query));
    return tabsHtml + (list.length
      ? `<section class="session-group"><div class="side-label">已归档 · 只读</div>${list.map(t => renderSessionRow(t, 'settled', 'archived')).join('')}</section>`
      : `<p class="side-empty">没有已归档的会话</p>`);
  }
  if (ui.sessionTab === 'deleted') {
    const list = (ui.trashState?.deleted || []).filter(t =>
      !query || t.title.toLowerCase().includes(query) || t.prompt.toLowerCase().includes(query));
    const bar = list.length
      ? `<div class="trash-bar"><span>共 ${list.length} 条可恢复</span><button type="button" class="trash-clear-btn" data-action="trash-clear">清空回收站</button></div>`
      : '';
    return tabsHtml + bar + (list.length
      ? `<section class="session-group">${list.map(t => renderSessionRow(t, 'settled', 'deleted')).join('')}</section>`
      : `<p class="side-empty">回收站为空</p>`);
  }

  const visible = personal.filter(t =>
    (ui.sessionWs === 'all' || t.workspaceId === ui.sessionWs) &&
    (!query || t.title.toLowerCase().includes(query) || t.prompt.toLowerCase().includes(query)));
  const usedWs = ui.workspaces.filter(w => personal.some(t => t.workspaceId === w.id)).slice(0, 4);
  const chips = usedWs.length
    ? `<div class="side-label">工作区</div><div class="ws-chips">
        <button class="ws-chip ${ui.sessionWs === 'all' ? 'active' : ''}" data-action="session-ws" data-id="all">全部</button>
        ${usedWs.map((w, idx) => `<button class="ws-chip ${ui.sessionWs === w.id ? 'active' : ''}" data-action="session-ws" data-id="${esc(w.id)}" title="${esc(w.realPath)}"><i class="ws-dot c${idx % 4}"></i>${esc(w.displayName)}</button>`).join('')}
      </div>`
    : '';
  const demoCount = ui.sessions.filter(t => t.provider === 'demo').length;
  const demoBanner = demoCount > 0
    ? `<div class="trash-bar"><span>含 ${demoCount} 条历史演示对话</span><button type="button" class="trash-clear-btn" data-action="clean-demo-tasks">移入回收站</button></div>`
    : '';
  if (!visible.length) {
    return tabsHtml + chips + `<p class="side-empty">${query ? '没有匹配的会话' : '发起对话后会自动保存在这里'}</p>`;
  }
  const pinned = visible.filter(t => t.pinned);
  const rest = visible.filter(t => !t.pinned);
  const needs = rest.filter(t => sessionBucket(t) === 'needs');
  const working = rest.filter(t => sessionBucket(t) === 'working');
  const settled = rest.filter(t => sessionBucket(t) === 'settled').slice(0, 30);
  const group = (title, list, bucket) => list.length
    ? `<section class="session-group"><div class="side-label">${title}</div>${list.map(t => renderSessionRow(t, bucket)).join('')}</section>`
    : '';
  const settledByWs = new Map();
  for (const session of settled) {
    const key = session.workspaceId || '';
    if (!settledByWs.has(key)) settledByWs.set(key, []);
    settledByWs.get(key).push(session);
  }
  const settledHtml = settled.length
    ? `<section class="session-group"><div class="side-label">已完成</div>${[...settledByWs].map(([wsId, list]) =>
        `${settledByWs.size > 1 ? `<div class="side-sublabel">${esc(wsId ? workspaceName(wsId) : '无目录对话')}</div>` : ''}${list.map(t => renderSessionRow(t, 'settled')).join('')}`
      ).join('')}</section>`
    : '';
  return tabsHtml + chips + demoBanner + group('已置顶', pinned, 'settled') + group('需要你', needs, 'needs') + group('进行中', working, 'working') + settledHtml;
}

// Two surfaces share a Runtime ledger, but never a draft, attachment or selected inspector.
const surfaces = new Map();
const savedDrafts = new Map();
function saveSessionDraft() {
  if (!ui.activeSessionId || ui.view !== 'session') return;
  const key = stage() + '/' + ui.activeSessionId;
  if (ui.draft || ui.draftAttachments.length) savedDrafts.set(key, { draft:ui.draft, draftAttachments:ui.draftAttachments });
  else savedDrafts.delete(key);
}
function restoredDraft(id) {
  return savedDrafts.get(stage() + '/' + id) || {draft:'', draftAttachments:[]};
}
const surfaceKeys = ['view', 'activeSessionId', 'draft', 'draftAttachments', 'draftSource', 'draftExecution', 'composeMode', 'leadPins','leadReview','leadForSession',
  'inspectorOpen', 'inspectorTab', 'selectedDiffId', 'desk', 'sessionQuery', 'searchOpen', 'lastSentMessage', 'sidebarCollapsed'];
function switchSurface(next) {
  if (next === stage()) return;
  saveSessionDraft();
  surfaces.set(stage(), Object.fromEntries(surfaceKeys.map(k => [k, ui[k]])));
  ui.surface = next;
  ++refreshVersion;
  Object.assign(ui, surfaces.get(next) || {
    view: next === 'office' ? 'office' : 'home', activeSessionId: null, draft: '', draftAttachments: [], draftSource: null,
    draftExecution: null, composeMode: 'solo',leadPins:[],leadReview:true,leadForSession:null, inspectorOpen: false, inspectorTab: 'harness', selectedDiffId: null,
    sessionQuery: '', searchOpen: false, lastSentMessage: '', sidebarCollapsed: false,
  });
  Object.assign(ui, { activeDetail: null, permissionInfo: null, streamingText: '', liveUsage: null, navOpen: false,
    modelFanOpen: false, completionMenu: null, sessionMenu: null, sessionTools: null });
}

function inWorkbench() {
  return stage() === 'office' && ['session', 'office', 'desk'].includes(ui.view);
}

function isTeamSession(s) {
  return s.mode !== 'solo' || s.origin === 'desk' || !!s.parentSessionId;
}

function assignedSteps(sessionId) {
  return ui.assignments.filter(s => s.sessionId === sessionId);
}

function benchConnector(item) {
  const engine = routeLabel(item.engine);
  const name = item.provider==='demo'?'演示':engineGroup(item.engine)==='builtin'?'内置引擎':engineLabel(item.engine);
  return { name, engine };
}

function displayedSteps(session) {
  return assignedSteps(session.id).map(step=>{
    if(session.status!=='planned')return step;
    const choice=ui.deskDrafts.get(step.id)||stationChoice(step.roleId,...deskRoute(step,session));
    return {...step,...choice,...ui.jobDrafts.get(step.id),engine:stationServices()[choice.serviceId]?.engine||step.engine};
  });
}

function workbenchGroups(search = ui.sessionQuery) {
  const projects = new Map();
  const parents = new Set(ui.sessions.map(s => s.parentSessionId).filter(Boolean));
  const query = search.toLowerCase().trim();
  for (const session of ui.sessions) {
    if (!isTeamSession(session) && !session.teamPhase && !parents.has(session.id)) continue;
    const ws = session.projectWorkspaceId ?? session.workspaceId ?? '';
    const name = ws ? workspaceName(ws) : '无目录对话';
    const steps = displayedSteps(session);
    for (const step of steps.length ? steps : [null]) {
      const route = step ? { ...session, ...step, serviceId: step.serviceId || session.serviceId } : session;
      const role = getCharacter(step?.roleId || session.displayRoleId || session.leadRoleId,route.modelId);
      const connector = benchConnector(route);
      const station = route.engine === 'acp:codex' ? 'Codex' : engineLabel(route.engine) || '未指定工位';
      const duty = step ? stepLabel(step, session) : session.parentSessionId ? (session.jobTitle||'派遣') : session.origin === 'desk' ? '直连' : '主控';
      if (query && ![name, session.title, ui.providers.services?.[route.serviceId]?.name, role.name, duty, step?.title, connector.name, connector.engine, route.modelId, route.serviceId]
        .join(' ').toLowerCase().includes(query)) continue;
      if (!projects.has(ws)) projects.set(ws, { ws, name, members: new Map(), sessions: new Map() });
      const project = projects.get(ws);
      project.sessions.set(session.id, session);
      const memberKey=role.name===getCharacter(role.id).name?role.id:role.id+'/'+role.name;
      if (!project.members.has(memberKey)) project.members.set(memberKey, { memberKey,role, tasks: [] });
      project.members.get(memberKey).tasks.push({ session, step, station, duty, connector, modelId: route.modelId });
    }
  }
  return [...projects.values()];
}

function focusStep(detail) {
  if (!detail?.subtasks.length) return null;
  const { subtasks, runs } = detail;
  return subtasks.find(s => s.id === ui.benchStep) || subtasks.find(s => s.status === 'running')
    || subtasks.find(s => s.id === runs.find(r=>r.subtaskId)?.subtaskId) || subtasks[0];
}

function stepLabel(step, session) {
  return step.jobTitle || (session.mode === 'auto' ? deskStage(step) : step.title);
}

// Team peers carry their own state even when another member is open.
function workState(item) {
  if(['review','outdated'].includes(item.teamDelivery)||item.teamBlocked&&item.status==='waiting')return 'needs_check';
  if(item.teamPhase==='executing'&&item.status==='waiting')return 'running';
  return item.status;
}
function workStatus(item, session) {
  if(item.teamDelivery)return ({submitted:'已交付',review:'待核对',outdated:'上游已更新',accepted:'已验收'})[item.teamDelivery];
  if(item.teamBlocked&&item.status==='waiting')return '待核对';
  const phase=({clarify:'讨论中',review:'等你确认',checking:'联系成员中',planning:'主控编排中',summarizing:'主控汇总中'})[item.teamPhase];
  if(phase)return phase;
  if(item.teamPhase==='executing'&&item.status==='waiting')return '团队执行中';
  if(item.parentSessionId&&item.status==='waiting'&&item.dispatchDependsOn)return '等待上游';
  if (session.status === 'planned') return '待派发';
  if (item.status === 'ready' && item.dependsOnSubtaskId) return '等待上游';
  if (item.status === 'paused' && session.status === 'needs_check') return '待核对';
  return ({ done: '已完成', running: '执行中', review: '待交接', pending_approval: '待审批' })[item.status]
    || statusLabels[item.status]?.[0] || item.status;
}

function benchPerson(role,modelId) {
  return { id: role.id, name: getCharacter(role.id,modelId).name, avatar: avatarUrlFor(role.id,'avatar',modelId) };
}

function sidebarData(groups) {
  const current = focusStep(ui.activeDetail);
  const searching = !!ui.sessionQuery.trim();
  const projects = groups.map(({ws, name, members}) => {
    const foldKey = JSON.stringify(['project', ws, searching]);
    const path = ui.workspaces.find(w => w.id === ws)?.realPath || name;
    return { ws, name, path, foldKey, expanded: !ui.folded.has(foldKey),
      members: [...members.values()].map(({memberKey,role, tasks}) => {
        const key = JSON.stringify([ws, memberKey]);
        return { key, person: benchPerson(role,(tasks.find(t=>t.session.id===ui.activeSessionId && (!t.step||t.step.id===current?.id)) || tasks[0])?.modelId), expanded: ui.expandedMembers.has(key),
          tasks: tasks.map(({session, step, station, duty, connector, modelId}) => {
            const state = step || session;
            const label = workStatus(state, session);
            const active = ui.view === 'session' && session.id === ui.activeSessionId && (!step || current?.id === step.id);
            const hint = [...new Set([session.title, step?.title, connector.engine || connector.name, modelId, label].filter(Boolean))].join(' · ');
            return { id: session.id, step: step?.id || '', title: session.title, hint, station, duty, active, status: workState(state), label };
          }) };
      }) };
  });
  return { projects, view: ui.view, searching,
    rooms: Object.entries(rooms).filter(([id]) => !isComingSoon(id)).map(([id,r]) => ({id, icon:r.icon, label:r.label})) };
}

function openBenchComposer(workspaceId) {
  if(!Object.keys(stationServices()).length){openProviderModal();return}
  const selected=workspaceId ?? (ui.sessions.find(s=>s.id===ui.activeSessionId)?.projectWorkspaceId||ui.activeDetail?.session.workspaceId||ui.selectedWorkspaceId);
  openModal('新建工位对话',`<form class="stack wb-new" data-form="bench-new">
    <label>项目<select name="workspace">${[['','不绑定目录'],...ui.workspaces.map(w=>[w.id,w.displayName])].map(([id,n])=>`<option value="${esc(id)}" ${id===selected?'selected':''}>${esc(n)}</option>`).join('')}</select></label>
    ${stationPicker(stationChoice(ui.desk))}
    <button class="btn primary" type="submit">打开工位</button></form>`);
}

function overviewData(groups) {
  return { roster: officeRosterCharacters().map(role=>benchPerson(role)),
    projects: groups.map(({ws, name, sessions}) => ({ ws, name,
      sessions: [...sessions.values()].filter(s=>!s.jobTitle||!sessions.has(s.parentSessionId)).sort((a,b)=>Number(['needs_check','pending_approval','review','paused','failed'].includes(b.status))-Number(['needs_check','pending_approval','review','paused','failed'].includes(a.status))).map(s => {
        const members=s.teamPhase?[...sessions.values()].filter(m=>m.parentSessionId===s.id&&m.jobTitle):[];
        const steps = displayedSteps(s);
        const actors=members.length?members:steps;
        const nodes=actors.map(a=>{
          const route={...s,...a,serviceId:a.serviceId||s.serviceId};
          const owner=members.length?a:s;
          const person=benchPerson(getCharacter(members.length?a.displayRoleId||a.leadRoleId:a.roleId),route.modelId);
          return {person,id:owner.id,step:members.length?'':a.id,label:workStatus(a,owner),
            status:s.status==='planned'?'planned':workState(a),job:members.length?a.jobTitle:stepLabel(a,s),
            station:benchConnector(route).name,model:route.modelId||'默认型号',
            complete:members.length?['submitted','accepted'].includes(a.teamDelivery):a.status==='done'};
        });
        const states=[s,...members].map(sessionBucket);
        const bucket=states.includes('needs')?'needs':states.includes('working')?'working':'settled';
        const done=nodes.filter(t=>t.complete).length;
        const progress=nodes.length?Math.round(100*done/nodes.length):null;
        const subtitle=nodes.length?`${done}/${nodes.length} ${members.length?'已交付':'已完成'}`:
          [benchConnector(s).name,modeLabels[s.mode]].filter(Boolean).join(' · ');
        return {id:s.id,bucket,title:s.title,status:workState(s),label:workStatus(s,s),subtitle,nodes,progress,
          people:nodes.length?[]:[benchPerson(getCharacter(s.displayRoleId||s.leadRoleId),s.modelId)]};
      }) })) };
}

function benchPeers(session) {
  const root = session.parentSessionId || session.id;
  return ui.sessions.filter(s => s.parentSessionId === root || s.id === root).sort((a,b) => Number(b.id === root)-Number(a.id === root));
}

function jobFields(step,editing=false){
  const draft=!editing&&ui.jobDrafts.get(step.id);
  const job=draft?.jobTitle??step.jobTitle??(step.dependsOnSubtaskId?'独立复核':'项目分析');
  const attr=editing?'':` data-job="${esc(step.id)}"`;
  return `<div class="job-fields"><label>岗位<input name="jobTitle" required maxlength="40"${attr} value="${esc(job)}" placeholder="自定义岗位"></label>
    <label>工作内容<textarea rows="2" required maxlength="1200" name="title"${attr}>${esc(draft?.title??step.title)}</textarea></label></div>`;
}
function readJob(form,step){
  const jobTitle=form.querySelector('[name=jobTitle]').value.trim(),title=form.querySelector('[name=title]').value.trim();
  if(!jobTitle||!title)throw new Error('请填写岗位和工作内容');
  const unchanged=!step.jobTitle&&title===step.title&&jobTitle===(step.dependsOnSubtaskId?'独立复核':'项目分析');
  return {jobTitle:unchanged?undefined:jobTitle,title};
}
function openSubtaskRouteModal(session,step){
  if(!session||!step)return;
  const [sid,mid]=deskRoute(step,session);
  const canRerun=!['planned','running'].includes(session.status);
  openModal(`调整分工 · ${stepLabel(step,session)}`,`<form class="stack wb-new" data-form="subtask-route" data-session-id="${esc(session.id)}" data-subtask-id="${esc(step.id)}">
    ${stationPicker(stationChoice(step.roleId,sid,mid),{locked:engineKind(session.engine)==='readonly'})}
    ${jobFields(step,true)}
    <div class="actions">${btn('取消','close-modal')}
      <button type="submit" class="btn" value="save">仅保存配置</button>
      ${canRerun?'<button type="submit" class="btn primary" value="rerun">保存并用新模型重跑</button>':''}
    </div></form>`);
}

function renderTeamPane(detail) {
  const { session, subtasks, runs } = detail;
  const current = focusStep(detail);
  const peers = benchPeers(session);
  const ownTask = sessionToolsFor(session)?.ownTask;
  const needsReview=ownTask?.canAccept&&!ownTask.worktreePath&&session.teamDelivery==='review';
  const rows = subtasks.length ? subtasks : peers;
  const finished = rows.filter(r => r.status === 'done'&&!['review','outdated'].includes(r.teamDelivery)).length;
  const total = runs.reduce((sum,r) => sum + r.inputTokens + r.outputTokens, 0);
  const canEditStep = session.status !== 'running' && !session.archivedAt && !session.deletedAt;
  return `<div class="wb-team">
    ${ownTask ? `<section class="wb-review"><h3>本工位交付 · ${ownTask.landed ? '已合入' : (ownTask.accepted ? '已验收' : esc(workStatus(session, session)))}</h3>
      ${renderDeliveryReceipt(ownTask)}
      ${ownTask.landedCommitOid ? `<p class="ip-note session-tool-text mono">合流提交：${esc(ownTask.landedCommitOid.slice(0, 7))}${ownTask.verifiedTreeOid ? ` · Tree ${esc(ownTask.verifiedTreeOid.slice(0, 7))}` : ''} · ${ownTask.verificationExitCode === 0 ? '合流验证通过（退出码 0）' : '未记录验证结果'}</p>` : ''}
      ${ownTask.diffStat ? `<pre class="session-tool-text">${esc(ownTask.diffStat)}</pre>` : ''}
      <div class="session-tool-links">
      ${ownTask.canLand ? btn('预演并合流', 'dispatch-land-plan', {id:session.id,disabled:ui.sessionToolMutation}) : ''}
      ${ownTask.canAccept ? btn(ownTask.worktreePath ? '核对改动并验收' : needsReview?'核对文本交付':'验收通过', needsReview?'lead-receipt':'dispatch-accept', {id:session.id,disabled:ui.sessionToolMutation}) : ''}
      ${ownTask.canRework ? btn('要求返工', 'dispatch-rework', {id:session.id,disabled:ui.sessionToolMutation}) : ''}
      ${btn('查看全部分工','dispatch-family',{id:session.parentSessionId})}
      ${btn('回到助手','bench-return',{id:session.parentSessionId})}
      </div></section>` : ''}
    <div class="wb-team-head"><strong>${subtasks.length ? '任务分工' : '项目成员'}</strong><small>${finished} / ${rows.length} 完成</small></div>
    ${rows.map(row => {
      const isStep = !!subtasks.length;
      const role = getCharacter(isStep ? row.roleId : row.displayRoleId||row.leadRoleId,row.modelId);
      const c = benchConnector(isStep ? { ...row, serviceId:row.serviceId || session.serviceId } : row);
      const selected = row.id === (current?.id || session.id);
      const title = isStep ? stepLabel(row,session) : row.parentSessionId ? (row.jobTitle||'派遣') : row.origin === 'desk' ? '直连' : '助手';
      const request = isStep ? `data-id="${esc(session.id)}" data-step="${esc(row.id)}"` : `data-id="${esc(row.id)}"`;
      return `<div class="wb-member-wrap ${selected ? 'on' : ''}">
        <button class="wb-member ${selected ? 'on' : ''}" data-action="bench-task" ${request} aria-pressed="${selected}">
          ${avatar(role.id, row.status === 'running' ? 'thinking' : 'avatar',row.modelId)}
          <span><strong>${esc(role.name)}<em>${esc(title)}</em></strong>
          <small>${esc(c.engine)}</small><code>${esc(row.modelId || 'CLI 默认模型')}</code></span>
          <small data-state="${esc(workState(row))}" ${row.status === 'failed' ? `title="${esc(failureInfo(detail, isStep ? row.id : undefined)?.reason || '运行失败')}"` : ''}>${esc(workStatus(row, session))}</small>
        </button>
        ${isStep && canEditStep ? `<button type="button" class="wb-member-edit" data-action="open-subtask-route" data-session-id="${esc(session.id)}" data-id="${esc(row.id)}" title="调整此分工的成员、引擎或模型">调模型</button>` : ''}
      </div>`;
    }).join('')}
    ${subtasks.length > 1 && new Set(subtasks.map(s=>s.modelId)).size === 1 ? '<p class="wb-hint">当前分工使用同一模型 ID</p>' : ''}
    <section><h3>项目任务</h3><p class="selectable">${esc(session.prompt)}</p></section>
    ${detail.handoffs.map(h => `<section><h3>交接记录</h3><p>${esc(getCharacter(h.fromRoleId).name)} → ${esc(getCharacter(h.toRoleId).name)} · ${esc(({pending:'等待确认',accepted:'已接手',questioned:'待答复',returned:'已退回'})[h.status] || h.status)}</p>
      <details><summary>查看交接内容</summary><div class="msg-text md">${renderMarkdown(h.artifactSummary)}</div></details></section>`).join('')}
    <section><h3>会话用量</h3><p class="wb-usage">${total.toLocaleString()} <small>tokens</small></p>
      ${runs.length ? btn('查看上下文与额度','rail',{id:'harness', icon:'layers'}) : ''}</section>
    ${sessionToolsFor(session)?.dispatches?.rows?.length ? renderDispatchInspector(session, sessionToolsFor(session).dispatches,
      (title, html) => `<section><h3>交付与验收</h3>${html}</section>`) : ''}
    ${btn('查看检查点','rail',{id:'checkpoints',icon:'restore'})}
    </div>`;
}

function failureInfo(detail, subtaskId) {
  const events = detail?.events || [];
  const scoped = subtaskId === undefined ? events : events.filter(e => e.subtaskId === subtaskId);
  const failed = scoped.find(e => e.eventType === 'run_failed');
  if (!failed) return null;
  const agentError = scoped.find(e => e.eventType === 'agent.error' && e.runId && e.runId === failed.runId);
  const reason = String(failed.payload?.error || agentError?.payload?.message || '').trim();
  return { reason, hint: failureHint(reason), subtaskId: failed.subtaskId, actor: agentError?.actor || null };
}

function failureHint(reason) {
  const text = String(reason || '');
  if (/未检测到本机|not found|ENOENT/i.test(text)) return '这位成员绑定的 CLI 在本机找不到。装好后去「设置 → 本机 CLI」刷新，或点「调模型」换回内置引擎重跑。';
  if (/401|403|unauthori[sz]ed|invalid api key|forbidden/i.test(text)) return '模型服务拒绝了请求，多半是密钥或登录过期。去「设置 → 模型服务」重新连接。';
  if (/ECONNREFUSED|fetch failed|ETIMEDOUT|network|socket/i.test(text)) return '连不上模型网关。确认本地网关已启动，再重试。';
  if (/429|rate limit|quota/i.test(text)) return '额度或频率用尽了，稍后重试或换一个模型。';
  if (!text) return '没有收到具体原因。可以点「调模型」换个引擎或模型后重跑。';
  return '可以点「调模型」换个引擎或模型后重跑。';
}

function renderFailureCard(info, { actions = '' } = {}) {
  if (!info) return '';
  return `<div class="fail-card" role="alert">
    <div class="fail-card-icon">${icon('alert')}</div>
    <div class="fail-card-body"><strong>${info.actor ? `${esc(getCharacter(info.actor).name)} 没能完成` : '这一轮没能完成'}</strong>
      ${info.reason ? `<p class="fail-card-reason selectable">${esc(info.reason)}</p>` : ''}
      <p class="fail-card-hint">${esc(info.hint)}</p>${actions}</div>
  </div>`;
}

const deliveryText={revised:'已修改，开工时送达',withdrawn:'已撤回',included:'已加入工位任务',steered:'已送达当前轮',pending:'开工时送达',queued:'已排队，本轮结束后发送',sent:'已提交下一轮',held:'未发送，请处理当前任务后重试'};
async function sendDirective(sessionId,stepId,content,runId){
  const result=await rpc('session.direct',{sessionId,stepId,content,runId});
  toast(deliveryText[result.delivery]||'指令已提交');
}
function directiveLog(detail,stepId){
  const history=detail.events.filter(e=>e.eventType==='user_directive'&&(e.subtaskId||undefined)===stepId)
    .sort((a,b)=>a.seq-b.seq);
  const shown=[];
  for(const e of history){
    if(['revised','withdrawn','included'].includes(e.payload.delivery)){
      for(let i=shown.length-1;i>=0;i--)if(['pending','revised'].includes(shown[i].payload.delivery))shown.splice(i,1);
    }
    shown.push(e);
  }
  return shown.slice(-8).map(e=>
    `<div class="directive-note"><small>我 · ${esc(deliveryText[e.payload.delivery]||'补充指令')}</small><div>${esc(e.message)}</div></div>`).join('');
}
function renderWorkRecord(detail, step, note) {
  const { session, events, runs } = detail;
  const member = getCharacter(step.roleId,step.modelId);
  const route = benchConnector({...step,serviceId:step.serviceId || session.serviceId});
  const active = step.status === 'running' && session.status === 'running';
  const calls = runs.filter(r => r.subtaskId === step.id);
  const ids = new Set(calls.map(r=>r.id));
  const tools = events.filter(e => ids.has(e.runId) && e.eventType.startsWith('tool_'));
  const count = new Set(tools.filter(e=>e.eventType==='tool_call_start').map(activityKey)).size;
  const usage = calls.reduce((n,r)=>n+r.inputTokens+r.outputTokens,0);
  const review = deskBudgetStop(detail)?.id === step.id;
  const focus = interruptedDesk(detail) || deskBudgetStop(detail) || deskIssue(detail)?.step;
  const status = focus && focus.id !== step.id ? `<button class="btn primary" data-action="bench-task" data-id="${esc(session.id)}" data-step="${esc(focus.id)}">查看待处理结果</button>` : note;
  const actions = session.status === 'running' ? btn('暂停任务','pause-task',{icon:'pause'}) + btn('停止','cancel-task',{icon:'stop'})
    : session.status === 'paused' && session.mode === 'manual' ? btn('继续调度','resume-task',{icon:'play'}) : '';
  const empty = step.status === 'review' ? '等待确认交接，接手后在这里显示复核结果。'
    : step.status === 'ready' && step.dependsOnSubtaskId ? '等待上游任务完成。' : '此工位还没有提交内容。';
  const log = ui.benchTab === 'log';
  const deferred=['review','ready'].includes(step.status);
  const lastDirective=events.filter(e=>e.subtaskId===step.id&&e.eventType==='user_directive').sort((a,b)=>b.seq-a.seq)[0];
  const downstream=detail.subtasks.some(t=>t.dependsOnSubtaskId===step.id&&!['ready','review'].includes(t.status));
  const allowDirect=!session.archivedAt&&!session.deletedAt&&session.status!=='cancelled'&&
    (active||deferred||(!downstream&&session.status!=='running'&&['done','paused','failed'].includes(step.status)));
  const flow=detail.subtasks.map(t=>{
    const m=getCharacter(t.roleId,t.modelId);
    return `<button data-action="bench-task" data-id="${esc(session.id)}" data-step="${esc(t.id)}" aria-pressed="${step.id===t.id}">
      ${avatar(m.id,'avatar',t.modelId)}<span><strong>${esc(m.name)} · ${esc(stepLabel(t,session))}</strong>
      <small><i class="wb-dot" data-state="${esc(t.status)}"></i>${esc(workStatus(t,session))}</small></span></button>`;
  }).join('');
  return `<div class="wb-record">
    <section class="flow-head"><div><strong title="${esc(session.prompt)}">${esc(session.title||session.prompt)}</strong>
      <small>${detail.subtasks.filter(t=>t.status==='done').length} / ${detail.subtasks.length} 已完成</small></div>
      <nav class="flow-members">${flow}</nav></section>
    <header class="wb-identity">${avatar(member.id,active?'thinking':'avatar',step.modelId)}
      <div><h2>${esc(member.name)}<small>${esc(stepLabel(step,session))}</small></h2>
        <code>${esc(step.modelId || 'CLI 默认模型')}</code>
        <span><i class="wb-dot" data-state="${esc(step.status)}"></i>${review?'待确认结果':esc(workStatus(step,session))}</span></div>
      <button type="button" class="wb-route wb-route-btn" data-action="open-subtask-route" data-session-id="${esc(session.id)}" data-id="${esc(step.id)}" ${session.status === 'running' || session.archivedAt || session.deletedAt ? 'disabled' : ''} title="点击切换此工位的成员、引擎或模型">${icon('zap')}<span><strong>${esc(route.name)}</strong><small>调整工位与型号</small></span>${icon('chevron')}</button>
    </header>
    <nav class="wb-tabs"><button data-action="bench-tab" data-id="result" aria-pressed="${!log}">工作记录</button>
      <button data-action="bench-tab" data-id="log" aria-pressed="${log}">工具调用 ${count}</button>
      <small>${active?(calls.length>1?`此前 ${usage.toLocaleString()} tokens · 本轮统计中`:'本轮用量统计中'):`${usage.toLocaleString()} tokens`}</small></nav>
    <article class="wb-scroll" data-record="${esc(step.id+ui.benchTab)}">
      <div class="wb-brief">${icon('briefcase')}<span>${esc(step.title)}</span></div>
      ${log ? (renderActivityLine(tools) || '<p class="wb-empty">此工位暂无工具调用。</p>') : `
        ${step.status === 'failed' && !active ? renderFailureCard(failureInfo(detail, step.id) || { reason: '', hint: failureHint(''), actor: step.roleId }) : ''}
        ${step.outputText ? `<div class="msg-text md">${renderMarkdown(step.outputText)}</div>` : active || step.status === 'failed' ? '' : `<p class="wb-empty">${empty}</p>`}
        ${active ? `<div id="live-stream-text" class="msg-text">${esc(ui.streamingText)}</div><div class="run-status"><span class="spinner"></span>${esc(liveStatusText(detail))}</div>` : ''}
        ${calls[0]?.endedAt ? `<div class="wb-meta">${icon('clock')}${esc(clockTime(calls[0].endedAt))} · 本次耗时 ${esc(formatDuration(Date.parse(calls[0].endedAt)-Date.parse(calls[0].startedAt)))}</div>` : ''}
        ${renderChangesLine(detail.changesets.filter(c=>ids.has(c.runId)))}
        ${directiveLog(detail,step.id)}
      `}
    </article>
    <footer>${renderApprovalCard(detail)}${status}
      ${deferred&&allowDirect&&['pending','revised'].includes(lastDirective?.payload.delivery)?
         btn('检查待发指令','edit-directives',{id:step.id,icon:'edit'}):''}
      ${allowDirect?`<form class="desk-direct" data-form="desk-direct" data-session-id="${esc(session.id)}" data-id="${esc(step.id)}" data-run-id="${esc(active?calls[0]?.id||'':'')}">
        <textarea required rows="1" maxlength="6000" id="desk-message" name="content" placeholder="${esc('给 '+member.name+' 补充指令'+(deferred?'，开工时送达':active?'':'，将启动新一轮'))}">${esc(ui.directDrafts.get(step.id)||'')}</textarea>
        <button class="btn primary" type="submit">${deferred?'安排指令':active?'发送':'发送并继续'}</button></form>`:''}
      <div class="wb-footer-actions">${active?actions:''}${btn(session.mode==='manual'?'继续分派':'回到主控','bench-return',{id:session.id,icon:'compose'})}
      ${btn('分工与验收','show-session-tools',{id:'dispatches',icon:'briefcase'})}</div>
    </footer></div>`;
}

function renderDirectHeader(session, id) {
  const src = session || { ...draftProfile(), engine:ui.draftExecution?.engine || effectiveEngine(),
    serviceId:ui.draftExecution?.serviceId || ui.providers.activeService };
  const route = benchConnector(src);
  return `<header class="wb-identity">${avatar(id,session?.status === 'running'?'thinking':'avatar',src.modelId)}
    <div><h2>${esc(getCharacter(id,src.modelId).name)}<small>${session?.parentSessionId ? '助手派遣' : session && session.origin !== 'desk' ? '助手' : '工位直连'}</small></h2>
      <code>${esc(src.modelId)}</code><span><i class="wb-dot" data-state="${esc(session&&workState(session))}"></i>${session ? esc(workStatus(session,session)) : '新对话'}</span></div>
    <div class="wb-route">${icon('zap')}<span><strong>${esc(route.name)}</strong><small>执行工位</small></span></div></header>`;
}

function workbenchTools(detail) {
  if (!detail) return '';
  const count = detail.changesets.filter(c=>['pending','conflict'].includes(c.status)).length;
  return btn('办公室','nav',{id:'studio',icon:'users'}) + [['team','users','分工'],['diff','diff','变更'+(count?' '+count:'')],['files','folder','文件']].map(([id,sym,label]) =>
    `<button data-action="rail" data-id="${id}" aria-pressed="${ui.inspectorOpen && ui.inspectorTab===id}" title="${label}">${icon(sym)}<span>${label}</span></button>`).join('');
}

async function openWorkbenchTask(sessionId, stepId, approved = false) {
  const session = findSessionById(sessionId);
  if (!session) return;
  const same = inWorkbench() && ui.activeSessionId === sessionId && ui.view === 'session';
  switchSurface('office');
  if (!same) {
    saveSessionDraft();
    Object.assign(ui, { ...restoredDraft(sessionId), draftExecution:null, draftSource:null, activeDetail:null,
      streamingText:'', liveUsage:null, inspectorOpen: !!session.parentSessionId && window.innerWidth >= 1060, inspectorTab:'team' });
  }
  Object.assign(ui,{ view:'session', activeSessionId:sessionId, benchStep:stepId || null,
    benchTab:'result', sessionMenu:null, navOpen:false, modelFanOpen:false });
  if (window.innerWidth < 1060) ui.inspectorOpen = false;
  await refreshAll(true);
}

async function openAssistant(id) {
  switchSurface('personal');
  if (id && id !== ui.activeSessionId) {
    saveSessionDraft();
    Object.assign(ui, { ...restoredDraft(id), draftExecution:null, draftSource:null });
  }
  if (id) Object.assign(ui, {view:'session', activeSessionId:id, streamingText:'', navOpen:false, activeDetail:null});
  await refreshAll(true);
}

function renderSessionContextMenu() {
  const existing = document.getElementById('session-ctx-layer');
  if (existing) existing.remove();
  if (!ui.sessionMenu) return;
  const session = findSessionById(ui.sessionMenu.sessionId);
  if (!session) { ui.sessionMenu = null; return; }
  const left = Math.min(window.innerWidth - 196, Math.max(8, ui.sessionMenu.x));
  const top = Math.min(window.innerHeight - 230, Math.max(8, ui.sessionMenu.y));
  const layer = document.createElement('div');
  layer.id = 'session-ctx-layer';
  const isDeleted = Boolean(session.deletedAt);
  const isArchived = Boolean(session.archivedAt);
  const items = isDeleted
    ? `<button type="button" data-action="task-restore" data-id="${esc(session.id)}">${icon('restore')}<span>恢复会话</span></button>
       <div class="session-ctx-sep"></div>
       <button type="button" class="danger" data-action="task-purge" data-id="${esc(session.id)}">${icon('trash')}<span>永久删除</span></button>`
    : `<button type="button" data-action="task-toggle-pin" data-id="${esc(session.id)}">${icon('pin')}<span>${session.pinned ? '取消置顶' : '置顶会话'}</span></button>
       <button type="button" data-action="open-rename-task" data-id="${esc(session.id)}">${icon('edit')}<span>重命名…</span></button>
       <button type="button" data-action="open-move-task" data-id="${esc(session.id)}">${icon('move')}<span>移动到工作区 / 工位…</span></button>
       <div class="session-ctx-sep"></div>
       <button type="button" data-action="${isArchived ? 'task-unarchive' : 'task-archive'}" data-id="${esc(session.id)}">${icon(isArchived ? 'restore' : 'archive')}<span>${isArchived ? '取消归档' : '归档会话'}</span></button>
       <button type="button" class="danger" data-action="task-delete" data-id="${esc(session.id)}">${icon('trash')}<span>移入回收站</span></button>`;
  layer.innerHTML = `<div class="session-ctx-backdrop" data-action="close-session-menu"></div>
    <div class="session-ctx-menu" style="left:${left}px;top:${top}px" role="menu">${items}</div>`;
  document.body.appendChild(layer);
}

function renderRail() {
  const rail = $('#rail');
  if (!rail) return;
  rail.hidden=!['session','desk'].includes(ui.view);
  if(rail.hidden){rail.innerHTML='';return}
  const changes = ui.activeDetail?.changesets?.length ? ui.activeDetail.changesets : ui.allChangesets;
  const pendingCount = changes.filter(c => c.status === 'pending' || c.status === 'conflict').length;
  const item = (id, sym, label, count = 0) =>
    `<button class="rail-btn ${ui.inspectorOpen && ui.inspectorTab === id ? 'active' : ''}" data-action="rail" data-id="${id}" title="${esc(label)}" aria-label="${esc(label)}">${icon(sym)}${count ? `<span class="rail-count">${count}</span>` : ''}</button>`;
  rail.innerHTML =
    item('harness', 'layers', '上下文与额度') +
    item('diff', 'diff', '文件变更 Diff', pendingCount) +
    item('files', 'folder', '工作区文件与 Git') +
    (ui.view === 'session' && ui.activeSessionId
      ? item('checkpoints', 'restore', '撤销与检查点', sessionToolsFor(ui.activeDetail?.session)?.checkpoints.rows?.length || 0) +
        item('dispatches', 'briefcase', '分工与验收', sessionToolsFor(ui.activeDetail?.session)?.dispatches.rows?.length || 0)
      : '') +
    '<span class="rail-sep"></span>' +
    `<button class="rail-btn ${ui.view === 'roles' ? 'active' : ''}" data-action="nav" data-id="roles" title="角色卡馆" aria-label="角色卡馆">${icon('cards')}</button>` +
    `<button class="rail-btn ${ui.view === 'settings' ? 'active' : ''}" data-action="open-settings" data-id="models" title="设置中心 (⌘,)" aria-label="设置中心">${icon('settings')}</button>`;
}

// Count real, accessible conversations only. A blocked approval takes priority over activity.
const flightGroups = [
  ['working','进行中','activity'], ['needs','待处理','alert'], ['finished','已完成','check']
];
function flightData(sessions) {
  const groups = {working:[],needs:[],finished:[]};
  for (const s of sessions) {
    if (s.archivedAt || s.deletedAt || s.origin === 'room') continue;
    const state = sessionBucket(s);
    if (state === 'settled') {
      if (s.status === 'done') groups.finished.push(s);
    } else groups[state].push(s);
  }
  return groups;
}
function flightButton() {
  const {working,needs} = flightData(ui.sessions);
  return `<button type="button" class="flight-trigger" data-action="flight" data-id="${needs.length?'needs':working.length?'working':'finished'}" title="查看会话仪表盘">
    <i class="signal ${working.length?'busy':''}" aria-hidden="true"><b></b><b></b><b></b><b></b></i>
    仪表盘${working.length?`<span>${working.length} 进行中</span>`:''}${needs.length?`<em>${needs.length} 待处理</em>`:''}</button>`;
}
function flightMeters(groups, active='') {
  return flightGroups.map(([id,label,sym])=>`<button type="button" data-action="flight" data-id="${id}" aria-pressed="${active===id}">
    <i>${icon(sym)}</i><span>${label}</span><strong>${groups[id].length}</strong></button>`).join('');
}
function flightPanel(id) {
  const groups=flightData(ui.sessions);
  const items=groups[id];
  return `<div class="flight-meters">${flightMeters(groups,id)}</div>\n    <p class="flight-note">按最近 100 条未归档会话统计，含成员工位。点选会话即可查看详情。</p>
    <div class="flight-list">${items.map(s=>{
      const role=s.displayRoleId||s.leadRoleId;
      const label=pendingCommandsFor(s.id).length?'待批命令':pendingChangesFor(s.id).length?'待审文件':workStatus(s,s);
      return `<button type="button" data-action="flight-open" data-id="${esc(s.id)}">
        ${avatar(role,'avatar',s.modelId)}<span><strong>${esc(s.title)}</strong><small>${esc(getCharacter(role,s.modelId).name)} · ${esc(benchConnector(s).name)} · ${esc(s.workspaceId?workspaceName(s.projectWorkspaceId||s.workspaceId):'无目录对话')}</small></span>
        <em>${esc(label)}</em>${icon('chevron-right')}</button>`;
    }).join('')||`<p class="side-empty">目前没有${id==='finished'?'已完成':id==='working'?'进行中':'待处理'}的会话</p>`}</div>`;
}
function updateFlightPanel(id) {
  const node=dialog.querySelector('.flight-panel');
  if(!dialog.open || !node)return;
  const html=flightPanel(id||node.dataset.filter);
  if(node.preview===html)return;
  const y=node.querySelector('.flight-list')?.scrollTop||0;
  const key=node.contains(document.activeElement)?document.activeElement.dataset.id:null;
  if(id)node.dataset.filter=id;
  node.innerHTML=html;
  node.preview=html;
  node.querySelector('.flight-list').scrollTop=id?0:y;
  if(key)Array.from(node.querySelectorAll('button')).find(el=>el.dataset.id===key)?.focus({preventScroll:true});
}
function renderTitlebar(isOffice) {
  const detail = ui.view === 'session' ? ui.activeDetail : null;
  const chromeButtons = ui.sidebarCollapsed
    ? `<div class="title-chrome"><button class="icon-button" data-action="toggle-sidebar" aria-label="显示侧栏" title="显示侧栏">${icon('sidebar')}</button>` +
      `<button class="icon-button" data-action="new-task" aria-label="新对话" title="新对话">${icon('compose')}</button></div>`
    : '';
  let crumbs = '';
  if (detail) {
    crumbs = `<span>${esc(detail.workspace?.displayName || '对话')}</span><span class="divider">/</span><strong>${esc(detail.session.title)}</strong>`;
  } else if (ui.view === 'home') {
    crumbs = `<span>个人空间</span><span class="divider">/</span><strong>${ui.composeMode==='solo'?'新对话':'分工协作'}</strong>`;
  } else if (ui.view === 'roles') {
    crumbs = `<strong>角色卡馆</strong>`;
  } else if (ui.view === 'settings') {
    const tabNames = {
      general: '通用',
      appearance: '外观与角色',
      shortcuts: '快捷键',
      notifications: '通知',
      models: '引擎配置',
      permissions: '权限与审批',
      environment: '环境与内核',
      sessions: '会话列表',
    };
    const tabLabel = ui.settingsTab.startsWith('project:')
      ? (ui.workspaces.find(w => w.id === ui.settingsTab.slice(8))?.displayName || '项目设置')
      : (tabNames[ui.settingsTab] || '通用');
    crumbs = `<span>设置</span><span class="divider">/</span><strong>${esc(tabLabel)}</strong>`;
  } else if (isOffice) {
    const here = ui.view === 'desk' ? `${getCharacter(ui.desk,draftProfile().modelId).name} 的工位` : rooms[ui.view]?.label || '办公室';
    crumbs = `<span>工作台</span><span class="divider">/</span><strong>${esc(here)}</strong>`;
  }
  if (inWorkbench()) {
    if (ui.view === 'office') crumbs = '<strong>工作台</strong>';
    $('#topbar').innerHTML = `<div class="title-left"><button class="icon-button nav-toggle" data-action="toggle-nav" aria-label="导航">${icon('menu')}</button>${chromeButtons}<div class="crumbs">${crumbs}</div></div>
      <div class="wb-toolbar">${workbenchTools(detail)}${!detail?flightButton():''}</div>`;
    return;
  }
  const center = detail
    ? `${(detail.messages?.length || 1)} 条消息${detail.session.source === 'cli' ? ' · via CLI' : ''}`
    : '';
  $('#topbar').innerHTML =
    `<div class="title-left"><button class="icon-button nav-toggle" data-action="toggle-nav" aria-label="导航">${icon('menu')}</button>${chromeButtons}<div class="crumbs">${crumbs}</div></div>` +
    `<div class="title-center">${esc(center)}</div><div class="title-right">${ui.view==='settings'?'':flightButton()}</div>`;
}

/** Settings re-render on every change: remember scroll and focus so editing does not jump or lose the caret. */
function captureSettingsView() {
  if (ui.view !== 'settings') return null;
  const el = document.activeElement;
  const describe = el && el !== document.body && el.id !== 'main' ? {
    id: el.id || null,
    key: el.dataset?.key || null,
    change: el.dataset?.change || null,
    name: el.getAttribute?.('name') || null,
    start: el.selectionStart ?? null,
    end: el.selectionEnd ?? null,
  } : null;
  return {
    content: document.querySelector('.settings-content')?.scrollTop ?? 0,
    nav: document.querySelector('.settings-nav')?.scrollTop ?? 0,
    active: describe,
  };
}

function restoreSettingsView(snapshot) {
  if (!snapshot || ui.view !== 'settings') return;
  const content = document.querySelector('.settings-content');
  if (content) content.scrollTop = snapshot.content;
  const nav = document.querySelector('.settings-nav');
  if (nav) nav.scrollTop = snapshot.nav;
  const a = snapshot.active;
  if (!a) return;
  const selector = a.id ? `#${CSS.escape(a.id)}`
    : a.key ? `[data-key="${CSS.escape(a.key)}"]`
    : a.change ? `[data-change="${CSS.escape(a.change)}"]`
    : a.name ? `[name="${CSS.escape(a.name)}"]` : null;
  const el = selector ? document.querySelector(selector) : null;
  if (!el) return;
  el.focus({ preventScroll: true });
  if (a.start !== null && typeof el.setSelectionRange === 'function') {
    try { el.setSelectionRange(a.start, a.end ?? a.start); } catch { /* number inputs have no selection */ }
  }
}

/** After a search jump: open the fold if needed, highlight the row (or its section) and bring it into view. */
function revealSettingsHit() {
  const label = ui.settingsHit;
  if (!label || ui.view !== 'settings') return;
  ui.settingsHit = null;
  const rows = [...document.querySelectorAll('.settings-content .setting-row')];
  const row = rows.find(r => r.querySelector('.setting-row-text strong')?.textContent.trim() === label);
  const section = row ? null
    : [...document.querySelectorAll('.settings-content .setting-section')].find(s => s.querySelector('.setting-section-title')?.textContent.trim() === label);
  const target = row || section || (ui.settingsTab === 'models' ? document.querySelector('#settings-models-host') : null);
  if (!target) return;
  const fold = target.closest('details');
  if (fold) { fold.open = true; ui.settingsAdvancedOpen = true; }
  target.classList.add('is-hit');
  target.scrollIntoView({ block: 'center' });
  if (row) { row.tabIndex = -1; row.focus({ preventScroll: true }); }
}

// Streaming events and worker notifications redraw the message area. Keep the
// actual lead textarea connected so a click, IME composition or paste isn't lost.
const draftComposition=new WeakSet();
document.addEventListener('compositionstart',e=>{if(e.target.id==='draft')draftComposition.add(e.target)});
document.addEventListener('compositionend',e=>{
  if(e.target.id==='draft'){draftComposition.delete(e.target);ui.draft=e.target.value}
});
function renderSessionShell(main,html){
  const dock=main.querySelector('.coord-dock');
  const input=dock?.querySelector('#draft');
  const current=main.querySelector('#chat-stream')?.dataset.id;
  if(!input||!current||current!==ui.activeSessionId||!html.includes('coord-dock')){
    main.innerHTML=html;return;
  }
  const template=document.createElement('template');
  template.innerHTML=html;
  const next=template.content.querySelector('.coord-dock');
  const shell=dock.parentNode,newShell=next?.parentNode;
  const draft=next?.querySelector('#draft');
  if(!draft||!newShell||shell!==main.firstElementChild||!shell.classList.contains('chat-shell')){
    main.innerHTML=html;return;
  }
  for(const el of Array.from(shell.childNodes))if(el!==dock)el.remove();
  for(const el of Array.from(newShell.childNodes))if(el!==next)shell.insertBefore(el,dock);
  input.placeholder=draft.placeholder;
  // A background snapshot must not replace uncommitted composition or reset the caret.
  if(!draftComposition.has(input)&&input.value!==ui.draft)input.value=ui.draft;
  const bar=dock.querySelector('.chat-composer-bar'),nextBar=next.querySelector('.chat-composer-bar');
  if(bar&&nextBar&&bar.innerHTML!==nextBar.innerHTML)bar.replaceWith(nextBar);
}
function render() {
  const prevRecord = $('.wb-scroll');
  const oldStream=$('#chat-stream');
  const lastScroll=oldStream?.scrollTop;
  const stickToEnd=!oldStream||oldStream.scrollHeight-lastScroll-oldStream.clientHeight<65;
  const openDetails=new Map([...document.querySelectorAll('details[data-fold]')].map(d=>[d.dataset.fold,d.open]));
  const lastInput=document.activeElement;
  const focusKey=lastInput?.matches('#desk-message,#draft,[data-job]')?{
    id:lastInput.id,name:lastInput.name,job:lastInput.dataset.job,step:lastInput.form?.dataset.id,
    start:lastInput.selectionStart,end:lastInput.selectionEnd
  }:null;
  const oldPlan=$('.plan-work');
  const prevTop = prevRecord?.scrollTop;
  const atEnd = prevRecord && prevRecord.scrollHeight - prevTop - prevRecord.clientHeight < 26;
  const sidebarY = $('.side-scroll')?.scrollTop || 0;
  const settingsSnapshot = captureSettingsView();
  const isOffice = stage() === 'office';
  const sidebar = $('#sidebar');
  sidebar.classList.toggle('open', ui.navOpen);
  const shellEl = document.querySelector('.shell');
  shellEl?.classList.toggle('sidebar-collapsed', ui.sidebarCollapsed);
  shellEl?.classList.toggle('workbench', inWorkbench());
  if (!inWorkbench() && ui.inspectorTab === 'team') { ui.inspectorTab = 'harness'; ui.inspectorOpen = false; }
  shellEl?.classList.toggle('is-settings', ui.view === 'settings');
  shellEl?.classList.toggle('is-knowledge', ui.appPrefs.layoutMode === 'knowledge');
  document.querySelector('.workspace-body')?.classList.toggle('inspector-open', ui.inspectorOpen && ui.view !== 'settings');

  const waitingCount = ui.sessions.filter(s => isTeamSession(s) && sessionBucket(s) === 'needs').length;
  const personal = stage() === 'personal' ? ui.activeDetail?.session : null;
  const assistantId = stage() === 'personal'
    ? personal?.displayRoleId || personal?.leadRoleId || draftLeadChar() : ui.leadCharId;
  const assistantModel = stage() === 'personal' ? personal?.modelId || draftProfile().modelId : activeProfile().modelId;
  const segment = (label, id, pressed) =>
    `<button class="segment" data-action="stage" data-id="${id}" aria-pressed="${pressed}" title="${label} · ⌘⇧A">
      ${id === 'personal' ? avatar(assistantId,'avatar',assistantModel) : icon('panel')}${esc(label)}
      ${id === 'office' && waitingCount ? `<em title="需要你处理">${waitingCount}</em>` : ''}</button>`;

  const sidebarShell =
    `<div class="side-top">
      <button class="icon-button" data-action="toggle-sidebar" aria-label="隐藏侧栏" title="隐藏侧栏">${icon('sidebar')}</button>
      <button class="icon-button ${ui.searchOpen ? 'active' : ''}" data-action="toggle-search" aria-label="搜索会话" title="搜索会话">${icon('search')}</button>
      ${isOffice?`<button class="icon-button" data-action="new-task" aria-label="新对话" title="新对话">${icon('compose')}</button>`:''}
    </div>
    <div class="sky-brand"><svg viewBox="0 0 40 40" aria-hidden="true"><path d="M19 1Q22 16 37 19Q22 22 19 37Q16 22 1 19Q16 16 19 1" fill="currentColor"/><ellipse cx="20" cy="20" rx="21" ry="8" transform="rotate(-37 20 20)" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="34" cy="7" r="3.2" fill="#ffab73"/></svg>AI ROOM</div>
    <div class="segmented">${segment('助手', 'personal', !isOffice)}${segment('办公区', 'office', isOffice)}</div>
    ${ui.searchOpen ? `<input id="session-search" class="side-search" type="search" placeholder="${isOffice ? '搜索项目、成员或任务' : '搜索会话'}" value="${isOffice ? '' : esc(ui.sessionQuery)}" autocomplete="off">` : ''}
    ${isOffice?'':`<button class="solo-new" data-action="new-task">${icon('compose')}新任务 <small>⌘ N</small></button>`}
    <nav class="side-scroll">${isOffice ? '' : renderPersonalSessions()}</nav>
    <div class="side-bottom">
      <button class="icon-button ${ui.view === 'settings' ? 'active' : ''}" data-action="open-settings" data-id="models" aria-label="设置中心" title="设置中心 (⌘,)">${icon('settings')}设置</button>
      <span class="side-version"><i class="runtime-dot ${ui.daemon ? 'on' : ''}" title="${ui.daemon ? `本地内核 PID ${ui.daemon.pid}` : '连接中'}"></i></span>
      <button class="icon-button ${ui.view === 'roles' ? 'active' : ''}" data-action="nav" data-id="roles" aria-label="角色卡馆" title="角色卡馆">${icon('cards')}角色卡馆</button>
    </div>`;

  const groups = isOffice ? workbenchGroups() : null;
  if (sidebar.shell !== sidebarShell) {
    RoomWorkbench.unmount($('.side-scroll'));
    sidebar.innerHTML = sidebarShell;
    sidebar.shell = sidebarShell;
  }
  if (isOffice) {
    const search = $('#session-search');
    if (search && search.value !== ui.sessionQuery) search.value = ui.sessionQuery;
    RoomWorkbench.mount($('.side-scroll'), sidebarData(groups), icons);
  }
  $('.side-scroll').scrollTop = sidebarY;
  renderTitlebar(isOffice);

  const main = $('#main');
  ui.conversation=null;
  if (ui.view !== 'office') RoomWorkbench.unmount(main);
  if (ui.view !== 'studio') PixelOffice.stop();
  main.classList.remove('rail-gutter');
  if (ui.view === 'home') main.innerHTML = renderChatShell(null, draftLeadChar());
  else if (ui.view === 'session') renderSessionShell(main,renderChatShell(ui.activeDetail, normalizeCharId(ui.activeDetail?.session.leadRoleId)));
  else if (ui.view === 'office') RoomWorkbench.mount(main, overviewData(groups && !ui.sessionQuery.trim() ? groups : workbenchGroups('')), icons);
  else if (ui.view === 'studio') {
    const html = renderOffice();
    if (main.officeHtml !== html || !main.querySelector('.live-office')) {
      main.innerHTML = html;
      main.officeHtml = html;
      const floor = main.querySelector('.pixel-stage');
      if (floor) PixelOffice.mount(floor);
      else PixelOffice.stop();
    }
  }
  else if (ui.view === 'desk') main.innerHTML = renderDeskChat();
  else if (ui.view === 'roles') main.innerHTML = renderRoles();
  else if (ui.view === 'settings') {
    main.innerHTML = renderSettingsPage();
    if (ui.settingsTab === 'models') mountSettingsModelsForm();
  }
  else if (isComingSoon(ui.view)) main.innerHTML = renderComingSoon(ui.view);
  else main.innerHTML = renderRoom(ui.view);

  RoomWorkbench.conversation(main.querySelector('[data-conversation]'),ui.conversation);
  const record = $('.wb-scroll');
  if (record && record.dataset.record === prevRecord?.dataset.record) {
    record.scrollTop = atEnd && $('#live-stream-text') ? record.scrollHeight : prevTop;
  }
  if (record && ui.benchTab === 'log' && record.querySelector('details')) record.querySelector('details').open = true;
  renderRail();
  renderInspector();
  if(dialog.open)updateFlightPanel();
  for(const el of document.querySelectorAll('details[data-fold]')){
    if(openDetails.has(el.dataset.fold))el.open=openDetails.get(el.dataset.fold);
  }
  const stream=$('#chat-stream');
  if(stream&&oldStream?.dataset.id===stream.dataset.id){
    stream.scrollTop=stickToEnd?stream.scrollHeight:lastScroll;
    stream.dataset.preserve=stickToEnd?'':'true';
  }
  renderSessionContextMenu();
  refreshInitialPermission();
  autosizeDraft();
  const plan=$('.plan-work');
  if(plan&&oldPlan&&plan.dataset.id===oldPlan.dataset.id)plan.scrollTop=oldPlan.scrollTop;
  if(focusKey&&!dialog.open){
    const input=focusKey.job?Array.from(main.querySelectorAll('[data-job]')).find(el=>el.dataset.job===focusKey.job&&el.name===focusKey.name):document.getElementById(focusKey.id);
    if(input&&input!==lastInput&&input.form?.dataset.id===focusKey.step&&input.value===lastInput.value){
      input.focus({preventScroll:true});input.setSelectionRange(focusKey.start,focusKey.end);
    }
  }
  if (ui.view === 'roles') bind3DCardPhysics();
  restoreSettingsView(settingsSnapshot);
  revealSettingsHit();
}

function autosizeDraft() {
  const draft = $('#draft');
  if (!draft) return;
  draft.style.height = 'auto';
  draft.style.height = `${Math.min(draft.scrollHeight, 220)}px`;
}

/**
 * Character Live Presence Header with semantic v2 expression switching!
 */
function renderPresenceHeader({ charId, detail, isDeskBypass = false }) {
  const prof = draftProfile();
  const session = detail?.session;
  const role = getCharacter(charId,session?.modelId||prof.modelId);
  const stats = computeContextStats(detail);
  const pendingCount = (detail?.changesets || []).filter(c => c.status === 'pending' || c.status === 'conflict').length;

  let dotClass = 'idle';
  let mood = 'avatar';
  let statusText = isDeskBypass ? '工位直连就绪 · 绕过主控直接对话' : '主控空闲待命 · 等待指令';
  if (session) {
    if (session.status === 'running') {
      dotClass = 'running';
      mood = 'thinking';
      const lastTool = detail.events.find(e => e.eventType === 'tool_call_start');
      statusText = lastTool ? `正在执行：${lastTool.message}` : '正在思考与流式生成回复…';
    } else if (pendingCount > 0) {
      dotClass = 'pending';
      mood = 'proud';
      statusText = `已生成 ${pendingCount} 份文件变更提案，等待你的审批`;
    } else if (session.status === 'planned') {
      dotClass = 'pending';
      mood = 'thinking';
      statusText = '已拟定多工位编排计划，等待确认预算后启动';
    } else if (session.status === 'waiting') {
      dotClass = 'pending';
      mood = 'thinking';
      statusText = '等待结构化交接确认或手动分派';
    } else if (session.status === 'needs_check') {
      dotClass = 'pending';
      statusText = '本轮需要核对，可继续追问';
    } else if (session.status === 'paused') {
      dotClass = 'pending';
      mood = 'sleepy';
      statusText = '已暂停运行，可随时继续';
    } else if (session.status === 'done') {
      dotClass = '';
      mood = 'happy';
      statusText = '回复完成 · 可继续多轮追问';
    } else {
      dotClass = 'idle';
      mood = 'idle';
      statusText = (statusLabels[session.status] || [session.status])[0];
    }
  }

  return `<header class="presence-header">
    <div class="presence-left">
      <div class="presence-avatar ${dotClass === 'running' ? 'running' : ''}">
        <img src="${esc(avatarUrlFor(role.id, mood,session?.modelId||prof.modelId))}" alt="${esc(role.name)}">
      </div>
      <div class="presence-info">
        <div class="presence-name-row">
          <strong>${esc(role.name)}</strong>
          <span class="small muted">${esc(role.shortLabel)}</span>
          <span class="engine-tag">${esc(engineLabel(session?.engine || prof.engine || effectiveEngine()))} · ${esc(session?.modelId || prof.modelId)}</span>
          ${session?.source === 'cli' ? badge('via CLI', 'blue') : ''}
        </div>
        <div class="presence-status-line">
          <span class="presence-dot ${dotClass}"></span>
          <span>${esc(statusText)}</span>
        </div>
      </div>
    </div>
    <div class="actions">
      <button type="button" class="presence-account-pill" data-action="toggle-inspector" title="查看执行详情">
        <span class="live-dot"></span>
        <span>上下文${stats.contextPending ? '已压缩，待更新' : `约 ${stats.pct}%`}${stats.budget === null ? '' : ` · 编排 ${stats.remainingCalls}/${stats.budget}`}</span>
      </button>
    </div>
  </header>`;
}

function clockTime(iso) {
  const date = new Date(iso || '');
  return Number.isNaN(date.getTime()) ? '' : date.toTimeString().slice(0, 5);
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = String(totalSec % 60).padStart(2, '0');
  return min ? `${min}m ${sec}s` : `${totalSec}s`;
}

function liveStatusText(detail) {
  const latest=detail.events.filter(e=>e.runId===detail.runs[0]?.id);
  const finished=new Set(latest.filter(e=>['tool_call_end','tool_call_denied'].includes(e.eventType)).map(activityKey));
  const active=latest.find(e=>e.eventType==='tool_call_start'&&!finished.has(activityKey(e)));
  if(active)return `正在执行：${active.message}`;
  const last=latest.find(e=>e.eventType==='output_continuation'||e.eventType==='tool_call_end');
  if(last?.eventType==='output_continuation')return last.message;
  return finished.size?`已结束 ${finished.size} 次工具调用，等待模型回复…`:'正在思考…';
}

function activityKey(e) {
  // Runtime adapters may report the same call through both the native and compatibility streams.
  return JSON.stringify([e.runId, e.payload?.callId || e.payload?.toolName || e.id || e.seq]);
}

function renderActivityLine(toolEvents, modelsByRun) {
  if (!toolEvents.length) return '';
  // `detail.events` arrives newest-first (ORDER BY seq DESC); sort ascending so output accumulates in
  // arrival order instead of being reversed.
  const ordered = toolEvents.slice().sort((a, b) => (a.seq || 0) - (b.seq || 0));
  // Group tool start/output/end by callId so each activity row can show accumulated streaming output.
  const byCall = new Map();
  const order = [];
  for (const e of ordered) {
    const callId = activityKey(e);
    if (!byCall.has(callId)) { byCall.set(callId, { start: null, end: null, output: '', denied: false }); order.push(callId); }
    const rec = byCall.get(callId);
    if (e.eventType === 'tool_call_start' && (!rec.start || e.payload?.input)) rec.start = e;
    else if (e.eventType === 'tool_call_end') rec.end = e;
    else if (e.eventType === 'tool_call_denied') rec.denied = true;
    else if (e.eventType === 'tool_output' && e.payload && typeof e.payload.chunk === 'string') {
      // Chunks may be incremental deltas OR cumulative snapshots depending on engine/tool.
      // Handle both: if the incoming chunk starts with what we have, it's a cumulative snapshot
      // (keep the longer one); otherwise append it as an incremental delta.
      const chunk = String(e.payload.chunk);
      if (!chunk) continue;
      if (chunk.startsWith(rec.output)) rec.output = chunk;
      else if (rec.output.startsWith(chunk)) { /* out-of-order/duplicate snapshot; keep longer */ }
      else rec.output += chunk;
    }
  }
  const calls = [...byCall.values()].filter(r => r.start).length || byCall.size;
  const denied = [...byCall.values()].filter(r => r.denied).length;
  const parts = [calls ? `调用 ${calls} 次受控工具` : `${toolEvents.length} 条执行记录`];
  if (denied) parts.push(`拦截 ${denied} 次`);
  const rows = order.map(callId => {
    const rec = byCall.get(callId);
    const ev = rec.end || rec.start;
    if (!ev) return '';
    const file = rec.start?.payload?.input?.path;
    const label = (rec.start ? (rec.start.message || '受控工具') : ev.message) + (typeof file === 'string' ? ' · ' + file : '');
    const status = rec.denied ? '被拦截' : rec.end ? (rec.end.payload && rec.end.payload.ok === false ? '失败' : '完成') : '执行中';
    const out = rec.output ? `<pre class="activity-output mono selectable">${esc(rec.output)}</pre>` : '';
    return `<div class="activity-item"><span class="mono">${esc(new Date(ev.createdAt).toTimeString().slice(0, 8))}</span><span>${esc(getCharacter(ev.actor,modelsByRun?.get(ev.runId)).name)}</span><span class="activity-label selectable">${esc(label)}</span><span class="activity-state ${rec.denied ? 'denied' : rec.end ? 'done' : 'running'}">${esc(status)}</span>${out}</div>`;
  }).join('');
  return `<details class="activity-line" ${rows && [...byCall.values()].some(r => !r.end) ? 'open' : ''}>
    <summary>${esc(parts.join('，'))}${icon('chevron-right')}</summary>
    <div class="activity-list">${rows}</div>
  </details>`;
}

function renderChangesLine(changesets) {
  if (!changesets.length) return '';
  const pending = changesets.filter(c => c.status === 'pending' || c.status === 'conflict').length;
  const stMap = { pending: '待批准', applied: '已写入', conflict: '冲突', rejected: '已驳回', cancelled: '已撤销' };
  return `<details class="activity-line">
    <summary>提议修改 ${changesets.length} 个文件${pending ? `，${pending} 份待审` : ''}${icon('chevron-right')}</summary>
    <div class="activity-list">${changesets.map(c =>
      `<button class="activity-file" data-action="inspect-diff" data-id="${esc(c.id)}">${icon('file')}<code>${esc(c.relativePath)}</code><span class="file-state ${esc(c.status)}">${esc(stMap[c.status] || c.status)}</span></button>`
    ).join('')}</div>
  </details>`;
}

function diffStat(unifiedDiff) {
  let add = 0;
  let del = 0;
  for (const line of unifiedDiff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) add += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) del += 1;
  }
  return { add, del };
}

function renderCommandsLine(commandApprovals, sessionId) {
  const list = (commandApprovals || []).filter(c => c.status !== 'pending');
  if (!list.length) return '';
  const stMap = {
    approved: ['已批准', 'blue'],
    running: ['执行中', 'blue'],
    completed: ['exit 0', 'mint'],
    failed: ['失败', 'red'],
    rejected: ['已拒绝', 'amber'],
    cancelled: ['已取消', ''],
  };
  const canRetry = c => Boolean(sessionId) && (c.status === 'failed' || (c.status === 'completed' && typeof c.exitCode === 'number' && c.exitCode !== 0) || c.status === 'cancelled');
  return `<div class="stack-sm">${list.map(c => {
    const [sl, tone] = stMap[c.status] || [c.status, ''];
    const exitLabel = c.status === 'failed' && typeof c.exitCode === 'number' ? `exit ${c.exitCode}` : sl;
    const outputText = (c.outputPreview || '').trim() || '(无输出)';
    const failedReason = c.status === 'failed'
      ? `<div class="cmd-fail-reason">${icon('alert')} 失败${typeof c.exitCode === 'number' ? `（exit ${c.exitCode}）` : ''}${c.outputPreview ? '' : ' · 无输出'}${c.reason ? ` · ${esc(c.reason)}` : ''}</div>`
      : '';
    const retry = canRetry(c)
      ? `<div class="cmd-actions"><button type="button" class="btn tiny" data-action="retry-command" data-id="${esc(sessionId)}" data-command="${esc(c.command)}">${icon('refresh')}重试</button></div>`
      : '';
    return `<details class="cmd-log-card">
      <summary><span>${icon('terminal')} <code>$ ${esc(c.command)}</code></span>${badge(exitLabel, tone)}</summary>
      <div class="small muted mono" style="margin-top:4px">cwd: ${esc(c.cwdRelative || '.')}${c.reason ? ` · ${esc(c.reason)}` : ''}</div>
      ${failedReason}
      <pre class="selectable">${esc(outputText)}</pre>
      ${retry}
    </details>`;
  }).join('')}</div>`;
}

function renderApprovalCard(detail) {
  if (!detail) return '';
  const option = (key, label, action, id, tone = '') =>
    `<button type="button" class="approval-option ${tone}" data-action="${action}" data-id="${esc(id)}" data-key="${key}"><kbd>${key}</kbd><span>${esc(label)}</span></button>`;
  const pendingCmds = (detail.commandApprovals || []).filter(c => c.status === 'pending');
  const cmd = pendingCmds[0];
  if (cmd) {
    const actor = getCharacter(cmd.roleId).name;
    const codex = cmd.reason?.startsWith('Codex ·');
    const onceOnly=codex||!!detail.session?.parentSessionId;
    const patch = codex && cmd.reason.includes('隔离目录');
    return `<section class="approval-card" data-approval>
      <div class="approval-head">
        <strong>允许 ${esc(actor)} ${patch ? '修改隔离目录中的文件' : '执行这条命令'}吗？</strong>
        ${pendingCmds.length > 1 ? `<span class="approval-count">1 / ${pendingCmds.length}</span>` : ''}
      </div>
      <div class="approval-sub">${codex ? '仅授权本次请求' : '受控命令执行 · 仅在授权工作区内运行 · 已脱敏隐藏 API Key'}${cmd.reason ? ` · ${esc(cmd.reason)}` : ''}</div>
      <pre class="approval-code selectable">${patch ? '' : '$ '}${esc(cmd.command)}\n<span class="muted">cwd: ${esc(cmd.cwdRelative || '.')}</span></pre>
      <div class="approval-options">
        ${option(1, '允许一次', 'approve-command-once', cmd.id)}
        ${onceOnly ? '' : option(2, '本轮允许相同命令', 'approve-command-session', cmd.id)}
        ${option(3, '拒绝', 'reject-command', cmd.id, 'danger')}
        ${option(4, '拒绝并说明原因', 'reject-command-reason', cmd.id, 'danger')}
      </div>
    </section>`;
  }
  const handoff = detail.handoffs.find(h => h.status === 'pending' || h.status === 'questioned');
  if (handoff) {
    const from = getCharacter(handoff.fromRoleId,detail.subtasks.find(t=>t.id===handoff.fromSubtaskId)?.modelId).name;
    const to = getCharacter(handoff.toRoleId,detail.subtasks.find(t=>t.id===handoff.toSubtaskId)?.modelId).name;
    return `<section class="approval-card" data-approval>
      <div class="approval-head"><strong>让 ${esc(to)} 接手 ${esc(from)} 的交接单？</strong></div>
      <div class="approval-sub">结构化交接 · ${esc(handoff.goal || '')}</div>
      <pre class="approval-code selectable">${esc(handoff.artifactSummary)}</pre>
      ${handoff.openQuestions.length ? `<ul>${handoff.openQuestions.map(question => `<li>${esc(question)}</li>`).join('')}</ul>` : ''}
      <div class="approval-options">
        ${option(1, '接手并继续', 'accept-handoff', handoff.id)}
        ${option(2, '提出交接问题', 'return-handoff', handoff.id)}
      </div>
    </section>`;
  }
  const pending = detail.changesets.filter(c => c.status === 'pending' || c.status === 'conflict');
  const chg = pending[0];
  if (!chg) return '';
  const { add, del } = diffStat(chg.unifiedDiff);
  const author = getCharacter(chg.roleId).name;
  const isConflict = chg.status === 'conflict';
  return `<section class="approval-card ${isConflict ? 'conflict' : ''}" data-approval>
    <div class="approval-head">
      <strong>${isConflict ? '磁盘文件已被外部修改，怎么处理？' : '是否批准写入这个文件？'}</strong>
      ${pending.length > 1 ? `<span class="approval-count">1 / ${pending.length}</span>` : ''}
    </div>
    <div class="approval-sub">文件变更提案 · 由 ${esc(author)} 生成 · 批准前不会写入磁盘</div>
    <pre class="approval-code selectable">${esc(chg.relativePath)}\n${add || del ? `<span class="diff-line-add">+${add}</span> <span class="diff-line-del">−${del}</span>` : '内容与磁盘一致'}  base ${esc(chg.baseHash.slice(0, 8))}</pre>
    <div class="approval-options">
      ${isConflict ? option(1, '按磁盘最新内容重建提案', 'rebase-change', chg.id) : option(1, '批准并写入磁盘', 'approve-change', chg.id)}
      ${option(2, '先在侧栏查看完整 Diff', 'inspect-diff', chg.id)}
      ${option(3, '驳回这份提案', 'reject-change', chg.id, 'danger')}
    </div>
  </section>`;
}

function interruptedDesk(detail) {
  const { session, events, runs, subtasks } = detail;
  if (session.mode === 'solo' || session.status !== 'needs_check' || session.archivedAt || session.deletedAt) return null;
  const run = runs.find(r=>r.subtaskId);
  const desk = subtasks.find(s => s.id === run?.subtaskId);
  if (!desk?.outputText?.trim() || !['paused', 'failed'].includes(desk.status)
    || !['pi', 'vercel'].includes(engineKind(desk.engine))) return null;
  return events.some(e => e.runId === run.id && e.eventType === 'run_incomplete'
    && (e.payload?.reason === 'length' || e.payload?.outcome?.reason === 'length')) ? desk : null;
}

// Stage markers come only from the coordinator. Never collapse a user's words,
// a normal reply, or another round's outstanding request based on message text.
function leadMessageStages(messages,team){
  const labels={draft:'拟议分工',contact:'成员回信',dispatch:'派发回执',attention:'有事项待核对',summary:'交付汇总'};
  const past={draft:'分工草案',contact:'开工前的回信',dispatch:'派发记录',attention:'当时的待办',summary:'上次汇总'};
  const result=new Map(), rounds=new Map();
  for(let i=messages.length-1;i>=0;i--){
    const m=messages[i], note=m.leadNote;
    if(m.role!=='assistant'||!note?.round||!Object.hasOwn(labels,note.stage))continue;
    const {round,stage}=note;
    const later=rounds.get(round)||new Set();
    const active=team?.id===round;
    const delivered=later.has('summary')||active&&team.phase==='complete'&&!team.stale;
    const sent=delivered||later.has('dispatch')||active&&['executing','summarizing'].includes(team.phase);
    const historical=stage==='summary'?later.has('summary')||active&&team.stale:
      stage==='attention'?delivered||active&&team.phase==='summarizing':
      stage==='dispatch'?delivered:sent||later.has('draft')||later.has(stage);
    result.set(m.id,{label:(historical?past:labels)[stage],historical:!!historical});
    later.add(stage);
    rounds.set(round,later);
  }
  return result;
}

function renderChatShell(detail, rawCharId = 'opus', isDeskBypass = false) {
  const charId = normalizeCharId(rawCharId);
  const ws = detail ? detail.workspace : ui.workspaces.find(w => w.id === displayedWorkspaceId());
  const prof = draftProfile();
  const isRunning = detail?.session.status === 'running';
  const role = getCharacter(charId,detail?.session.modelId||prof.modelId);

  if (!detail && isDeskBypass && inWorkbench()) {
    return `<div class="chat-shell">${renderDirectHeader(null,charId)}
      <div class="wb-direct-start"><h2>给 ${esc(role.name)} 分配任务</h2>
      <p>${ws ? esc(ws.displayName) : '未绑定目录'} · 工位直连</p></div>
      ${renderChatDock({isNew:true, ws, prof, isRunning:false, charId, isDeskBypass:true})}</div>`;
  }
  if (!detail) {
    const team=ui.composeMode!=='solo';
    const recent=ui.sessions.filter(s=>!s.archivedAt&&!s.deletedAt&&s.origin!=='room'&&s.mode==='solo'&&!s.parentSessionId&&s.origin!=='desk').slice(0,3);
    const heroArt=avatarUrlFor(role.id,'idle',prof.modelId);
    return `<div class="chat-shell is-empty work-home">
      <div class="work-start">
        <header class="sky-hero">
          <div class="sky-greeting">
            <div class="sky-byline">${icon('spark')} ${team?'TEAM WORKSPACE':'PERSONAL AGENT'}</div>
            <h1>${team?'这次团队要完成什么？':'今天想完成什么？'}</h1>
            <button type="button" data-action="nav" data-id="roles" class="sky-role"><strong>${esc(role.name)}</strong><i></i>${team?'主控 · 先讨论分工':'个人助手'}${icon('chevron-right')}</button>
          </div>
          <button type="button" class="sky-art" data-action="nav" data-id="roles" aria-label="切换角色形象" title="更换角色形象">
            <img src="${esc(heroArt)}" alt="${esc(role.name)}"></button>
          <i class="sky-star"></i><i class="sky-star"></i><i class="sky-star"></i>
        </header>
        ${team?`<div class="work-mode">
          <button data-action="compose-mode" data-id="auto" aria-pressed="${ui.composeMode==='auto'}">主控安排</button>
          <button data-action="compose-mode" data-id="manual" aria-pressed="${ui.composeMode==='manual'}">手动分派</button>
          <small>${ui.composeMode==='auto'?'直接说目标、岗位或模型，主控会和你核对':'先写目标，再为各工位派发任务'}</small>
        </div>`:''}
        ${prof.provider==='demo'?btn('连接引擎','open-provider',{className:'accent'}):''}
        ${renderChatDock({isNew:true,ws,prof,isRunning:false,charId,isDeskBypass,centered:true})}
        ${team&&ui.composeMode==='auto'?leadOptions():''}
        <div class="work-shortcuts">
          <button data-action="compose-mode" data-id="${team?'solo':'auto'}">${icon(team?'compose':'users')}${team?'单独处理':'分工协作'}${icon('chevron-right')}</button>
          <button data-action="open-workspace">${icon('folder')}打开项目${icon('chevron-right')}</button>
          <button data-action="work-tools">${icon('plug')}工具与技能${icon('chevron-right')}</button>
        </div>
        ${!team?`<div class="sky-lower"><section class="sky-board"><h3>${icon('activity')}会话动态</h3><div class="flight-meters">${flightMeters(flightData(ui.sessions))}</div></section>`:''}
        ${!team&&recent.length?`<section class="work-recent"><h3>最近任务</h3>${recent.map(s=>`<button data-action="resume-recent" data-id="${esc(s.id)}">
          ${avatar(s.leadRoleId,'avatar',s.modelId)}<span>${esc(s.title)}</span><small>${esc(workStatus(s,s))}</small>${icon('chevron-right')}</button>`).join('')}</section>`:''}
        ${!team?'</div>':''}
      </div></div>`;
  }

  const { session, messages, subtasks, changesets, events, runs } = detail;
  const team=detail.team&&!session.archivedAt&&!session.deletedAt?detail.team:null;
  const leadBusy=team&&!['complete','cancelled'].includes(team.phase);
  if(team&&inWorkbench()&&team.phase!=='complete'){
    return `<div class="plan-work lead-work" data-id="${esc(session.id)}"><section>${leadProgress(detail)}</section></div>`;
  }
  const latestRun = runs[0];
  const runEvents = events.filter(event => event.runId === latestRun?.id);
  const toolEvents = runEvents.filter(e => e.eventType.startsWith('tool_') || e.eventType.startsWith('changeset_'));

  if(session.status==='planned'&&session.mode==='auto'&&!session.archivedAt&&!session.deletedAt){
    return `<div class="plan-work" data-id="${esc(session.id)}"><section>
      <h2>安排分工</h2><p>${esc(session.prompt)}</p>
      ${renderInlinePlanCard(session,subtasks)}</section></div>`;
  }
  const selected = inWorkbench() && focusStep(detail);
  if (selected && !session.archivedAt && !session.deletedAt && session.status !== 'planned') {
    return renderWorkRecord(detail, selected, renderSessionNote(detail));
  }
  const displayMessages = messages && messages.length > 0
    ? messages
    : [
        { id: 'legacy-u', role: 'user', actor: 'user', content: session.prompt, engine: null, createdAt: session.createdAt },
        ...(session.outputText
          ? [{ id: 'legacy-a', role: 'assistant', actor: session.leadRoleId, content: session.outputText, engine: session.engine, createdAt: session.updatedAt }]
          : []),
      ];

  // Render split Markdown as a single document while preserving separate runs in the ledger.
  const bubbles = [];
  const desksByRun = new Map(runs.map(r => [r.id, r.subtaskId]));
  const modelsByRun = new Map(runs.map(r => [r.id,r.modelId]));
  for (const message of displayMessages) {
    const previous = bubbles.at(-1);
    const desk = desksByRun.get(message.runId);
    if (desk && message.role === 'assistant' && previous?.role === 'assistant'
      && desk === desksByRun.get(previous.runId) && previous.actor === message.actor) {
      bubbles[bubbles.length - 1] = { ...message, content: previous.content + message.content };
    } else bubbles.push(message);
  }
  const lastAssistantIdx = isRunning ? -1 : bubbles.findLastIndex(m => m.role === 'assistant' && m.runId === latestRun?.id);
  const inAssistant = stage() === 'personal' && !session.archivedAt && !session.deletedAt;
  const showDeskSummary = inAssistant && subtasks.length && session.status !== 'planned';
  const activity = showDeskSummary && latestRun?.subtaskId ? '' : renderActivityLine(toolEvents,modelsByRun);
  const leadId = normalizeCharId(session.leadRoleId);
  const stages=leadMessageStages(bubbles,detail.team);
  let previousActor = null;
  const rows=bubbles.map(m=>{
    if(m.role==='user'){
      previousActor=null;
      const minutes=session.mode==='manual' && session.title.startsWith('会议分工') && m.content.startsWith('会议决议：');
      const content=minutes?m.content.split('\n').map(line=>{
        const item=line.trim().match(/^ACTION\|([^|]+)\|([^|]+)\|(.+)$/);
        if(!item)return line.replaceAll('**','').replaceAll('`','');
        const worker=sessionToolsFor(session)?.dispatches?.rows?.find(t=>t.roleId===item[1]);
        return '会议任务 · '+getCharacter(item[1],worker?.modelId).name+' · '+item[2]+'\n验收标准 · '+item[3];
      }).join('\n'):m.content;
      return {id:m.id,user:true,content};
    }
    const task=showDeskSummary && subtasks.find(s=>s.id===desksByRun.get(m.runId));
    if(task){
      const summary=m.content.replace(/[#*_`]/g,'').trim();
      return {id:m.id,step:task.id,session:session.id,status:workStatus(task,session),image:avatarUrlFor(task.roleId,'avatar',task.modelId),
        name:getCharacter(task.roleId,task.modelId).name+' · '+stepLabel(task,session),content:summary.slice(0,170)+(summary.length>170?'…':'')};
    }
    const messageModel=modelsByRun.get(m.runId)||session.modelId;
    const actor=getCharacter(m.actor===session.leadRoleId&&messageModel===session.modelId?session.displayRoleId||m.actor:m.actor,messageModel);
    const note=stages.get(m.id);
    const showMeta=!!note||previousActor!==actor.id && (actor.id!==leadId || previousActor===null);
    previousActor=note?null:actor.id;
    const own=sessionToolsFor(session)?.ownTask;
    const delivered=own?.landedCommitOid && m.runId===own.delivery?.runId;
    const content=delivered?m.content+'\n\n**合流回执** · '+(own.verificationExitCode===0?'已通过宿主验证并合入':'已合入，未执行验证命令')+'（`'+own.landedCommitOid.slice(0,7)+'`）':m.content;
    return {id:m.id,content:readableParagraphs(content),...note,...(showMeta?{name:actor.name,image:avatarUrlFor(actor.id,'happy',messageModel),time:clockTime(m.createdAt)}:{})};
  });
  if(activity)rows.splice(lastAssistantIdx<0?rows.length:lastAssistantIdx,0,{id:'activity-'+latestRun?.id,activity,content:''});
  const liveRole=getCharacter(session.displayRoleId||latestRun?.roleId||session.leadRoleId,latestRun?.modelId||session.modelId);
  ui.conversation={id:session.id,rows,markdown:renderMarkdown,text:visibleStream(ui.streamingText),
    live:isRunning&&!['planning','checking'].includes(team?.phase)?{name:liveRole.name,image:avatarUrlFor(liveRole.id,'thinking',latestRun?.modelId||session.modelId),status:liveStatusText(detail),
      delegated:Boolean(showDeskSummary && latestRun?.subtaskId)}:null};

  const workedMs = latestRun?.endedAt ? Date.parse(latestRun.endedAt) - Date.parse(latestRun.startedAt) : 0;
  const statusNote = leadBusy?'':renderSessionNote(detail);
  const workedLine = !leadBusy && !isRunning && workedMs > 0
    ? `<button type="button" class="worked-line" data-action="rail" data-id="harness">${icon('activity')}<span>工作了 ${esc(formatDuration(workedMs))}</span>${icon('chevron-right')}</button>`
    : '';

  return `<div class="chat-shell">
    ${inWorkbench()&&session.parentSessionId?`<button class="wb-link" data-action="bench-task" data-id="${esc(session.parentSessionId)}">${icon('users')}<span>主控与全部分工</span>${esc(session.title)}${icon('chevron-right')}</button>`:''}
    ${inWorkbench()&&!team ? renderDirectHeader(session,session.displayRoleId||charId) : isDeskBypass || session.origin === 'desk' ? renderPresenceHeader({ charId: session.displayRoleId||session.leadRoleId, detail, isDeskBypass: true }) : ''}

    ${inAssistant && !team && (showDeskSummary || sessionToolsFor(session)?.dispatches?.rows?.length)
      ? `<button class="wb-link" data-action="bench-task" data-id="${esc(session.id)}">${icon('users')}<span>在工作台查看分工</span>${esc(workStatus(session,session))}${icon('chevron-right')}</button>` : ''}
    <div id="chat-stream" data-id="${esc(session.id)}" class="chat-stream">
      <div class="chat-stream-inner">
        ${team&&inWorkbench()?leadProgress(detail):''}
        <div data-conversation style="display:contents"></div>
        ${session.mode === 'manual' && !isRunning ? `<form class="plan-card stack-sm" data-form="assign-work">
          <h3>分派给工位</h3>
          ${stationPicker(ui.deskDrafts.get('manual:'+session.id)||stationChoice(ui.desk),{scope:'manual:'+session.id})}
          ${sessionToolsFor(session)?.dispatches?.rows?.length ? `<select name="dependsOn" aria-label="前置任务"><option value="">无需等待其他工位</option>${sessionToolsFor(session).dispatches.rows.filter(t=>!t.isStep).map(t=>`<option value="${esc(t.taskId)}">等待 ${esc(getCharacter(t.displayRoleId||t.roleId,t.modelId).name)} · ${esc(t.title)}</option>`).join('')}</select>` : ''}
          ${session.workspaceId ? '<label><input type="checkbox" name="isolated"> 使用独立 Git 工作目录，验收后逐文件合入</label>' : ''}
          <div class="job-fields"><label>岗位<input name="jobTitle" maxlength="40" placeholder="例如 产品设计" data-job="${esc(session.id)}" value="${esc(ui.jobDrafts.get(session.id)?.jobTitle||'')}"></label>
          <label>工作内容<textarea required rows="2" name="title" data-job="${esc(session.id)}" placeholder="这个工位需要完成什么？">${esc(ui.jobDrafts.get(session.id)?.title||'')}</textarea></label></div><button type="submit" class="btn primary">分派并执行</button></form>` : ''}
        ${renderCommandsLine(detail.commandApprovals || [], session.id)}
        ${renderChangesLine(changesets)}
        ${inAssistant&&team?leadThread(detail):renderSessionToolLinks(session)}
        ${session.mode==='solo'?directiveLog(detail):''}
        ${session.parentSessionId&&session.status==='waiting'&&!runs.length?
          `<div class="lead-pending"><span>${esc(sessionToolsFor(session)?.ownTask?.waitingFor||'工位正在等待调度')}</span>
           ${['pending','revised'].includes([...events].filter(e=>e.eventType==='user_directive').sort((a,b)=>b.seq-a.seq)[0]?.payload.delivery)?
             btn('检查待发指令','edit-directives',{id:session.id,icon:'edit'}):''}</div>`:''}
        ${statusNote}
        ${workedLine}
      </div>
    </div>
    ${leadBusy?leadDock(detail):
      renderChatDock({ isNew: false, ws, prof, isRunning, session, detail, charId: session.leadRoleId, isDeskBypass })}
  </div>`;
}

function renderDeskChat() {
  const deskRole = normalizeCharId(ui.desk);
  const deskSession = ui.sessions.find(t => normalizeCharId(t.leadRoleId) === deskRole && t.origin === 'desk');
  if (deskSession && ui.activeDetail?.session.id === deskSession.id) {
    return renderChatShell(ui.activeDetail, deskRole, true);
  }
  return renderChatShell(null, deskRole, true);
}

function gaugeReading(stats,key) {
  const ctx=key==='ctx';
  const value=ctx?stats.pct:stats.tokenPct;
  const usage=ctx?stats.contextTokens:stats.runTokens;
  const limit=ctx?stats.limit:stats.tokenBudget;
  const label=ctx?'上下文':'预算已用';
  const estimate=ctx&&!stats.contextReported;
  const pending=ctx&&stats.contextPending;
  const amount=value===0&&usage>0?(usage*100/limit<0.1?'<0.1%':'<1%'):`${value}%`;
  const text=pending?'待更新':value==null?'不限':(estimate?'约 ':'')+amount;
  const tip=pending?'压缩后等待新数据':`${ctx?'上下文':'本轮已用'} · ${estimate?'估算 ':''}${usage.toLocaleString()}${limit?' / '+limit.toLocaleString():''} tokens`;
  return {value:Math.min(100,Math.max(0,value||0)),label:value==null?'本轮预算':label,text,tip};
}
function orbitGauge(stats,key) {
  const g=gaugeReading(stats,key);
  return `<span data-gauge="${key}" title="${esc(g.tip)}" class="orbit-gauge ${g.value===0?'empty':g.value>=80?'warn':''}">
    <svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="16"/><circle class="orbit-fill" cx="20" cy="20" r="16" pathLength="100" stroke-dasharray="100" style="stroke-dashoffset:${100-g.value}"/></svg>
    <span>${g.label}<strong>${esc(g.text)}</strong></span></span>`;
}
function renderTelemetryStrip(detail, isRunning) {
  const stats=computeContextStats(detail);
  const speed=stats.tps?`${isRunning?'≈':''}${stats.tps} tok/s`:'—';
  return `<div class="telemetry-strip" aria-label="实时运行指标">
    <button type="button" class="orbit-strip" data-action="rail" data-id="harness" aria-expanded="${ui.inspectorOpen&&ui.inspectorTab==='harness'}">
      ${orbitGauge(stats,'ctx')}${orbitGauge(stats,'budget')}
      <span class="orbit-rate" title="生成中按输出字符估算，结束后显示最近一轮记录">${icon('zap')}<span id="live-tps-value">${speed}</span></span>
      <span class="orbit-cache">${icon('db')}缓存 ${stats.cachePct===null?'—':stats.cachePct+'%'}</span>${icon('chevron-right')}
    </button></div>`;
}

const stationCache=new Map(), stationRequests=new Map(), stationErrors=new Map();
function stationServices(){
  const rows=Object.fromEntries(Object.entries(ui.providers.services||{}).filter(([,s])=>s&&s.provider!=='demo'));
  for(const [id,s] of Object.entries(ui.providers.localStations||{})){
    // Native login and gateway catalogs are different routes, even on the same CLI.
    if(!Object.values(rows).some(saved=>saved.engine===s.engine && (saved.baseUrl||'')===(s.baseUrl||'')))rows[id]=s;
  }
  // Keep each CLI's native and gateway tabs next to one another.
  const groups=new Map();
  for(const row of Object.entries(rows)){
    const key=engineGroup(row[1].engine);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(row);
  }
  return Object.fromEntries([...groups.values()].flat());
}
function stationLabel(id,svc=stationServices()[id]){
  if(!svc)return '未连接';
  const entries=Object.entries(stationServices());
  const base=engineGroup(svc.engine)==='builtin'?'内置引擎':svc.engine==='acp:custom'&&ui.customAcp?.label?ui.customAcp.label.replace(/magpie/ig,'本地网关'):engineLabel(svc.engine);
  const peers=entries.filter(([,s])=>engineGroup(s.engine)===engineGroup(svc.engine));
  if(svc.engine.startsWith('acp:') && (peers.length>1 || svc.engine==='acp:claude')){
    const name=s=>s.id?.startsWith('@local/')?'本机登录':s.id==='@gateway/claude'?'本地网关':
      s.name?.replace(/magpie/ig,'本地网关').replace(/^Claude Code\s*·\s*/i,'').replace(/\s*·\s*Anthropic$/i,'')||(s.baseUrl?'网关':'本机登录');
    const label=name(svc),matching=peers.filter(([,s])=>name(s)===label);
    return base+' · '+label+(matching.length>1?' '+(matching.findIndex(([k])=>k===id)+1):'');
  }
  if(peers.length<=1)return base;
  const mode=modeName(svc.engine)||'连接';
  const siblings=peers.filter(([,s])=>modeName(s.engine)===modeName(svc.engine));
  return base+' · '+mode+(siblings.length>1?' '+(siblings.findIndex(([k])=>k===id)+1):'');
}
function stationRows(id,s=stationServices()[id]){
  if(!s)return [];
  const map=new Map(),key=endpointKey(id,s), live=stationCache.get(key);
  const add=(modelId,entry={})=>{
    if(!modelId||map.has(modelId))return;
    const name=String(entry.name||modelId).replace(/\bmagpie\b\s*[·:/-]?\s*/ig,'').trim()||modelId;
    map.set(modelId,{...entry,name,modelId,serviceId:id,provider:s.provider,engine:s.engine,
      context:entry.context||s.models?.[modelId]?.contextWindow,serviceName:stationLabel(id,s),
      active:id===ui.providers.activeService&&modelId===s.modelId});
  };
  for(const row of live||[])add(row.id,row);
  if(!live || s.engine!=='acp:codex'){
    add(s.modelId);
    for(const mid of Object.keys(s.models||{}))add(mid);
  }
  const rank=r=>r.active?0:r.isDefault?1:Object.hasOwn(s.models||{},r.modelId)?2:3;
  return [...map.values()].sort((a,b)=>rank(a)-rank(b));
}
function displayPrefs(id){
  return ui.appPrefs?.modelDisplay?.[id]||{priority:[],hidden:[],onlyPriority:false};
}
function visibleStationRows(id,svc){
  const prefs=displayPrefs(id),hidden=new Set(prefs.hidden);
  const order=new Map(prefs.priority.map((mid,i)=>[mid,i]));
  return stationRows(id,svc).filter(row=>!hidden.has(row.modelId)&&(!prefs.onlyPriority||order.has(row.modelId)))
    .map(row=>({...row,pinned:order.has(row.modelId)}))
    .sort((a,b)=>(order.get(a.modelId)??Infinity)-(order.get(b.modelId)??Infinity));
}
function loadStation(id,force=false){
  const station=stationServices()[id];
  if(!station)return Promise.resolve([]);
  const key=endpointKey(id,station);
  if(stationRequests.has(key))return stationRequests.get(key);
  if(!force && stationCache.has(key))return Promise.resolve(stationCache.get(key));
  stationErrors.delete(key);
  const request=rpc('station.models',{serviceId:id}).then(rows=>{
    if(!Array.isArray(rows)||!rows.length)throw new Error('未返回型号');
    stationCache.set(key,rows);
    return rows;
  }).catch(err=>{
    const issue=station.engine==='acp:claude'&&station.baseUrl
      ? '网关型号读取失败'+(String(err?.message||'').match(/HTTP \d{3}/)?.[0]?'（'+err.message.match(/HTTP \d{3}/)[0]+'）':'')+'。请检查 Messages 地址和该连接的密钥，或在设置中手动添加。'
      :station.engine?.startsWith('acp:')?'未获取到桥接型号，请检查本机登录或在引擎配置中手填。':'获取失败，已保留原有型号。请检查工位连接后重试。';
    stationErrors.set(key,issue);
    return [];
  }).finally(()=>stationRequests.delete(key));
  stationRequests.set(key,request);
  return request;
}
function stationChoice(roleId,serviceId,modelId,allowDefault=false) {
  const services=stationServices();
  let sid=serviceId;
  if(sid==null && !allowDefault)sid=services[ui.providers.activeService]?ui.providers.activeService:Object.keys(services)[0]||'';
  const svc=services[sid];
  const shown=svc&&serviceId==null?visibleStationRows(sid,svc):[];
  const mid=modelId??(shown.length && (shown[0].pinned||!shown.some(m=>m.modelId===svc.modelId))?shown[0].modelId:svc?.modelId)??'';
  const family=cardFamily(mid);
  return {serviceId:sid||'',modelId:mid,roleId:family||normalizeCharId(roleId||'opus')};
}
function stationPicker(choice,{allowDefault=false,locked=false,scope='',fixedRole=''}={}){
  const {serviceId,modelId,roleId}=choice;
  const svc=stationServices()[serviceId];
  const family=cardFamily(modelId), ch=getCharacter(roleId,modelId);
  const follow=fixedRole?'跟随全局默认':'跟随成员配置';
  const caption=locked?'只读工位':!serviceId && allowDefault?follow:stationLabel(serviceId,svc);
  const model=modelId || (svc?'CLI 默认型号':allowDefault?(fixedRole?'使用默认型号':'使用成员默认型号'):'选择工位与模型');
  const roleField=!fixedRole&&!locked&&!family?`<label class="station-alias">成员<select data-station-role>${allCharacters().map(c=>`<option value="${esc(c.id)}" ${ch.id===c.id?'selected':''}>${esc(c.name)}</option>`).join('')}</select></label>`:'';
  return `<div class="station-picker" data-route-picker data-fixed-role="${esc(fixedRole)}" data-choice="${esc(JSON.stringify(choice))}" data-default="${allowDefault?'1':''}" data-scope="${esc(scope)}">
    <button type="button" class="station-current" data-pick-station aria-expanded="false" ${locked?'disabled':''}>
      <img src="${esc(avatarUrlFor(ch.id,'avatar',modelId))}" alt="${esc(ch.name)}">
      <span><strong>${esc(ch.name)}</strong><small>${esc(caption)}</small><code title="${esc(model)}">${esc(model)}</code></span>${locked?'':icon('chevron')}
    </button>${roleField}
    <div class="station-menu" hidden></div>
  </div>`;
}
function readStation(root){
  const picker=root.querySelector('[data-route-picker]');
  const choice=JSON.parse(picker.dataset.choice);
  const s=stationServices()[choice.serviceId];
  if(!choice.serviceId && picker.dataset.default!=='1' && !picker.querySelector('[data-pick-station]').disabled && Object.keys(stationServices()).length)throw new Error('请选择工位和型号');
  if(choice.serviceId && !s && !picker.querySelector('[data-pick-station]').disabled)throw new Error('工位已移除，请重新选择');
  if(s?.engine==='acp:claude' && s.baseUrl && (!choice.modelId||choice.modelId==='default'))throw new Error('请为 Claude Code 网关选择具体型号');
  if(s && !picker.querySelector('[data-pick-station]').disabled && choice.modelId && !stationRows(choice.serviceId,s).some(m=>m.modelId===choice.modelId))
    throw new Error('所选型号不在这个工位的列表中，请重新选择');
  return choice;
}
function updateStation(picker,choice){
  const scope=picker.dataset.scope;
  if(scope.startsWith('step:'))ui.deskDrafts.set(scope.slice(5),choice);
  if(scope.startsWith('manual:'))ui.deskDrafts.set(scope,choice);
  const form=picker.closest('form');
  picker.outerHTML=stationPicker(choice,{scope,fixedRole:picker.dataset.fixedRole,allowDefault:picker.dataset.default==='1'});
  if(form?.dataset.form==='approve-plan'){
    const ids=Array.from(form.querySelectorAll('[data-route-picker]'),p=>JSON.parse(p.dataset.choice).modelId);
    form.querySelector('.desk-plan-note').textContent=planModelNote(ids);
    if(inWorkbench())RoomWorkbench.mount($('.side-scroll'),sidebarData(workbenchGroups()),icons);
  }
}
function handMatches(item,query){
  const family=cardFamily(item.modelId);
  const name=family?getCharacter(family,item.modelId).name:'';
  return !query||[item.name,item.modelId,family,name].join(' ').toLowerCase().includes(query);
}
function handCard(item,inForm=false) {
  const id=item.modelId, family=cardFamily(id),ch=family?getCharacter(family,id):null;
  const slug=id.split('/').pop().replace(/:free$/i,'');
  const edition=cardSeries(id);
  const title=edition?edition[0].toUpperCase()+edition.slice(1):ch?.name||slug.split(/[-_.]/)[0];
  const number=slug.replace(/^(claude|gemini|deepseek|gpt|qwen|ernie|kimi|grok|glm|mimo|minimax)[-_.]?/i,'')
    .replace(/^(?:sonnet|opus|haiku|fable)[-_.]?/i,'').replace(/^(\d+)-(\d+)(?=-|$)/,'$1.$2')
    .replace(/-(astra|terra|sol|luna|hydrogen|neon|helium|argon)$/i,'');
  const imprint=family==='codex'&&/^gpt[-.]/i.test(slug)?'GPT '+number:
    !family&&slug.toLowerCase().startsWith(title.toLowerCase()+'-')?slug.slice(title.length+1):
    number && number!==title.toLowerCase()?number:slug;
  const mono=modelMonogram(id,slug);
  const color=({codex:163,gemini:215,opus:28,fable:11,deepseek:222,ernie:132,minimax:337,glm:254,qwen:270,kimi:198,mimo:350,grok:241})[family]||[239,201,150,25,312,273][mono.tone];
  const caps=[item.pinned?'优先':'',item.context?formatNum(item.context)+' 上下文':'',item.reasoning?'推理':'',item.image?'图像输入':'',item.isDefault?'工位默认':''].filter(Boolean);
  const info=[item.serviceName,id,...caps].join('  ·  ');
  const target=inForm?`data-station-model="${esc(id)}"`:`data-action="pick-fan-model" data-service="${esc(item.serviceId)}" data-model="${esc(id)}"`;
  const badge=ch?brandMark(cardBrands[family]?.[0]):'';
  return `<button type="button" class="hand-slot model-fan-card${item.active?' active':''}" ${target}
    data-info="${esc(info)}" aria-label="${esc(info)}" aria-pressed="${!!item.active}" style="--hue:${color}">
    <span class="hand-face">
      <span class="hand-corner">${item.pinned?'<span class="hand-star">★</span>':badge}<strong>${esc(title)}</strong></span>
      <span class="hand-rank">${esc(imprint)}</span>
      ${ch?`<img alt="" loading="lazy" class="hand-art" src="${esc(avatarUrlFor(family,'avatar',id))}">`:`<span class="hand-mono">${esc(mono.letter)}</span>`}
      <span class="hand-signals">${item.active?`<i class="hand-tick">${icon('check')}</i>`:''}${item.reasoning?'<i>推</i>':''}${item.image?'<i>图</i>':''}${item.context?`<i>${esc(formatNum(item.context))}</i>`:''}</span>
    </span></button>`;
}
function renderModelHand(rows,inForm=false,pending=false){
  if(pending||!rows.length)return `<div class="hand-empty">${pending?'正在读取工位型号…':'没有匹配的型号'}</div>`;
  const first=rows.find(row=>row.active)||rows[0];
  return `<div class="model-hand">
    <div class="model-fan-deck">${rows.map(m=>handCard(m,inForm)).join('')}</div>
    <div class="hand-info"><span data-hand-info>${esc(first.serviceName+'  ·  '+first.modelId)}</span><small>${rows.length} 个型号</small></div>
  </div>`;
}
function previewHand(e){
  const slot=e.target.closest?.('.hand-slot');
  if(!slot)return;
  const label=slot.closest('.model-hand').querySelector('[data-hand-info]');
  label.textContent=slot.dataset.info;
  label.title=slot.dataset.info;
}
document.addEventListener('pointerover',previewHand);
document.addEventListener('focusin',previewHand);
document.addEventListener('keydown',e=>{
  if(!e.key.startsWith('Arrow'))return;
  const slot=e.target.closest('.hand-slot');
  if(!slot)return;
  const deck=slot.parentElement,slots=[...deck.children];
  const width=getComputedStyle(deck).gridTemplateColumns.split(' ').length;
  const step={ArrowRight:1,ArrowLeft:-1,ArrowDown:width,ArrowUp:-width}[e.key];
  e.preventDefault();e.stopPropagation();
  slots[slots.indexOf(slot)+step]?.focus();
},true);
function stationResults(picker){
  const menu=picker.querySelector('.station-menu'), sid=menu.dataset.station;
  const svc=stationServices()[sid];if(!svc)return;
  const key=endpointKey(sid,svc),selected=JSON.parse(picker.dataset.choice);
  const q=menu.querySelector('input').value.toLowerCase().trim();
  const rows=visibleStationRows(sid,svc).filter(m=>handMatches(m,q)&&(!picker.dataset.fixedRole||!cardFamily(m.modelId)||cardFamily(m.modelId)===picker.dataset.fixedRole))
    .map(m=>({...m,active:sid===selected.serviceId&&m.modelId===selected.modelId}));
  const pending=stationRequests.has(key);
  menu.querySelector('[data-station-count]').textContent=stationErrors.get(key)||(pending&&rows.length?'正在更新型号…':
    !rows.length&&!q&&stationRows(sid,svc).length?'当前筛选下没有型号，可在设置 → 引擎配置 → 型号展示中调整。':'');
  menu.querySelector('[data-station-list]').innerHTML=renderModelHand(rows,true,pending);
}
function openStationMenu(picker,id,force=false){
  const menu=picker.querySelector('.station-menu'),current=JSON.parse(picker.dataset.choice);
  const services=stationServices();
  const sid=services[id]?id:services[current.serviceId]?current.serviceId:services[ui.providers.activeService]?ui.providers.activeService:Object.keys(services)[0];
  menu.hidden=false;
  picker.querySelector('[data-pick-station]').setAttribute('aria-expanded','true');
  menu.dataset.station=sid||'';
  menu.innerHTML=`<div class="station-tabs">${Object.entries(services).map(([id,s])=>`<button type="button" data-station-tab="${esc(id)}" aria-pressed="${sid===id}">${esc(stationLabel(id,s))}</button>`).join('')}</div>
    <div class="station-search"><input type="search" placeholder="搜索型号或角色…" aria-label="搜索工位型号"><button type="button" class="btn" data-station-sync>刷新</button></div>
    <small data-station-count></small><div data-station-list></div>
    ${services[sid]?.engine?.startsWith('acp:')&&!services[sid].baseUrl&&!services[sid].modelId?'<button type="button" class="station-default" data-native-default>使用此工位的 CLI 默认型号</button>':''}
    ${picker.dataset.default==='1'?'<button type="button" class="station-default" data-station-default>'+(picker.dataset.fixedRole?'跟随全局默认':'跟随成员配置')+'</button>':''}`;
  if(!sid){menu.querySelector('[data-station-count]').textContent='请先在设置中连接工位';return}
  const job=loadStation(sid,force);
  stationResults(picker);
  job.then(()=>{if(picker.isConnected&&!menu.hidden&&menu.dataset.station===sid){
    stationResults(picker);
    if(menu.contains(document.activeElement))menu.scrollIntoView({block:'nearest',behavior:'instant'});
  }});
  menu.querySelector('input').focus({preventScroll:true});
  menu.scrollIntoView({block:'nearest'});
}
document.addEventListener('click',e=>{
  const picker=e.target.closest('[data-route-picker]');
  document.querySelectorAll('.station-menu:not([hidden])').forEach(menu=>{
    if(menu.closest('[data-route-picker]')!==picker){
      menu.hidden=true;menu.parentNode.querySelector('[data-pick-station]').setAttribute('aria-expanded','false');
    }
  });
  if(!picker)return;
  const action=e.target.closest('button');if(!action)return;
  const menu=picker.querySelector('.station-menu');
  const choice=JSON.parse(picker.dataset.choice);
  if(action.hasAttribute('data-pick-station')){
    if(menu.hidden)openStationMenu(picker);
    else{menu.hidden=true;action.setAttribute('aria-expanded','false')}
  }else if(action.dataset.stationTab)openStationMenu(picker,action.dataset.stationTab);
  else if(action.hasAttribute('data-station-sync'))openStationMenu(picker,menu.dataset.station,true);
  else if(action.hasAttribute('data-native-default'))updateStation(picker,stationChoice(choice.roleId,menu.dataset.station,''));
  else if(action.hasAttribute('data-station-default'))updateStation(picker,stationChoice(choice.roleId,'','',true));
  else if(action.dataset.stationModel)updateStation(picker,stationChoice(choice.roleId,menu.dataset.station,action.dataset.stationModel));
});
document.addEventListener('input',e=>{if(e.target.matches('.station-search input'))stationResults(e.target.closest('[data-route-picker]'))});
document.addEventListener('keydown',e=>{
  if(e.target.matches('#model-fan-search')){
    if(e.key==='Enter'&&!e.isComposing){
      e.preventDefault();e.stopPropagation();
      e.target.closest('.model-fan-popover').querySelector('.hand-slot')?.click();
    }
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();ui.modelFanOpen=false;render()}
    return;
  }
  if(!e.target.matches('.station-search input')||e.isComposing)return;
  if(e.key==='Enter'||e.key==='Escape'){
    e.preventDefault();e.stopPropagation();
    const picker=e.target.closest('[data-route-picker]');
    picker.querySelector(e.key==='Enter'?'[data-station-model]':'[data-pick-station]')?.click();
  }
},true);
async function ensureFanModelsLoaded(force=false){
  const id=fanStation();
  if(!id)return;
  ui.fanEngine=id;
  ui.discoveringModels=true;
  render();
  await loadStation(id,force);
  if(ui.fanEngine===id){
    ui.discoveringModels=false;
    if(ui.modelFanOpen){
      const focus=document.activeElement?.id==='model-fan-search';
      render();
      if(focus)$('#model-fan-search')?.focus({preventScroll:true});
    }
  }
}

// ---- Input efficiency: @-file mentions, /-commands, attachments, history recall ----

const SLASH_COMMANDS = [
  { cmd: '/model', label: '切换本会话模型', hint: '打开模型卡组，按会话切换' },
  { cmd: '/permission', label: '切换权限模式', hint: '请求批准 / 帮我批准 / 全自动' },
  { cmd: '/clear', label: '清空输入框', hint: '仅清空草稿，不删会话' },
  { cmd: '/new', label: '新建会话', hint: '开始一段新对话' },
  { cmd: '/files', label: '刷新工作区文件', hint: '重新读取工作区文件用于 @ 引用' },
];

function slashCommands() { return SLASH_COMMANDS.slice(); }

/**
 * Pure: given the draft text and caret, return the active completion menu (mention or slash) or null.
 * ctx.files: workspace relative file paths available for @-mention.
 */
function computeCompletionMenu(text, caret, files) {
  const upto = text.slice(0, caret);
  // Slash command: only when the line starts with '/'.
  const lineStart = upto.lastIndexOf('\n') + 1;
  const beforeCaretLine = upto.slice(lineStart);
  const slashMatch = beforeCaretLine.match(/^\/([a-z]*)$/i);
  if (slashMatch) {
    const q = slashMatch[1].toLowerCase();
    const matches = slashCommands().filter(c => c.cmd.slice(1).toLowerCase().startsWith(q));
    return { kind: 'slash', query: '/' + q, start: lineStart, matches };
  }
  // @-mention: an '@token' immediately before the caret with no whitespace after '@'.
  const mentionMatch = upto.match(/(^|[\s])@([^\s@]*)$/);
  if (mentionMatch) {
    const q = mentionMatch[2].toLowerCase();
    const start = caret - mentionMatch[2].length - 1; // index of '@'
    const list = (files || []).filter(f => f.toLowerCase().includes(q)).slice(0, 12);
    return { kind: 'mention', query: '@' + mentionMatch[2], start, matches: list.map(f => ({ path: f })) };
  }
  return null;
}

/** Pure: apply a chosen completion item to (text, caret); returns { text, caret }. */
function applyCompletion(text, caret, menu, item) {
  if (!menu) return { text, caret };
  const before = text.slice(0, menu.start);
  const after = text.slice(caret);
  if (menu.kind === 'mention') {
    const insert = `@${item.path} `;
    return { text: before + insert + after, caret: before.length + insert.length };
  }
  // slash: replace the typed '/cmd' with the command + trailing space
  const insert = `${item.cmd} `;
  return { text: before + insert + after, caret: before.length + insert.length };
}

/** Pure: a one-line textual note describing staged attachments (images/files) appended to the message. */
function formatAttachmentNote(attachments) {
  if (!attachments || !attachments.length) return '';
  return attachments.map(a => `[附件: ${a.name || 'file'}${a.mimeType ? ' · ' + a.mimeType : ''}]`).join(' ');
}

function renderAttachmentChips(attachments) {
  if (!attachments || !attachments.length) return '';
  return `<div class="draft-attachments">${attachments.map((a, i) => {
    const isImg = (a.mimeType || '').startsWith('image/') && a.dataBase64;
    return `<span class="attach-chip" title="${esc(a.name || '')}">
      ${isImg ? `<img class="attach-thumb" src="data:${esc(a.mimeType)};base64,${esc(a.dataBase64)}" alt="">` : icon('file')}
      <span class="attach-name">${esc(a.name || 'file')}</span>
      <button type="button" class="attach-remove" data-action="remove-attachment" data-idx="${i}" aria-label="移除">${icon('close')}</button>
    </span>`;
  }).join('')}</div>`;
}

function renderCompletionMenu() {
  const menu = ui.completionMenu;
  if (!menu || !menu.matches || !menu.matches.length) return '';
  const items = menu.matches.map((m, i) => {
    const label = menu.kind === 'mention' ? m.path : m.cmd;
    const hint = menu.kind === 'mention' ? '引用工作区文件' : (m.label || '');
    return `<button type="button" class="completion-item ${i === (menu.index || 0) ? 'active' : ''}"
      data-action="pick-completion" data-idx="${i}">
      <span class="completion-label mono">${esc(label)}</span>
      <span class="completion-hint">${esc(hint)}</span>
    </button>`;
  }).join('');
  const head = menu.kind === 'mention' ? '引用文件（@）' : '命令（/）';
  return `<div class="completion-popover" role="listbox" aria-label="${head}">
    <div class="completion-head">${esc(head)} <span class="muted small">${esc(menu.query || '')}</span></div>
    <div class="completion-list">${items}</div>
  </div>`;
}

/** Lightweight: patch the completion popover in place without a full re-render (keeps caret/scroll). */
function syncCompletionMenuDOM() {
  const composer = document.querySelector('.chat-composer');
  if (!composer) return;
  let host = composer.querySelector('.completion-popover');
  const html = renderCompletionMenu();
  if (!html) { if (host) host.remove(); return; }
  if (!host) {
    host = document.createElement('div');
    composer.insertBefore(host, composer.querySelector('#draft'));
  }
  host.outerHTML = html;
}

/** Apply a picked completion item to the live draft textarea, or run a slash command. */
function applyCompletionPick(menu, item) {
  const el = $('#draft');
  const caret = el ? (el.selectionStart ?? ui.draft.length) : ui.draft.length;
  ui.completionMenu = null;
  if (menu.kind === 'slash') {
    // Execute the command; clear the typed prefix.
    const cleared = ui.draft.slice(0, menu.start);
    ui.draft = cleared;
    if (el) { el.value = cleared; }
    syncCompletionMenuDOM();
    void runSlashCommand(item.cmd).catch(err => toast(err instanceof Error ? err.message : String(err)));
    return;
  }
  const { text, caret: next } = applyCompletion(ui.draft, caret, menu, item);
  ui.draft = text;
  if (el) {
    el.value = text;
    el.focus();
    el.setSelectionRange(next, next);
    ui.draftCaret = next;
    autosizeDraft();
  }
  syncCompletionMenuDOM();
}

/** Run a slash command by name. */
async function runSlashCommand(cmd) {
  if (cmd === '/clear') { ui.draft = ''; ui.draftAttachments = []; const el = $('#draft'); if (el) el.value = ''; render(); toast('已清空输入'); return; }
  if (cmd === '/new') { if (stage() === 'office') { openBenchComposer(); return; } ui.draft = ''; ui.activeSessionId = null; ui.view = 'home'; render(); return; }
  if (cmd === '/files') { await refreshAll(true); toast('已刷新工作区文件'); return; }
  if (cmd === '/model') { ui.modelFanOpen = true; ui.fanEngine = null; ui.modelFanScope = ui.view === 'session' ? 'session' : 'global'; await ensureFanModelsLoaded(); render(); return; }
  if (cmd === '/permission') { toast('权限模式：请用输入框下方「权限模式」下拉切换'); return; }
  toast(`未知命令 ${cmd}`);
}

function fanStation(){
  const current=ui.modelFanScope==='session'?ui.activeDetail?.session:ui.draftExecution;
  const services=stationServices(),ids=Object.keys(services);
  const match=ids.find(id=>current?.engine && engineKind(services[id].engine)===engineKind(current.engine) && (!current.provider||current.provider===services[id].provider));
  return [ui.fanEngine,current?.serviceId,match,ui.providers.activeService].find(id=>ids.includes(id))||ids[0];
}
function renderModelFan(prof) {
  const services=stationServices(),sid=fanStation(),svc=services[sid];
  const current=ui.modelFanScope==='session'?ui.activeDetail?.session:ui.draftExecution;
  const query=ui.modelFanFilter.trim().toLowerCase();
  const rows=visibleStationRows(sid,svc).filter(m=>handMatches(m,query)).map(m=>({...m,active:current?
    m.modelId===current.modelId && (current.serviceId?current.serviceId===sid:engineKind(current.engine)===engineKind(svc.engine)&&current.provider===svc.provider):m.active}));
  rows.sort((a,b)=>Number(b.pinned)-Number(a.pinned)||(a.pinned?0:Number(b.active)-Number(a.active)));
  const error=svc&&(stationErrors.get(endpointKey(sid,svc))||(!rows.length&&!query&&stationRows(sid,svc).length?'已筛掉全部型号，请在右侧齿轮中调整展示偏好。':
    !rows.length&&query&&!ui.discoveringModels&&sid==='@local/claude'&&Object.values(services).some(s=>s.engine==='acp:claude'&&s.baseUrl)?
    '本机登录下没有匹配的型号。可切到 Claude Code 的网关连接继续搜索。':''));
  return `<div class="model-fan-backdrop" data-action="close-model-fan"></div>
  <section class="model-fan-popover" aria-label="卡片式模型选择">
    <div class="model-fan-head">
      <div class="fan-engines" aria-label="选择工位">${Object.keys(services).map(id=>`<button type="button" aria-pressed="${id===sid}" data-action="fan-engine" data-id="${esc(id)}">${esc(stationLabel(id))}</button>`).join('')}</div>
      <div class="row">
        <input id="model-fan-search" class="model-fan-search" type="search" value="${esc(ui.modelFanFilter)}" placeholder="搜索型号或角色…">
        <button type="button" class="btn" data-action="fan-refresh">${ui.discoveringModels?'更新中…':'刷新'}</button>
        <button type="button" class="icon-button" data-action="${svc?'model-display':'open-settings'}" data-id="${esc(sid||'models')}" title="型号展示" aria-label="型号展示">${icon('settings')}</button>
        <button type="button" class="icon-button" data-action="close-model-fan" aria-label="收起">${icon('close')}</button>
      </div>
    </div>
    ${error?`<small>${esc(error)}</small>`:''}
    ${svc?renderModelHand(rows,false,ui.discoveringModels):'<p>请在引擎配置里连接工位。</p>'}
  </section>`;
}

const PERMISSION_MODES = [
  { id: 'ask', label: '请求批准', hint: '文件改动由你核对。未授权的命令不能自动执行。' },
  { id: 'auto-edit', label: '帮我批准', hint: '允许在当前工作区编辑，终端命令仍须批准。分工后，主控逐项审查常规改动。' },
  { id: 'full-auto', label: '全自动', hint: '限独立 Git 工作树。助手可自动编辑和执行允许的命令。分工后，主控只代批常规文件与受限检查。' },
];

function initialOptions(info,locked=false){
  const eligible=info?.fullAuto?.allowed===true&&!locked;
  const mode=locked?'ask':info?.permission;
  const name=PERMISSION_MODES.find(p=>p.id===mode)?.label;
  const inherited=locked?'只读':info?.blocked?'请选择权限':(name?name+' · 默认':'默认权限');
  const selected=ui.initialPermission;
  return `<option value="">${esc(inherited)}</option>${PERMISSION_MODES.map(p=>{
    const blocked=locked||p.id==='full-auto'&&!eligible;
    return `<option value="${p.id}" ${!blocked&&selected===p.id?'selected':''} ${blocked?'disabled':''}>${p.label}${p.id==='full-auto'&&blocked?'（需独立 worktree）':''}</option>`;
  }).join('')}`;
}
// Resolve only the selected workspace. A late response never changes another task's permissions.
const draftPermissions=new Map();
function refreshInitialPermission(){
  const el=document.querySelector('select[data-change="initial-permission"]');
  if(!el||el.disabled)return;
  const {workspaceId,roleId}=el.dataset;
  const key=JSON.stringify([workspaceId,roleId,ui.harnessSettings?.defaultPermission]);
  const use=info=>{
    if(!el.isConnected)return;
    if(!info?.fullAuto?.allowed&&ui.initialPermission==='full-auto')ui.initialPermission=null;
    el.innerHTML=initialOptions(info);
    const fallback=info?.configured==='full-auto'&&!info.fullAuto.allowed;
    el.title=info?.blocked?'此角色要求独立 Git 工作树，请选择其他权限或更换目录。':fallback?'当前目录未隔离，默认使用「帮我批准」。全自动仅限独立 Git 工作树。':
      '分工后，主控按此权限审查。登录、数据、你指定的改动和拿不准的事项由你核对。';
  };
  const cached=draftPermissions.get(key);
  if(cached&&Date.now()-cached.ts<15000){use(cached.info);return}
  rpc('workspace.permissionInfo',{workspaceId,roleId}).then(info=>{
    draftPermissions.set(key,{info,ts:Date.now()});use(info);
  }).catch(()=>{if(el.isConnected)el.title='权限将在开工前由主控核对'});
}

function renderPermissionSwitch(session) {
  if (!session) return '';
  const info = ui.permissionInfo;
  const rawEng = String(session.engine || '').replace(/^builtin-/, '');
  const readonlyLocked = Boolean(info?.readonly || rawEng === 'readonly' || session.origin === 'room');
  const current = readonlyLocked ? 'ask' : (session.permission || 'ask');
  const mode = PERMISSION_MODES.find(m => m.id === current) || PERMISSION_MODES[0];
  const delegated=Boolean(ui.activeDetail?.team||session.parentSessionId);
  const hint=!delegated||current==='ask'?mode.hint:current==='auto-edit'?
    '主控按已确认分工审查常规文件修改。重大、不确定的改动和命令需要你确认。':
    '主控可以代批常规文件和受限检查。其他命令与重大改动需要你确认。';
  const fullAutoBlocked = Boolean(readonlyLocked || (info && info.fullAuto && info.fullAuto.allowed === false));
  const fullAutoReason = readonlyLocked
    ? (info?.readonlyReason || '只读会话或房间讨论仅允许只读模式')
    : (fullAutoBlocked ? info.fullAuto.reason : '');
  const switchTitle = readonlyLocked
    ? `只读锁定：${fullAutoReason}`
    : fullAutoBlocked
      ? `${hint}\n全自动不可用：${fullAutoReason}`
      : `权限模式：${hint}`;
  return `<span class="perm-switch ${fullAutoBlocked ? 'has-disabled' : ''} ${readonlyLocked ? 'readonly-locked' : ''}" role="group" aria-label="权限模式" title="${esc(switchTitle)}">${icon('shield')}
    <select class="perm-select" data-change="session-permission" title="${esc(switchTitle)}">
      ${PERMISSION_MODES.map(m => {
        const disabledByReadonly = readonlyLocked && m.id !== 'ask';
        const disabledByWorktree = !readonlyLocked && m.id === 'full-auto' && fullAutoBlocked;
        const disabled = disabledByReadonly || disabledByWorktree;
        const label = disabledByReadonly
          ? `${m.label}（只读锁定）`
          : disabledByWorktree
            ? `${m.label}（需独立 worktree）`
            : (readonlyLocked && m.id === 'ask' ? '只读锁定（默认）' : m.label);
        return `<option value="${m.id}" ${m.id === current ? 'selected' : ''} ${disabled ? 'data-disabled="true"' : ''} ${disabledByReadonly ? 'disabled' : ''}>${esc(label)}</option>`;
      }).join('')}
    </select>
  </span>`;
}

function renderContextWarning(detail) {
  if (!detail) return '';
  const stats = computeContextStats(detail);
  if (stats.pct < 80) return '';
  return `<div class="context-warning" role="status">${icon('alert')}
    <span>上下文已用约 ${Math.round(stats.pct)}%，接近上限。可考虑新开会话，或精简后续提问以保留关键上下文。</span>
  </div>`;
}

function renderChatDock({ isNew, ws, prof, isRunning, session, detail, charId = 'opus', isDeskBypass = false, centered = false }) {
  const rName = getCharacter(session?.displayRoleId||charId,session?.modelId||prof.modelId).name;
  const engineId=session?.engine || prof.engine || effectiveEngine();
  const routeId=session?.serviceId || prof.serviceId || ui.providers.activeService;
  const route=stationServices()[routeId];
  const connector=engineId?.startsWith('acp:') && route?.engine===engineId ? stationLabel(routeId,route) : '';
  const engine = connector || engineLabel(engineId);
  const waitingMember=session?.parentSessionId&&session.status==='waiting'&&!detail?.runs.length;
  const placeholder = waitingMember?'给这位成员补充要求，开工时送达…':isRunning ? '补充要求或调整方向…' : isNew ? (isDeskBypass?`给 ${rName} 发消息`:ui.composeMode==='solo'?'描述任务，输入 @ 引用文件，/ 查看快捷指令':'例如：MiniMax 负责前端，其他人你安排，先别开工…') : session?.mode === 'auto' ? `向主控 ${rName} 追问分工结果` : `继续追问 ${rName}`;
  const mayTeam=!isNew&&!isRunning&&!isDeskBypass&&session?.origin==='personal'&&session.authority==='personal'&&!session.parentSessionId&&session.mode==='solo'&&
    ['done','ready','failed','needs_check'].includes(session.status)&&engineKind(session.engine)!=='readonly';
  const canPlan = (isNew && ui.composeMode === 'auto' && !isDeskBypass)||(mayTeam&&ui.leadForSession===session.id);
  const isDemo = (session?.provider || prof.provider) === 'demo';
  const modelId=(session ? session.modelId : prof.modelId) || 'CLI 默认型号';
  const modelLabel = isDemo ? '演示模式' : (session?.mode === 'auto' ? '主控 · ' : '') + modelId;
  const modelButton=connector?`<span class="connected-model"><small>${esc(connector)}</small><strong>${esc(modelId.split('/').pop()||modelId)}</strong></span>`:`<span>${esc(modelLabel)}</span>`;
  const modelHint=[connector && connector+' · '+modelId, session && !isNew ? '切换本会话模型' : '展开模型卡组快速切换'].filter(Boolean).join(' · ');
  const isDeleted = Boolean(session?.deletedAt);
  const isArchived = Boolean(session?.archivedAt);
  const readonlyBanner = isDeleted
    ? `<div class="readonly-banner deleted"><span>此会话已在回收站中（只读预览）</span><div class="actions">${btn('恢复会话', 'task-restore', { id: session.id, className: 'primary', icon: 'restore' })}${btn('永久删除', 'task-purge', { id: session.id, className: 'danger', icon: 'trash' })}</div></div>`
    : isArchived
      ? `<div class="readonly-banner"><span>此会话已归档（只读预览，取消归档后可继续对话）</span><div class="actions">${btn('取消归档', 'task-unarchive', { id: session.id, className: 'primary', icon: 'restore' })}${btn('移入回收站', 'task-delete', { id: session.id, className: 'danger', icon: 'trash' })}</div></div>`
      : '';
  const readOnly = isDeleted || isArchived;
  const showTelemetry = ui.appPrefs.showTelemetry !== false && ui.appPrefs.layoutMode !== 'knowledge';
  const sendHint = ui.appPrefs.sendKey === 'cmd_enter' ? '⌘+Enter' : 'Enter';
  return `<div class="chat-dock ${centered ? 'centered' : ''}">
    ${readonlyBanner}
    ${readOnly ? '' : renderContextWarning(detail)}
    ${readOnly ? '' : renderApprovalCard(detail)}
    ${ui.modelFanOpen ? renderModelFan(prof) : ''}
    ${showTelemetry && !isNew && (isRunning||detail?.runs?.length) ? renderTelemetryStrip(detail, isRunning) : ''}
    <div class="chat-composer">
      ${readOnly ? '' : renderAttachmentChips(ui.draftAttachments)}
      ${readOnly ? '' : renderCompletionMenu()}
      <textarea id="draft" rows="1" placeholder="${esc(readOnly ? '恢复会话后即可继续发送消息' : placeholder)}" ${readOnly ? 'disabled' : ''}>${esc(ui.draft)}</textarea>
      <div class="chat-composer-bar">
        <div class="composer-tools">
          <button type="button" class="tool-btn" data-action="open-workspace" title="${esc(ws ? ws.realPath : '选择授权目录')}">${icon('folder')}<span>${esc(ws ? ws.displayName : !isDeskBypass&&isNew?'个人工作区':'选择工作区')}</span></button>
          <button type="button" class="tool-btn model ${isDemo ? 'demo' : ''} ${ui.modelFanOpen ? 'active' : ''}" data-action="toggle-model-fan" data-session="${esc(session?.id || '')}" ${readOnly || isRunning ? 'disabled' : ''} title="${esc(modelHint)}">${isDemo ? '<i class="demo-dot"></i>' : icon('spark')}${modelButton}${icon('chevron')}</button>
          ${readOnly?'':session?renderPermissionSwitch(session):`<label class="perm-switch" title="选择本次任务权限">${icon('shield')}
            <select aria-label="任务权限" class="perm-select" data-change="initial-permission" data-workspace-id="${esc(ws?.id||'')}" data-role-id="${esc(charId)}" ${engineKind(prof.engine||effectiveEngine())==='readonly'?'disabled':''}>${initialOptions(null,engineKind(prof.engine||effectiveEngine())==='readonly')}</select></label>`}
        </div>
        <div class="work-send">
          ${isRunning?`<button type="button" class="send-circle stop" data-action="cancel-task" aria-label="停止" title="停止">${icon('stop')}</button>`:''}
          <button type="button" class="send-circle start" data-action="send-chat" aria-label="${isRunning?'发送补充指令':canPlan?ui.leadReview?'生成分工':'主控安排并派发':'发送'}" title="${isRunning?'发送补充指令':canPlan?ui.leadReview?'先核对分工':'主控安排并派发':esc(sendHint)}" ${!readOnly&&ui.draft.trim()?'':'disabled'}>${icon('arrowUp')}</button>
        </div>
      </div>
    </div>
    ${!isNew&&canPlan&&!readOnly?leadOptions():''}
    ${isNew?'':`<div class="composer-status work-status">
      <span>${icon('model')}${esc(engine)}</span>
      ${isRunning?`<span>${['pi','acp:codex'].includes(engineKind(session.engine))?'可实时补充指令':'补充内容将在本轮结束后发送'}</span>`:''}
      ${isRunning?btn('暂停','pause-task',{icon:'pause'}):''}
      ${mayTeam&&!readOnly?`<button type="button" class="status-link" data-action="lead-arm" aria-pressed="${canPlan}">${icon('users')}${canPlan?'改为单独处理':'分工协作'}</button>`:''}
      <button type="button" class="status-link" data-action="work-tools">${icon('plug')}工具与技能</button>
    </div>`}
  </div>`;
}

function deskRoute(sub, session) {
  const compatible=s=>s&&engineKind(s.engine)===engineKind(sub.engine)&&(!sub.provider||s.provider===sub.provider);
  if(sub.serviceId)return [sub.serviceId,sub.modelId];
  if(session.serviceId&&compatible(session))return [session.serviceId,sub.modelId];
  const matches=Object.entries(stationServices()).filter(([,s])=>compatible(s));
  return [matches.length===1?matches[0][0]:'',sub.modelId];
}

function deskBudgetStop(detail) {
  const { session, events, runs, subtasks } = detail;
  if (session.mode !== 'auto' || session.status !== 'needs_check' || session.archivedAt || session.deletedAt) return;
  const run = runs[0];
  const desk = subtasks.find(s => s.id === run?.subtaskId);
  if (!desk?.outputText?.trim() || !['paused','failed'].includes(desk.status)) return;
  const stop = events.find(e => e.runId === run.id && e.eventType === 'run_incomplete')?.payload;
  if (stop?.reason === 'max_tokens' && stop.outcome?.reason === 'stop' && stop.outcome.status === 'done') return desk;
}

function deskStage(sub) {
  return sub.jobTitle || (sub.dependsOnSubtaskId ? '复核' : '初稿');
}

function deskIssue(detail){
  const {session,subtasks,runs,events,changesets}=detail;
  if(session.mode!=='auto'||session.archivedAt||session.deletedAt||!['needs_check','failed'].includes(session.status))return;
  const run=runs.find(r=>r.subtaskId);
  const step=subtasks.find(t=>t.id===run?.subtaskId);
  if(!step||!['paused','failed'].includes(step.status))return;
  const task=sessionToolsFor(session)?.dispatches?.rows?.find(t=>t.taskId===step.id);
  const receipt=events.find(e=>e.runId===run.id&&e.eventType==='worker_evidence')?.payload||task?.delivery;
  const evidence=receipt?.evidence;
  const followup=session.status==='needs_check'&&step.outputText?.trim()&&receipt?.runId===run.id&&receipt.structured&&
    receipt.status==='needs_check'&&receipt.reason==='工位报告了未解决的问题'&&receipt.openIssues?.length&&
    evidence?.checkoutId===session.workspaceId&&!evidence.files.length&&
    evidence.operations.every(op=>op.status==='ok'&&!['run_command','propose_file_change'].includes(op.tool))&&
    !changesets.some(c=>c.runId===run.id||['pending','conflict'].includes(c.status));
  return {step,receipt,followup,task};
}

function renderSessionNote(detail) {
  const {session, events, runs} = detail;
  const latestRun = session.mode==='auto'&&session.status==='needs_check'?runs.find(r=>r.subtaskId)||runs[0]:runs[0];
  const isRunning = session.status === 'running';
  const runEvents = events.filter(event => event.runId === latestRun?.id);
  const limitEvent = runEvents.find(e => e.eventType === 'run_incomplete' || e.eventType === 'budget_exceeded');
  const canContinue = session.mode === 'solo' && !session.archivedAt && !session.deletedAt;
  const desk = interruptedDesk(detail);
  const budgetDesk = deskBudgetStop(detail);
  const phaseSummary = session.phaseSummary;
  const isPiEngine = engineKind(session.engine) === 'pi';
  const issue=!desk&&!budgetDesk&&deskIssue(detail);
  let statusNote = '';
  if(issue){
    const {step,receipt,followup,task}=issue;
    const name=getCharacter(step.roleId,step.modelId).name;
    const next=detail.subtasks.some(t=>t.dependsOnSubtaskId===step.id);
    const limit=runEvents.find(e=>e.eventType==='run_incomplete'||e.eventType==='budget_exceeded');
    const reason=followup?`已交付 · ${receipt.openIssues.length} 项待办未验证`:receipt?.reason||limit?.message||'任务中断，请检查工作记录';
    const todo=(receipt?.openIssues||[]).map(t=>t.replace(/\[([^\]]+)\]\([^)]+\)/g,'$1')).join(' · ')||
      (limit?.payload.reason==='max_steps'?'本轮工具次数用完。可缩小查阅范围后继续，已完成的步骤会保留。':'');
    statusNote=`<div class="run-note phase-resume-note desk-issue" role="status">
      <div class="phase-resume-text"><strong>${esc(name+' '+reason)}</strong>${todo?`<small>${esc(todo)}</small>`:''}</div>
      <div class="issue-actions">
        ${followup?btn(next?'保留待办，准备交接':'保留待办并完成','accept-desk-result',{id:latestRun.id,className:'primary'}):`<button class="btn" data-action="open-subtask-route" data-session-id="${esc(session.id)}" data-id="${esc(step.id)}">调整工位</button>`}
        ${task?.canRework?btn('要求返工','dispatch-rework',{id:step.id}):''}
      </div></div>`;
  } else if (!isRunning && budgetDesk) {
    const stage = esc(deskStage(budgetDesk));
    statusNote = `<div class="run-note limit-note phase-resume-note" role="status">
      <div class="phase-resume-text"><strong>${esc(getCharacter(budgetDesk.roleId,budgetDesk.modelId).name)} 已返回${stage}结果，累计用量达到预算</strong>
      <small>输入 ${latestRun.inputTokens.toLocaleString()} · 输出 ${latestRun.outputTokens.toLocaleString()} · 预算 ${limitEvent?.payload?.maxTokens?.toLocaleString() || '—'} tokens。模型正常结束，可直接确认，无需重跑。</small></div>
      <button type="button" class="btn primary" data-action="accept-desk-result" data-id="${esc(latestRun.id)}">确认${stage}完成</button></div>`;
  } else if (session.mode === 'auto' && session.status === 'paused' && !session.deletedAt && !session.archivedAt) {
    statusNote = '<div class="run-note phase-resume-note">分工已暂停<button type="button" class="btn" data-action="resume-task">继续调度</button></div>';
  } else if (!isRunning && ['paused', 'cancelled', 'needs_check'].includes(session.status)) {
    const headline = desk ? `${getCharacter(desk.roleId,desk.modelId).name} 的输出达到单次上限，已保留正文。续写将使用新一轮预算，不重复执行工具。`
      : limitEvent ? `${limitEvent.message}。本轮已停止，已保存阶段断点。` : `${statusLabels[session.status]?.[0] || session.status}，可从阶段断点继续。`;
    const metaBits = [
      phaseSummary?.readFiles?.length ? `已读 ${phaseSummary.readFiles.length} 个文件` : '',
      phaseSummary?.confirmedFacts?.length ? `已记录 ${phaseSummary.confirmedFacts.length} 条文件证据` : '',
    ].filter(Boolean).join(' · ');
    statusNote = `<div class="run-note limit-note phase-resume-note" role="status">
      <div class="phase-resume-text">
        <strong>${esc(headline)}</strong>
        ${metaBits ? `<small class="muted">${esc(metaBits)}（续接时自动带入，避免重复读文件）</small>` : ''}
      </div>
      ${desk ? `<div class="phase-resume-actions"><button type="button" class="btn primary" data-action="continue-session">让 ${esc(getCharacter(desk.roleId,desk.modelId).name)} 继续写完</button></div>`
        : canContinue ? `<div class="phase-resume-actions">
        <button type="button" class="btn primary" data-action="continue-session">一键续接</button>
        ${isPiEngine ? '<button type="button" class="btn" data-action="compact-and-continue">压缩并续接</button>' : ''}
        <button type="button" class="btn" data-action="draft-continuation">起草续问</button>
      </div>` : ''}
    </div>`;
  } else if (!isRunning) {
    const failedStep = (detail.subtasks || []).find(sub => sub.status === 'failed');
    const stepInfo = failedStep ? failureInfo(detail, failedStep.id) : null;
    const canReroute = failedStep && !session.archivedAt && !session.deletedAt;
    const rerouteBtn = canReroute ? `<div class="fail-card-actions"><button type="button" class="btn primary" data-action="open-subtask-route" data-session-id="${esc(session.id)}" data-id="${esc(failedStep.id)}">调模型后重跑</button></div>` : '';
    if (stepInfo) statusNote = renderFailureCard({ ...stepInfo, actor: stepInfo.actor || failedStep.roleId }, { actions: rerouteBtn });
    else if (session.status === 'failed') statusNote = renderFailureCard(failureInfo(detail) || { reason: '', hint: failureHint(''), actor: failedStep?.roleId || null }, { actions: rerouteBtn });
  }
  return statusNote;
}

function planModelNote(ids){
  return (new Set(ids).size===1?'两个岗位使用同一型号，同一成员会连续执行。可点击成员更换型号。':'按各工位选定的型号执行。')+
    (ids.some(id=>/^(group|auto)\//.test(id))?' 路由组最终使用的型号由网关决定。':'');
}
function renderInlinePlanCard(session,subtasks){
  const locked=engineKind(session.engine)==='readonly';
  const plans=subtasks.map((step,index)=>{
    const [sid,mid]=deskRoute(step,session);
    const choice=ui.deskDrafts.get(step.id)||stationChoice(step.roleId,sid,mid);
    const review=Boolean(step.dependsOnSubtaskId);
    return {choice,html:`<section class="desk-plan-step">
      <div class="desk-plan-head"><strong>0${index+1} · ${review?'交接后执行':'先执行'}</strong></div>
      ${jobFields(step)}
      ${stationPicker(choice,{locked,scope:'step:'+step.id})}</section>`};
  });
  return `<form class="plan-card desk-plan" data-form="approve-plan" data-id="${esc(session.id)}">
    <div class="heading-row"><h3>团队成员</h3><small>${locked?'只读工位':'岗位可以自定义，点成员更换工位和型号'}</small></div>
    ${plans.map(p=>p.html).join('')}
    <p class="desk-plan-note">${locked?'两个工位都遵循会话的只读限制。':planModelNote(plans.map(p=>p.choice.modelId))}</p>
    <div class="row" style="justify-content:space-between;flex-wrap:wrap">
      <label class="row small">工位执行上限<input name="budget" type="number" min="${subtasks.length}" max="20" value="${esc(ui.deskDrafts.get(session.id)?.budget||subtasks.length)}" style="width:70px"></label>
      <button type="submit" class="btn primary">${icon('play')}确认并派发</button>
    </div></form>`;
}

function renderSessionToolLinks(session) {
  const data = sessionToolsFor(session);
  const checkpoints = data?.checkpoints.rows?.length || 0;
  const dispatches = data?.dispatches.rows?.length || 0;
  if (!checkpoints && !dispatches) return '';
  return `<div class="session-tool-links">
    ${checkpoints ? btn(`撤销与检查点 · ${checkpoints}`, 'show-session-tools', { id: 'checkpoints', icon: 'restore' }) : ''}
    ${dispatches ? btn(`分工与验收 · ${dispatches}`, 'show-session-tools', { id: 'dispatches', icon: 'briefcase' }) : ''}
  </div>`;
}

const checkpointTime = iso => new Date(iso).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const dispatchStatusLabels = {
  ready:['待执行','muted'], review:['待交接','warn'], waiting:['等待中','warn'],
  pending: ['待开始', 'warn'], running: ['执行中', 'warn'], done: ['已完成', 'ok'], failed: ['失败', 'bad'],
  cancelled: ['已取消', 'muted'], paused: ['已暂停', 'warn'], cancelling: ['正在停止', 'warn'],
  pending_approval: ['待审批', 'warn'], needs_check: ['待核对', 'warn'],
};
function checkpointBlockReason(session, checkpoint) {
  if (session.deletedAt || session.archivedAt) return '请先恢复会话，再撤销文件修改。';
  if (['running', 'cancelling'].includes(session.status)) return '会话运行期间不能撤销，请等待本轮结束。';
  if (session.workspaceId !== checkpoint.workspaceId) return '该检查点属于原工作区，当前不能撤销。';
  if (ui.sessions.some(other => other.workspaceId === checkpoint.workspaceId && ['running', 'cancelling'].includes(other.status))) return '这个工作区还有会话在运行，请等执行结束后再撤销。';
  if (checkpoint.status === 'unconfirmed') return '上次写入状态未确认，不能安全撤销。';
  return '';
}
function renderCheckpointInspector(session, data, section) {
  if (!session) return '<div class="ip-empty">打开一个会话查看检查点。</div>';
  if (!data) return '<div class="ip-empty" role="status">正在读取检查点…</div>';
  if (data.error) return '<div class="ip-empty">无法读取检查点。<button type="button" class="ip-btn" data-action="refresh-session-tools">重试</button></div>';
  const [latest] = data.rows;
  if (!latest) return '<div class="ip-empty"><strong>暂无可撤销的文件修改</strong><span>AI ROOM 管理的文件写入完成后会自动保存检查点。</span></div>';
  const blocked = checkpointBlockReason(session, latest);
  const paths = checkpoint => `<ul class="session-tool-paths">${checkpoint.paths.map(file => `<li>${esc(file)}</li>`).join('')}</ul>`;
  return section('最新检查点', `<p class="ip-note">${esc(checkpointTime(latest.createdAt))} · ${latest.paths.length} 个文件</p>
    ${paths(latest)}
    <button type="button" class="ip-btn danger" data-action="confirm-checkpoint-undo" data-id="${esc(latest.id)}" ${blocked || ui.sessionToolMutation ? 'disabled' : ''}>${latest.status === 'undoing' ? '继续上次撤销' : '撤销上一轮的修改'}</button>
    <p class="ip-note">${blocked ? esc(blocked) : '只恢复工作区文件，不改变对话和审批历史。Shell 等自行写入不在撤销范围内。'}</p>`) +
    (data.rows.length > 1 ? section('更早的检查点', `<div class="ip-list">${data.rows.slice(1).map(checkpoint =>
      `<details class="session-tool-row" data-checkpoint-history="${esc(checkpoint.id)}"><summary>${esc(checkpointTime(checkpoint.createdAt))} · ${checkpoint.paths.length} 个文件</summary>${paths(checkpoint)}</details>`).join('')}</div>`,
      `<span class="ip-count">${data.rows.length - 1}</span>`) : '');
}
function dispatchCapabilityStatus(isPersonal, rawEngine) {
  if (!isPersonal) {
    return {
      canDispatchNow: false,
      identityText: '执行工位（Worker）',
      emptyHint: '当前为执行工位会话（Worker），默认不发起二次派遣。',
    };
  }
  const kind = String(rawEngine || '').replace(/^builtin-/, '');
  if (kind === 'readonly') {
    return {
      canDispatchNow: false,
      identityText: '主控（只读引擎不可派遣）',
      emptyHint: '当前会话使用只读引擎，已禁止发起后台派遣；切换到内置引擎后即可派遣团队。',
    };
  }
  if (kind.startsWith('acp:')) {
    return {
      canDispatchNow: true,
      identityText: '主控（AI ROOM 调度）',
      emptyHint: '默认单独处理。明确要求多人协助后，当前 CLI 生成分工和汇总，由 AI ROOM 派发和追踪。',
    };
  }
  return {
    canDispatchNow: true,
    identityText: '主控（可派遣）',
    emptyHint: '默认单独处理。直接说「请分工」或点击「分工协作」，可让主控安排团队。',
  };
}

function renderDeliveryReceipt(task) {
  const r=task.delivery;
  const note=task.waitingFor || task.health?.message || (task.accepted ? '' : r?.reason);
  const action=task.canRecheck && !task.waitingFor && task.health
    ? btn('重新调度','dispatch-recheck',{id:task.taskId}) : '';
  const banner=note ? `<p class="ip-note delivery-wait">${esc(note)} ${action}</p>` : '';
  if(!r)return banner;
  const files=r.evidence.files, ops=r.evidence.operations;
  const label=r.fromText?'文字报告与依据':r.structured?'交付与依据':'查看文字交付';
  const commands=ops.filter(o=>o.tool==='run_command' && Object.hasOwn(o,'exitCode'));
  return banner+`<details class="worker-receipt" data-fold="receipt-${esc(task.taskId)}-${esc(r.runId)}">
    <summary>${esc(task.accepted?'交付记录':label)}${files.length?' · '+files.length+' 个文件':''}${commands.length?' · '+commands.length+' 条命令':''}</summary>
    <div>${esc(typeof readableParagraphs==='function'?readableParagraphs(r.summary):r.summary)}</div>
    ${files.map(f=>`<code>${esc(f.path)} · ${esc(f.sha256.slice(0,12))}</code>`).join('')}
    ${commands.map(op=>`<code>命令 ${esc(op.opId)} · ${esc(op.timedOut?'超时':op.cancelled?'已取消':op.exitCode==null?'未完成':'退出码 '+op.exitCode)}</code>`).join('')}
    ${r.checks.map(x=>`<div>工位自报 · ${esc(x)}</div>`).join('')}
    ${!task.accepted?r.openIssues.map(x=>`<div>待核对 · ${esc(x)}</div>`).join(''):''}
    <small>宿主回执 · ${esc(checkpointTime(r.evidence.capturedAt))} · ${esc(r.runId)}</small>
  </details>`;
}

function renderDispatchInspector(session, data, section) {
  if (!session) return '<div class="ip-empty">打开一个会话查看后台任务。</div>';
  if (!data) return '<div class="ip-empty" role="status">正在读取后台任务…</div>';
  if (data.error) return '<div class="ip-empty">无法读取后台任务。<button type="button" class="ip-btn" data-action="refresh-session-tools">重试</button></div>';
  const isPersonal = session.authority === 'personal' && !session.parentSessionId;
  const fallbackEngine = typeof effectiveEngine === 'function' ? effectiveEngine() : '';
  const cap = dispatchCapabilityStatus(isPersonal, session.engine || fallbackEngine);
  if (!data.rows.length) {
    return `<div class="ip-empty"><strong>当前会话暂无后台任务</strong><span>${esc(cap.emptyHint)}</span></div>`;
  }
  return section('本会话派出的任务', `<div class="ip-list">${data.rows.map(task => {
    const [label, tone] = Object.hasOwn(dispatchStatusLabels, task.status) ? dispatchStatusLabels[task.status] : [task.status, 'muted'];
    const engText = task.engine ? ` · ${typeof routeLabel==='function'?routeLabel(task.engine):String(task.engine).replace(/^builtin-/, '')}` : '';
    const result=task.delivery?.summary || task.summary;
    const unclear=task.status==='done'&&task.delivery&&!task.delivery.ready&&!task.accepted;
    const statusText = task.landed ? '已合入' : task.accepted?'已验收':unclear?'待核对':task.waitingFor?'等待上游':task.status==='done'&&task.delivery?.ready?'已交付':label;
    const needsReview=unclear&&!task.worktreePath&&ui.activeDetail?.team?.jobs.some(j=>j.taskId===task.taskId&&!j.outdated);
    const brief=result?(typeof jobHeadline==='function'?jobHeadline(result,94):result.slice(0,94)):'';
    return `<article class="session-tool-row" data-dispatch-task="${esc(task.taskId)}">
      <div class="ip-row"><span class="ip-row-main"><strong title="${esc(task.title)}">${esc(task.title)}</strong><small>${esc(getCharacter(task.displayRoleId||task.roleId,task.modelId).name)}${esc(engText)}${task.modelId?' · '+esc(task.modelId):''}${task.worktreePath ? ' · 独立 worktree' : ''}</small></span><span class="ip-status ${task.accepted ? 'good' : unclear?'warn':tone}">${esc(statusText)}</span></div>
      ${task.progress ? `<p class="ip-note session-tool-text">进度${Number.isFinite(task.progress.percent) ? ` ${task.progress.percent}%` : ''}：${esc(task.progress.text)}</p>` : ''}
      ${brief ? `<p class="ip-note task-abstract">${esc(brief)}</p>` : ''}
      ${renderDeliveryReceipt(task)}
      ${task.landedCommitOid ? `<p class="ip-note session-tool-text mono">合流提交：${esc(task.landedCommitOid.slice(0, 7))}${task.verifiedTreeOid ? ` · Tree ${esc(task.verifiedTreeOid.slice(0, 7))}` : ''} · ${task.verificationExitCode === 0 ? '合流验证通过（退出码 0）' : '未记录验证结果'}</p>` : ''}
      ${task.diffStat ? `<p class="ip-note session-tool-text mono">变更摘要：${esc(task.diffStat)}</p>` : ''}

      <div class="session-tool-links">${task.isStep ? `<button type="button" class="ip-btn" data-action="bench-task" data-id="${esc(session.id)}" data-step="${esc(task.taskId)}">查看工位</button>` : btn('查看任务', 'open-task', { id: task.taskId })}
      ${task.canRework ? btn('要求返工', 'dispatch-rework', {id:task.taskId,disabled:ui.sessionToolMutation}) : ''}
      ${task.canLand ? `<button type="button" class="ip-btn" data-action="dispatch-land-plan" data-id="${esc(task.taskId)}" ${ui.sessionToolMutation ? 'disabled' : ''}>预演并合流</button>` : ''}
      ${task.canAccept ? `<button type="button" class="ip-btn" data-action="${needsReview?'lead-receipt':'dispatch-accept'}" data-id="${esc(task.taskId)}" ${ui.sessionToolMutation ? 'disabled' : ''}>${task.worktreePath ? '核对改动并验收' : needsReview?'核对文本交付':'验收通过'}</button>` : ''}
      ${task.canCancel ? `<button type="button" class="ip-btn danger" data-action="confirm-dispatch-cancel" data-id="${esc(task.taskId)}" ${ui.sessionToolMutation ? 'disabled' : ''}>取消任务</button>` : ''}</div>
    </article>`;
  }).join('')}</div>`, `<span class="ip-count">${data.rows.length}</span>`);
}

/**
 * Right Collapsible Agent Harness Inspector
 */
function renderInspector() {
  const el = $('#inspector');
  el.hidden = !ui.inspectorOpen || ui.view === 'settings';
  if (el.hidden) return;
  const priorScroll = el.querySelector('.inspector-body')?.scrollTop || 0;
  const expanded = new Set(Array.from(el.querySelectorAll('[data-checkpoint-history][open]'), item => item.dataset.checkpointHistory));

  const detail = ui.view === 'session' || (ui.view === 'desk' && ui.activeDetail?.session.origin === 'desk' && normalizeCharId(ui.activeDetail.session.leadRoleId) === normalizeCharId(ui.desk)) ? ui.activeDetail : null;
  const prof = detail?.session || draftProfile();
  const stats = computeContextStats(detail);
  const ws = ui.workspaces.find(w => w.id === displayedWorkspaceId());
  const changes = ui.view === 'session' ? detail?.changesets || [] : ui.allChangesets;
  const pendingCount = changes.filter(c => c.status === 'pending' || c.status === 'conflict').length;
  const section = (title, body, aside = '') =>
    `<section class="ip-section"><div class="ip-section-head"><h3>${esc(title)}</h3>${aside}</div>${body}</section>`;
  const segmented = (items, action, current) =>
    `<div class="ip-seg" role="group">${items.map(([id, label]) =>
      `<button type="button" class="${id === current ? 'on' : ''}" aria-pressed="${id === current}" data-action="${action}" data-id="${esc(id)}">${esc(label)}</button>`).join('')}</div>`;

  let bodyHtml = '';
  if (ui.inspectorTab === 'team' && detail) {
    bodyHtml = renderTeamPane(detail);
  } else if (ui.inspectorTab === 'harness') {
    const isPersonalAuth = detail?.session
      ? (detail.session.authority === 'personal' && !detail.session.parentSessionId)
      : ui.view !== 'desk';
    const currentEngine = detail?.session.engine || prof.engine || effectiveEngine();
    const cap = dispatchCapabilityStatus(isPersonalAuth, currentEngine);
    const serviceId = detail?.session.serviceId || prof.serviceId || ui.providers.activeService;
    const serviceName = engineLabel(engineGroup(currentEngine));
    bodyHtml = `
      ${detail?`<section class="orbit-detail">
        <div>${orbitGauge(stats,'ctx')}${orbitGauge(stats,'budget')}</div>
        <p id="live-ctx-used">${esc(gaugeReading(stats,'ctx').tip)}</p>
        <p id="live-run-used">${esc(gaugeReading(stats,'budget').tip)}</p>
        <p>累计输入 ${formatNum(stats.totalIn)}　输出 ${formatNum(stats.totalOut)}</p>
      </section>`:''}
      ${section('身份与执行配置', `
        <dl class="ip-kv">
          <dt>身份</dt><dd>${esc(cap.identityText)}</dd>
          <dt>角色形象</dt><dd>${esc(getCharacter(detail?.session.displayRoleId || detail?.session.leadRoleId || (ui.view === 'desk' ? ui.desk : draftLeadChar()),detail?.session.modelId||prof.modelId).name)}</dd>
          <dt>执行引擎</dt><dd>${esc(routeLabel(currentEngine))}</dd>
          <dt>模型</dt><dd class="mono">${esc(prof.modelId || '引擎默认')}</dd>
          <dt>守护进程</dt><dd class="mono">PID ${ui.daemon?.pid || '—'}</dd>
        </dl>`)}
      ${section('上下文与压缩', `
        <div class="ip-note">累计 ${formatNum(stats.cumulativeTokens)} tokens${stats.cachePct !== null ? ` · 缓存命中 ${stats.cachePct}%` : ''}${stats.tps > 0 ? ` · ${detail?.session.status==='running'?'约 ':''}${stats.tps} tok/s` : ''}</div>
        <div class="ip-note">${engineKind(currentEngine) === 'pi' ? '标准模式支持自动压缩' : '当前引擎不支持原生压缩（支持阶段快照续接）'}${detail?.session.lastCompaction ? ` · 上次压缩 ${esc(relTime(detail.session.lastCompaction.at))}${detail.session.lastCompaction.tokensBefore && detail.session.lastCompaction.tokensAfter ? `（${formatNum(detail.session.lastCompaction.tokensBefore)} → ${formatNum(detail.session.lastCompaction.tokensAfter)}）` : ''}` : ''}</div>
        ${detail?.session && detail.session.status !== 'running' && !detail.session.archivedAt && !detail.session.deletedAt ? `<div class="ip-compact-row">
          <button type="button" class="ip-btn" data-action="compact-session" ${ui.compactingSession ? 'disabled' : ''}>${ui.compactingSession ? '正在压缩…' : (engineKind(currentEngine) === 'pi' ? '手动压缩上下文' : '生成阶段快照')}</button>
          ${engineKind(currentEngine)==='pi'?'<button type="button" class="ip-btn" data-action="save-phase-summary">保存进度快照</button>':''}
        </div>` : ''}`)}
      ${detail?.session.phaseSummary ? section('阶段进度快照', `
        <div class="ip-note"><strong>${esc(detail.session.phaseSummary.stopReason)}</strong> · ${esc(relTime(detail.session.phaseSummary.updatedAt))}</div>
        ${detail.session.phaseSummary.readFiles.length ? `<div class="ip-note">已读文件（${detail.session.phaseSummary.readFiles.length}）：<span class="mono">${esc(detail.session.phaseSummary.readFiles.slice(0, 6).join('、'))}${detail.session.phaseSummary.readFiles.length > 6 ? ' 等' : ''}</span></div>` : ''}
        ${detail.session.phaseSummary.confirmedFacts.length ? `<ul class="phase-facts">${detail.session.phaseSummary.confirmedFacts.slice(0, 3).map(f => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}
        ${detail.session.phaseSummary.modelNotes?.length ? `<div class="ip-note">模型笔记（未经核实）</div><ul class="phase-facts">${detail.session.phaseSummary.modelNotes.slice(0, 3).map(f => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}
        ${detail.session.phaseSummary.pendingItems.length ? `<div class="ip-note">待办</div><ul class="phase-facts">${detail.session.phaseSummary.pendingItems.map(f => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}
        ${detail.session.mode === 'solo' && detail.session.status !== 'running' && !detail.session.archivedAt && !detail.session.deletedAt ? `<div class="ip-compact-row"><button type="button" class="ip-btn primary" data-action="continue-session">一键从断点继续</button></div>` : ''}`) : ''}
      ${section('单轮运行预算', `
        <dl class="ip-kv"><dt>工具步数</dt><dd>${stats.maxSteps}</dd>
          ${detail?'':`<dt>本轮 Token</dt><dd>${stats.tokenBudget ? stats.tokenBudget.toLocaleString() : '不限'}</dd>`}
          <dt>时间上限</dt><dd>${stats.maxMinutes} 分钟</dd></dl>`)}
      ${section('会话权限', `<dl class="ip-kv">
        <dt>工作区</dt><dd>${esc(ws?.displayName || '未授权目录')}</dd>
        <dt>审批模式</dt><dd>${esc(detail?.session ? PERMISSION_MODES.find(mode => mode.id === detail.session.permission)?.label || '每次询问' : '创建会话时确定')}</dd>
      </dl>`)}
      ${detail?.subtasks?.length ? section('协作步骤', `<div class="ip-list">${detail.subtasks.map(sub => {
        const ch = getCharacter(sub.roleId,sub.modelId);
        const [sl] = statusLabels[sub.status] || [sub.status, ''];
        return `<div class="ip-row">${avatar(ch.id)}<span class="ip-row-main"><strong>${esc(sub.title)}</strong><small>${esc(ch.name)}</small></span><span class="ip-row-meta">${esc(sl)}</span></div>`;
      }).join('')}</div>`, `<span class="ip-count">${detail.subtasks.length}</span>`) : ''}`;
  } else if (['checkpoints', 'dispatches'].includes(ui.inspectorTab)) {
    const session = ui.view === 'session' ? detail?.session : null;
    const data = sessionToolsFor(session);
    bodyHtml = ui.inspectorTab === 'checkpoints' ? renderCheckpointInspector(session, data?.checkpoints, section)
      : renderDispatchInspector(session, data?.dispatches, section);
  } else if (ui.inspectorTab === 'diff') {
    const chg = changes.find(c => c.id === ui.selectedDiffId) || changes.find(c => c.status === 'pending' || c.status === 'conflict') || changes[0];
    if (!chg) {
      bodyHtml = `<div class="ip-empty">${icon('diff')}<strong>暂无文件变更</strong><span>模型提出的修改会先出现在这里，经你批准后才写入磁盘。</span></div>`;
    } else {
      const stMap = { pending: ['待审批', 'warn'], conflict: ['有冲突', 'bad'], applied: ['已写入', 'ok'], rejected: ['已驳回', 'muted'], cancelled: ['已撤销', 'muted'] };
      const [sl, st] = stMap[chg.status] || [chg.status, 'muted'];
      const fileRows = changes.map(c => {
        const stat = diffStat(c.unifiedDiff || '');
        const [cl, ct] = stMap[c.status] || [c.status, 'muted'];
        return `<button type="button" class="ip-row file ${c.id === chg.id ? 'on' : ''}" data-action="inspect-diff" data-id="${esc(c.id)}">${icon('file')}<span class="ip-row-main"><strong>${esc(c.relativePath)}</strong></span><span class="ip-stat"><b>+${stat.add}</b><em>−${stat.del}</em></span><span class="ip-dot ${ct}" title="${esc(cl)}"></span></button>`;
      }).join('');
      bodyHtml = `
        ${section(`${changes.length} 个文件`, `<div class="ip-list">${fileRows}</div>`)}
        <section class="ip-section ip-diff">
          <div class="ip-section-head"><h3 class="mono">${esc(chg.relativePath)}</h3><span class="ip-status ${st}">${esc(sl)}</span></div>
          <div class="ip-note mono">base ${esc(chg.baseHash.slice(0, 8))}${chg.appliedHash ? ` → ${esc(chg.appliedHash.slice(0, 8))}` : ''}</div>
          <pre class="ip-code">${renderDiff(chg.unifiedDiff)}</pre>
          ${chg.status === 'conflict' ? `<div class="ip-alert">磁盘上的文件已被外部修改，已阻止覆盖。请核对后重建提案。</div><pre class="ip-code short">${esc(chg.receipt?.liveContent || '')}</pre>` : ''}
        </section>
        ${['pending', 'conflict'].includes(chg.status) ? `<div class="ip-actions">
          <button type="button" class="ip-btn danger" data-action="reject-change" data-id="${esc(chg.id)}">驳回</button>
          ${chg.status === 'conflict' ? `<button type="button" class="ip-btn" data-action="rebase-change" data-id="${esc(chg.id)}">重建提案</button>` : ''}
          ${chg.status === 'pending' ? `<button type="button" class="ip-btn primary" data-action="approve-change" data-id="${esc(chg.id)}">${icon('check')}批准并写入</button>` : ''}
        </div>` : ''}`;
    }
  } else {
    bodyHtml = ws ? `
      ${section('工作区文件', `
        <div class="ip-note mono ip-path" title="${esc(ws.realPath)}">${esc(ws.realPath)}</div>
        ${ui.workspaceFiles.length ? `<div class="ip-list">${ui.workspaceFiles.map(f =>
          `<button type="button" class="ip-row file" data-action="read-ws-file" data-id="${esc(`${ws.id}::${f.relativePath}`)}">${icon('file')}<span class="ip-row-main"><strong>${esc(f.relativePath)}</strong></span>${icon('chevron-right')}</button>`
        ).join('')}</div>` : '<div class="ip-note">暂无可读文件。</div>'}`,
        `<span class="ip-count">${ui.workspaceFiles.length}</span>`)}
      ${section('Git', `
        ${segmented([['status', 'status'], ['diff', 'diff'], ['log', 'log']], 'run-git', ui.gitCmd)}
        <pre class="ip-code short">${esc(ui.gitOutput || '选择上方命令执行只读 Git 检查。')}</pre>`,
        `<span class="ip-note">只读</span>`)}` : `<div class="ip-empty">${icon('folder')}<strong>未选择工作区</strong><span>授权一个本地目录后，这里会列出可读文件和 Git 状态。</span></div>`;
  }

  const titles = { team: '协作详情', harness: '上下文与额度', diff: `文件变更${pendingCount ? ` · ${pendingCount} 待审` : ''}`, files: '工作区文件', checkpoints: '撤销与检查点', dispatches: '分工与验收' };
  el.innerHTML = `
    <div class="inspector-head">
      <strong>${esc(titles[ui.inspectorTab] || 'Agent Harness')}</strong>
      <button class="icon-button" data-action="toggle-inspector" aria-label="关闭边栏" title="关闭">${icon('close')}</button>
    </div>
    <div class="inspector-body">${bodyHtml}</div>`;
  for (const item of el.querySelectorAll('[data-checkpoint-history]')) item.open = expanded.has(item.dataset.checkpointHistory);
  if (inWorkbench() || ['checkpoints', 'dispatches'].includes(ui.inspectorTab)) el.querySelector('.inspector-body').scrollTop = priorScroll;
}

/**
 * Polished Company Board (uses active 3-seat Office Roster, customizable in 3D Card Archive!)
 */
// One physical actor per role. Explicit assignment wins over a model's default avatar.
function officePeople() {
  const people = new Map();
  function add(id, job) {
    const role=getCharacter(id);
    if(!people.has(role.id)) people.set(role.id,{role,jobs:[]});
    if(job)people.get(role.id).jobs.push(job);
  }
  officeRosterCharacters().forEach(role=>add(role.id));
  if(ui.leadCharId && ui.appPrefs.autoMatchCharacter && activeProfile().provider!=='demo')add(ui.leadCharId);
  for(const s of ui.sessions) {
    if(s.archivedAt||s.deletedAt||s.origin==='room')continue;
    const steps=assignedSteps(s.id);
    const commands=ui.allCommandApprovals.filter(c=>c.sessionId===s.id && c.status==='pending');
    const changes=ui.allChangesets.filter(c=>c.sessionId===s.id && ['pending','conflict'].includes(c.status));
    const pending=[...commands,...changes];
    const active=steps.find(a=>a.status==='running');
    const current=active || s;
    const actor=current.roleId || s.displayRoleId || s.leadRoleId || strictMatchCharacterForModel(current.modelId);
    function job(row,label,pose,priority) {
      const source = steps.find(t=>t.id===row.dependsOnSubtaskId)?.roleId ||
        (s.parentSessionId && ui.sessions.find(parent=>parent.id===s.parentSessionId)?.leadRoleId) ||
        (row!==s && s.leadRoleId);
      if(source)add(source);
      return {source:source && normalizeCharId(source),session:s,step:row===s?null:row,route:{...row,serviceId:row.serviceId||s.serviceId},label,pose,priority,title:row.title};
    }
    if(s.status==='running') {
      const tool=ui.officeTools?.[s.id] || '';
      const verb=/test|verify/.test(tool)?'测试中':/review|diff/.test(tool)?'复核中':/read|search|list|grep|find/.test(tool)?'查资料':/edit|write|change|patch/.test(tool)?'改文件':
        /bash|command|terminal|shell/.test(tool)?'运行命令':/dispatch/.test(tool)?'派任务':tool?'调用工具':
        active?.dependsOnSubtaskId?'复核中':'思考中';
      if(!commands.length)add(actor,job(current,verb,'work',2));
    }
    const seen = new Set();
    for(const approval of pending) {
      const role=approval.roleId || actor;
      if(seen.has(role))continue;
      seen.add(role);
      const step=steps.find(a=>a.roleId===role);
      add(role,job(step||s,commands.includes(approval)?'等授权':'等审阅','wait',commands.includes(approval)?0:3));
    }
    if(['review','outdated'].includes(s.teamDelivery)&&!pending.length)add(actor,job(s,'待核对','wait',3));
    if(s.status==='waiting' && steps.length) {
      const handoff=steps.find(a=>a.status==='review'||(a.status==='ready' && steps.some(b=>b.id===a.dependsOnSubtaskId&&b.status==='done')));
      if(handoff)add(handoff.roleId,job(handoff,'等交接','wait',4));
    }
  }
  for(const r of ui.roomActiveRoles) {
    add(r.roleId,{room:r.room,route:r,title:r.title,pose:'talk',priority:1,
      label:r.room==='meeting'?'开会中':r.room==='roundtable'?'圆桌作答':'聊天中'});
  }
  return [...people.values()].map(({role,jobs})=>{
    jobs.sort((a,b)=>a.priority-b.priority);
    const bound=ui.roles.find(r=>r.id===role.id);
    const job=jobs[0];
    return {role:getCharacter(role.id,job?.route?.modelId||(!job && bound?.model)),jobs,pose:job?.pose||'idle',label:job?.label||'空闲',title:job?.title||role.shortLabel,
      phase:({'思考中':'think','改文件':'write','复核中':'review','查资料':'read','测试中':'test','运行命令':'command'})[job?.label]||job?.pose||'idle',
      engine:job?.route?.engine || bound?.engine, tool:job?.session && ui.officeTools?.[job.session.id],
      model:job?.route?.modelId || (!job && bound?.model) || '', mood:job?.pose==='work'?'thinking':job?'proud':'idle'};
  });
}

function officeAction(person) {
  const job=person.jobs[0];
  if(person.jobs.length>1)return `data-action="office-jobs" data-id="${esc(person.role.id)}"`;
  if(job?.room)return `data-action="nav" data-id="${esc(job.room)}"`;
  if(job?.session)return `data-action="${isTeamSession(job.session)?'bench-task':'open-task'}" data-id="${esc(job.session.id)}" data-step="${esc(job.step?.id)}"`;
  return `data-action="open-desk" data-id="${esc(person.role.id)}"`;
}

function officeCast(people) {
  const links=people.flatMap(p=>p.jobs.filter(j=>j.source && j.source!==p.role.id).map(j=>
    `<path data-from="${esc(j.source)}" data-to="${esc(p.role.id)}" class="${j.pose==='wait'?'waiting':''}"/>`));
  return `<section class="pixel-stage" aria-label="实时办公室" data-paused="${!!ui.officePaused}">
    ${links.length?`<svg class="office-links" aria-hidden="true" viewBox="0 0 1500 844">${links.join('')}</svg>`:''}
    <div class="pixel-live"><i></i> AI ROOM <span>·</span> ${people.length} 人在场</div>
    <button class="pixel-pause" type="button" data-action="office-pause" aria-pressed="${!!ui.officePaused}">${icon(ui.officePaused?'play':'pause')}${ui.officePaused?'恢复动画':'暂停动画'}</button>
    ${people.map(p=>`<button class="pixel-person" data-pixel="${esc(p.role.id)}" data-phase="${p.phase}" data-pose="${p.pose}" ${officeAction(p)}
      title="${esc([p.role.name,p.label,p.title,p.model].filter(Boolean).join(' · '))}" aria-label="${esc(p.role.name+'，'+p.label+'，'+p.title)}">
      <span class="pixel-tag"><i></i>${esc(p.role.name)}<b>${p.jobs.length>1?p.jobs.length+' 项':p.pose==='idle'?'':p.label}</b></span>
      <canvas width="48" height="56" aria-hidden="true"></canvas>
    </button>`).join('')}
    <nav class="pixel-rooms">${['meeting','roundtable','lounge'].map(id=>btn(rooms[id].label,'nav',{id,icon:rooms[id].icon})).join('')}</nav>
  </section>`;
}

function renderOffice() {
  const people=officePeople(), map=ui.officeLayout==='map';
  const busy=people.filter(p=>p.pose==='work'||p.pose==='talk').length;
  const waiting=people.filter(p=>p.pose==='wait').length;
  return `<div class="studio-page live-office">
    <header class="studio-header">
      <div><h1>办公室</h1>
        <p class="muted small">${busy} 人工作中　${waiting} 人等待处理　${people.length-busy-waiting} 人空闲</p>
      </div>
      <div class="actions">
        ${btn(map?'动态工位':'办公室场景','toggle-office-layout',{icon:'users'})}
        ${btn('角色卡馆','nav',{id:'roles',icon:'cards'})}
        ${btn('发起分工','new-task',{id:'auto',icon:'plus',className:'primary'})}
      </div>
    </header>
    ${map?officeCast(people):''}
    <div class="pixel-roster" data-paused="${!!ui.officePaused}" data-layout="${map?'map':'list'}">
      ${people.map(p=>`<button class="pixel-profile" data-phase="${p.phase}" ${officeAction(p)} data-pose="${p.pose}" title="${esc(p.jobs.length?'查看任务':'直连工位')}">
        <div class="member-stage"><img alt="" src="${esc(avatarUrlFor(p.role.id,p.phase==='review'?'proud':p.mood,p.model))}">
        ${p.pose==='work'?`<i class="desk-laptop">${brandMark(cardBrands[p.role.id]?.[0])}</i>`:''}</div>
        <span><strong>${esc(p.role.name)}<em><i></i>${p.label}${p.jobs.length>1?' · '+p.jobs.length:''}</em></strong>
          <small title="${esc(p.title)}">${esc(p.title)}</small>
          <code title="${esc(p.model)}">${esc([p.engine&&routeLabel(p.engine),p.model].filter(Boolean).join(' · ')||'跟随工位配置')}</code>
          ${!map?`<small class="live-operation">${esc(p.tool||p.label)}</small>`:''}</span>${icon('chevron-right')}
      </button>`).join('')}
    </div>
    <div class="pixel-foot"><span>点击成员查看任务，空闲时可直接对话</span>${btn('项目总览','nav',{id:'office',icon:'layers'})}</div>
  </div>`;
}

function renderCardArt(role, art, canChange, modelId) {
  const images = canChange ? [
    ['standard', avatarUrlFor(role.id, 'idle', modelId)],
    ['left', avatarUrlFor(role.id, 'thinking', modelId)],
    ['right', avatarUrlFor(role.id, 'happy', modelId)],
  ] : [['standard', art.url]];
  return `<div class="holo-popout-art ${art.isCustom ? 'is-custom' : ''} ${canChange ? 'expression-art' : ''}">
    ${images.map(([expression, url]) => `<img data-frame="${expression}" src="${esc(url)}" alt=""
      loading="eager" decoding="async" draggable="false">`).join('')}
    ${canChange ? '<div class="expression-ridges"></div>' : ''}
  </div>`;
}

// One edition belongs to one endpoint + model, independently of the role's global defaults.
const cardBrands = {
  codex:['openai','OpenAI','codex'], opus:['anthropic','Anthropic','claude'],
  gemini:['google','Google','gemini'], deepseek:['deepseek','DeepSeek'], fable:['anthropic','Anthropic','claude'],
  kimi:['moonshot','Moonshot','kimi'], glm:['zhipu','Zhipu'], grok:['xai','xAI','grok'],
  qwen:['qwen','Qwen'], mimo:['xiaomimimo','Xiaomi MiMo'], ernie:['baidu','Baidu','wenxin'], minimax:['minimax','MiniMax'],
};
const cardSelections = new Map();
let loadingEditions=false, connectedCardsOnly=false;
const endpointKey=(id,s)=>JSON.stringify([id,s.engine,s.provider,s.baseUrl||'']);
function cardFamily(id) {
  const slug=String(id).toLowerCase().split('/').pop();
  if(!slug || /^(group|router)\//i.test(id))return null;
  if(/(?:^|[-_.])fable(?:[-_.]|$)/.test(slug))return 'fable';
  if(/^(?:chatgpt|gpt[-.]|o[134](?:-|$))/.test(slug))return 'codex';
  return strictMatchCharacterForModel(slug);
}
function cardCatalog(){
  const rows=new Map(), services=stationServices();
  for(const [id,svc] of Object.entries(services)){
    if(!svc||svc.provider==='demo')continue;
    const ids=visibleStationRows(id,svc).map(m=>m.modelId);
    for(const modelId of ids){
      if(!modelId)continue;
      const role=cardFamily(modelId);
      if(!role)continue;
      const item={key:JSON.stringify([id,modelId]),name:stationLabel(id,svc),modelId,serviceId:id,engine:svc.engine,provider:svc.provider};
      if(!rows.has(role))rows.set(role,[]);
      const list=rows.get(role);
      if(id===ui.providers.activeService && modelId===svc.modelId) list.unshift(item);
      else list.push(item);
    }
  }
  return rows;
}
async function syncCardCatalog(force=false){
  if(loadingEditions)return;
  const sources=Object.entries(stationServices()).filter(([id,s])=>force||!stationCache.has(endpointKey(id,s)));
  if(!sources.length){if(force)toast('没有可刷新的工位');return}
  loadingEditions=true;
  const results=await Promise.all(sources.map(([id])=>loadStation(id,force)));
  loadingEditions=false;
  if(ui.view==='roles'){
    render();
    const failed=results.filter(r=>!r.length).length;
    if(force || failed)toast(failed?failed+' 个连接未能获取列表，已保留原有型号':'型号已更新');
  }
}
function cardSeries(model){
  return model.split('/').pop().match(/(?:^|[-_.])(sol|astra|terra|luna|opus|haiku|sonnet|flash|pro|mini|max|reasoner|plus|turbo|fable|neon|hydrogen|argon|helium|lite|coder|vision|chat|thinking)(?=[-_.:]|$)/i)?.[1]?.toLowerCase();
}
function seriesPicker(choices,edition){
  const series=new Map();
  for(const item of choices){
    const label=cardSeries(item.modelId);
    if(label && (!series.has(label)||item===edition.pick))series.set(label,item);
  }
  if(series.size<2)return '';
  return `<div class="series-picker" aria-label="卡面系列">${Array.from(series,([name,item])=>
    `<button type="button" data-series="${esc(item.key)}" title="${esc(item.modelId+' · '+item.name)}" aria-pressed="${item===edition.pick}">${esc(name)}</button>`).join('')}</div>`;
}
function cardEdition(role,choices){
  const bound=ui.roles?.find(r=>r.id===role.id && r.serviceId);
  const pick=choices.find(m=>m.key===cardSelections.get(role.id))||
    (bound && choices.find(m=>m.serviceId===bound.serviceId&&m.modelId===bound.model))||choices[0];
  const model=pick?.modelId||role.id;
  const series=pick && cardSeries(model);
  let seed=7;
  for(const ch of model)seed=(Math.imul(seed,31)+ch.charCodeAt(0))>>>0;
  const hue=({neon:285,hydrogen:201,argon:256,helium:42,sol:37,astra:242,terra:165,luna:206,opus:24,sonnet:345,haiku:48,flash:188,pro:263,mini:196,max:337,reasoner:229})[series]??(seed%360);
  return {pick,seed,series,hue};
}
function brandMark(name){
  return name?`<svg class="edition-symbol" viewBox="0 0 24 24" aria-hidden="true"><use href="#brand-${name}"/></svg>`:'';
}
function cardEngraving(role,edition){
  const {seed,series}=edition;
  const repeat=(n,fn)=>Array.from({length:n},(_,i)=>fn(i)).join('');
  const orbit=repeat(5,i=>`<ellipse cx="164" cy="175" rx="${130+i*16}" ry="${44+i*13}" transform="rotate(${i*27+seed%80} 164 175)"/>`);
  const waves=repeat(26,i=>`<path d="M-10 ${90+i*9} q80 ${-60+i*4} 170 0 t190 0"/>`);
  const petals=repeat(21,i=>`<path transform="translate(${(i*89+seed)%336} ${(i*51+seed)%315}) rotate(${i*37})" d="M0 0Q-26-11-16-24Q-5-31 0-22Q6-32 16-24Q26-14 0 0L0 11" fill="currentColor" fill-opacity=".33"/>`);
  const prism=repeat(14,i=>`<rect x="53" y="44" width="218" height="218" rx="18" transform="rotate(${i*6+seed%32} 162 153)"/>`);
  const motif=['opus','fable','ernie'].includes(role.id)?petals:['deepseek','mimo'].includes(role.id)?waves:['gemini','qwen','glm'].includes(role.id)?prism:orbit;
  return `<svg class="engraving" viewBox="0 0 320 325" fill="none" stroke="currentColor" stroke-width=".85" aria-hidden="true">
    ${motif}<circle cx="${seed%2?68:252}" cy="89" r="${series==='sol'?50:24+seed%21}" fill="currentColor" fill-opacity=".32"/>
    ${repeat(42,i=>`<circle cx="${(i*73+seed)%320}" cy="${(i*i*23+seed)%312}" r="${i%5===0?2:.7}" fill="currentColor"/>`)}
  </svg>`;
}

function renderRoles() {
  const catalog=cardCatalog();
  const only=connectedCardsOnly && catalog.size>0;

  const roster = ui.characterConfig.officeRoster || ['opus', 'gemini', 'deepseek'];
  const chars = allCharacters().filter(r=>!only||catalog.has(r.id)).sort((a,b)=>Number(catalog.has(b.id))-Number(catalog.has(a.id)));
  const finish = ui.appPrefs.cardFinish || 'stars';
  const lenticular = ui.cardMode === 'lenticular';
  const choice = (id, label) => `<button type="button" class="card-mode-button" data-action="card-mode"
    data-id="${id}" aria-pressed="${ui.cardMode === id}">${label}</button>`;

  return `<div class="cards-page">
    <header class="studio-header">
      <div>
        <h1>角色卡馆</h1>
        <p class="muted small">${lenticular ? '左右倾斜切换表情，回到正面显示标准表情。' : '移动指针查看卡牌的立体视差，角色保持标准表情。'}</p>
      </div>
      <div class="actions">
        <div class="card-mode-switch" role="group" aria-label="卡牌模式">
          ${choice('3d', '3D 卡牌')}${choice('lenticular', '光栅卡牌')}
        </div>
        ${lenticular?'':`<div class="card-mode-switch" role="group" aria-label="卡面材质">
          ${[['stars','星屑'],['prism','虹彩'],['satin','柔光']].map(([value,name])=>`<button class="card-mode-button" data-action="card-finish" data-id="${value}" aria-pressed="${finish===value}">${name}</button>`).join('')}
        </div>`}
        ${btn('新建自定义角色', 'open-new-character', { className: 'primary', icon: 'plus' })}
      </div>
    </header>

    <div class="card-library"><button data-action="card-filter" aria-pressed="${!only}">全部角色</button><button data-action="card-filter" data-id="matched" aria-pressed="${only}" ${!catalog.size?'disabled':''}>已匹配 · ${catalog.size}</button>
    <span>${[...catalog.values()].flat().length} 个型号与连接组合</span>
    ${btn('刷新型号','card-sync')}</div>
    <section data-finish="${finish}" class="cards-stage ${lenticular ? 'lenticular-mode' : 'plain-3d-mode'}">
      ${chars.map(role => {
        const rs = computeRoleState(role.id);
        const choices=catalog.get(role.id)||[];
        const edition=cardEdition(role,choices), {pick,series,hue}=edition;
        const [brand,house,mark]=Object.hasOwn(cardBrands,role.id)?cardBrands[role.id]:[];
        const flipped = ui.flippedCards.has(role.id);
        const inOffice = roster.includes(role.id);
        const art = portraitUrlFor(role.id,pick?.modelId);
        const canChange = lenticular && art.artId!=='sonnet' && !art.isCustom && !role.isCustomCharacter && !ui.characterConfig.overrides?.[role.id]?.avatarUrl;
        return `<div class="holo-card-scene ${flipped ? 'is-flipped' : ''}" style="--tint:${pick?'hsl('+hue+' 69% 49%)':'var(--accent)'};--angle-seed:${edition.seed%160}deg" data-theme="${esc(role.theme)}" data-member="${esc(role.id)}">
          <div class="holo-card-flipper">
            <!-- FRONT: Transparent Cutout 3D Pop-Out + Lenticular Prism -->
            <div class="holo-card-face holo-card-front" aria-hidden="${flipped}" ${flipped ? 'inert' : ''}${canChange ?
              ' tabindex="0" role="group" aria-label="' + esc(role.name) + ' 光栅卡，左右方向键切换表情，Esc 回到标准表情"' : ''}>
              <div class="holo-tilt" data-tilt-card="${esc(role.id)}" data-expression="standard">
                <div class="holo-bg">${cardEngraving(role,edition)}</div>
                <div class="holo-lenticular"></div>
                ${renderCardArt(role, art, canChange, pick?.modelId)}
                ${lenticular?'':`<div class="card-lustre" aria-hidden="true">${finish==='stars'?Array.from({length:22},(_,i)=>`<i style="left:${(i*67+5)%97}%;top:${(i*i*3+16*i+7)%96}%;--delay:-${(i*47)%220}0ms;--size:${i%4+4}px"></i>`).join(''):''}</div>`}
                <div class="holo-top-meta">
                  <span class="holo-chip">${brandMark(brand)} ${esc(house||role.code)}</span>
                  <span class="holo-chip">${inOffice ? '办公室在岗' : esc(rs.short)}</span>
                </div>
                <div class="holo-prism-badge">
                  <div>${brandMark(mark||brand)||esc(role.badgeNum)}<span>${esc((series||role.badgeTag).toUpperCase())}</span></div>
                </div>
                <div class="holo-info-deck">
                  <h2>${esc(editionName(role,pick))} <span>${esc(lenticular && art.artId==='sonnet'?'标准立绘':role.shortLabel)}</span></h2>
                  ${pick?`<select data-edition="${esc(role.id)}" aria-label="${esc(role.name)} 的连接与型号" title="${esc(pick.name+' · '+pick.modelId)}">
                    ${[...new Set(choices.map(m=>m.serviceId))].map(sid=>`<optgroup label="${esc(stationLabel(sid))}">${choices.filter(m=>m.serviceId===sid).map(m=>`<option value="${esc(m.key)}" ${pick===m?'selected':''}>${esc(m.modelId+' · '+m.name)}</option>`).join('')}</optgroup>`).join('')}</select>`:`<p>${esc(role.desc)}</p>`}
                  <div class="holo-deck-actions">
                    ${btn(`与 ${editionName(role,pick)} 对话`, 'open-desk', { id: role.id, className: 'primary', icon: 'play' })}
                    ${btn(inOffice ? '在岗' : '上岗', 'toggle-roster', { id: role.id, className: inOffice ? 'accent' : '' })}
                    <button type="button" class="icon-button" data-action="flip-card" data-id="${esc(role.id)}" aria-label="查看卡背" title="查看卡背">${icon('flip')}</button>
                  </div>
                </div>
              </div>
            </div>

            ${archiveBack(role, flipped, edition)}
          </div>
          ${seriesPicker(choices,edition)}
        </div>`;
      }).join('')}
    </section>

    <footer class="art-credit">
      内置角色素材：<a href="https://github.com/chen-006/meow-ai-arena/tree/main/art" target="_blank" rel="noopener noreferrer">meow-ai-arena</a>（MIT）。角色形象设计参考：小叶子XIYZ（B 站）。美术和制作：喵了个猫了个咪了个猫。
    </footer>
    <input id="hidden-art-input" type="file" accept="image/png,image/webp,image/jpeg" hidden>
  </div>`;
}

function editionName(role,pick){
  if(role.id==='codex'&&/(?:^|[-_.])astra(?:[-_.:]|$)/i.test(pick?.modelId||''))return 'Astra';
  const variant=modelArtwork(role.id,pick?.modelId);
  return variant===role.id ? role.name : ({sol:'Sol',sonnet:'Sonnet',hydrogen:'Hydrogen'})[variant];
}
function archiveBack(role, flipped, {pick}) {
  const [brand,house]=Object.hasOwn(cardBrands,role.id)?cardBrands[role.id]:[];
  const effort = ui.characterConfig.reasoningEfforts?.[role.id] || 'default';
  const levels = { default: '默认', low: '低', medium: '中', high: '高' };
  const rays = Array.from({ length: 12 }, (_, index) =>
    `<i style="--angle:${index * 30}deg"></i>`).join('');
  return `<div class="holo-card-face holo-card-back" aria-hidden="${!flipped}" ${flipped ? '' : 'inert'}>
    <header class="archive-top">
      <button type="button" class="icon-button" data-action="card-settings" data-id="${esc(role.id)}"
        aria-label="卡片设置" title="卡片设置">${icon('settings')}</button>
      <span>${esc(role.code)}</span>
      <button type="button" class="icon-button" data-action="open-desk" data-id="${esc(role.id)}"
        aria-label="进入工位" title="进入工位">${icon('play')}</button>
    </header>
    <div class="archive-crest" aria-hidden="true">${brandMark(brand)||rays}</div>
    <h2>${esc(editionName(role,pick))}</h2>
    ${brand?`<small class="edition-label">${esc(house)} · ${esc(pick?.modelId||role.badgeTag)}</small>`:''}
    <p class="archive-story">${esc(editionName(role,pick)===role.name ? role.story || role.desc : role.desc)}</p>
    <div class="archive-depth" role="group" aria-label="思考深度">
      <span>思考深度</span>
      ${Object.entries(levels).map(([key, label]) => `<button type="button" data-action="set-depth"
        data-id="${esc(role.id)}" data-effort="${key}" aria-pressed="${effort === key}">${label}</button>`).join('')}
    </div>
    <footer class="archive-footer">
      <p><b>专长</b>${role.skills.map(esc).join(' · ')}</p>
      <p><b>引擎</b>${(() => {
        if(pick)return esc(pick.name);
        const bound = (ui.roles || []).find(r => r.id === role.id);
        const native = Boolean(bound && engineProfileFor(bound.engine)?.isExternalCli);
        return bound ? esc(`${engineLabel(bound.engine)}${native ? '（原生 CLI）' : ''}${bound.model ? ` · ${bound.model}` : ''}`) : '内置引擎 · 跟随全局默认';
      })()}</p>
      <p><b>权限</b>${role.defaultPerms.map(esc).join(' · ')}</p>
    </footer>
    <button type="button" class="archive-return" data-action="flip-card" data-id="${esc(role.id)}"
      aria-label="翻回正面" title="翻回正面"></button>
  </div>`;
}

function setCardFace(id) {
  const scene = document.querySelector(`[data-member="${CSS.escape(id)}"]`);
  if (!scene) return;
  const flipped = !ui.flippedCards.has(id);
  if (flipped) ui.flippedCards.add(id);
  else ui.flippedCards.delete(id);
  scene.classList.toggle('is-flipped', flipped);
  const front = scene.querySelector('.holo-card-front');
  const back = scene.querySelector('.holo-card-back');
  for (const [face, hidden] of [[front, flipped], [back, !flipped]]) {
    face.inert = hidden;
    face.setAttribute('aria-hidden', String(hidden));
  }
  const focusFlip = () => {
    if (scene.isConnected && ui.flippedCards.has(id) === flipped &&
        (document.activeElement === document.body || scene.contains(document.activeElement))) {
      (flipped ? back : front).querySelector('[data-action="flip-card"]').focus({ preventScroll: true });
    }
  };
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) focusFlip();
  else setTimeout(focusFlip, 560);
}

function openCardSettings(role) {
  const hasOverride = Boolean(ui.characterConfig.overrides?.[role.id]);
  const bound = (ui.roles || []).find(r => r.id === role.id);
  const choice={roleId:role.id,serviceId:bound?.serviceId||'',modelId:bound?.serviceId?bound.model||'':''};
  openModal(`${getCharacter(role.id,choice.modelId).name} · 卡片设置`, `<div class="stack">
    <form class="meter-card stack-sm" data-form="role-binding" data-id="${esc(role.id)}">
      <h3>默认工位与型号</h3>
      ${stationPicker(choice,{fixedRole:role.id,allowDefault:true})}
      <div class="actions"><button type="submit" class="btn primary">保存角色模型</button></div>
    </form>
    <section class="meter-card stack-sm"><h3>角色立绘与头像</h3><div class="actions">
      ${btn('上传立绘 PNG/WebP', 'trigger-upload-art', { id: `${role.id}::portrait`, icon: 'upload', className: 'accent' })}
      ${btn('上传头像', 'trigger-upload-art', { id: `${role.id}::avatar`, icon: 'upload' })}
      ${hasOverride ? btn('恢复默认素材', 'reset-art', { id: role.id }) : ''}
    </div></section>
    <div class="actions">${btn('设为主控形象', 'set-lead-char', { id: role.id, className: 'primary' })}
      ${role.isCustomCharacter ? btn('删除角色', 'delete-custom-char', { id: role.id, className: 'danger' }) : ''}
    </div>
  </div>`);
}

function bind3DCardPhysics() {
  for(const button of document.querySelectorAll('[data-series]'))button.onclick=()=>{
    const id=button.closest('[data-member]').dataset.member;
    cardSelections.set(id,button.dataset.series);
    render();
    document.querySelector('[data-member="'+CSS.escape(id)+'"] [data-series][aria-pressed=true]')?.focus({preventScroll:true});
  };
  for(const select of document.querySelectorAll('[data-edition]'))select.onchange=()=>{
    const id=select.dataset.edition;
    cardSelections.set(id,select.value);
    render();
    document.querySelector('[data-edition="'+CSS.escape(id)+'"]')?.focus({preventScroll:true});
  };
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const limit = value => Math.min(1, Math.max(-1, value));
  for (const card of document.querySelectorAll('[data-tilt-card]')) {
    const face = card.parentElement;
    const scene = card.closest('.holo-card-scene');
    const mode = ui.cardMode;
    const frames = new Map([...card.querySelectorAll('[data-frame]')].map(img => [img.dataset.frame, img]));
    const state = { targetX: 0, targetY: 0, x: 0, y: 0, vx: 0, vy: 0, last: 0, frame: 0, pointer: null, start: 0 };

    function paint(now) {
      state.frame = 0;
      if (!card.isConnected) return;
      // Integrate in small time steps for consistent spring motion on 60/120 Hz screens.
      let dt = state.last ? Math.min(.04,(now-state.last)/1000) : 1/60;
      state.last = now;
      if (reducedMotion) { state.x=state.targetX; state.y=state.targetY; }
      else while (dt>0) {
        const h = Math.min(dt,1/240);
        state.vx += (450*(state.targetX-state.x)-31*state.vx)*h;
        state.vy += (450*(state.targetY-state.y)-31*state.vy)*h;
        state.x += state.vx*h; state.y += state.vy*h;
        dt-=h;
      }
      const maxTilt = reducedMotion ? 0 : mode === 'lenticular' ? 18 : 15;
      card.style.setProperty('--rx', `${-state.y * maxTilt}deg`);
      card.style.setProperty('--ry', `${state.x * maxTilt}deg`);
      card.style.setProperty('--px', reducedMotion ? '0' : state.x.toFixed(3));
      card.style.setProperty('--py', reducedMotion ? '0' : state.y.toFixed(3));

      if (frames.size > 1) {
        const previous = card.dataset.expression;
        let next = 'standard';
        if (state.x < -.33 || (previous === 'left' && state.x < -.19)) next = 'left';
        if (state.x > .33 || (previous === 'right' && state.x > .19)) next = 'right';
        const frame = frames.get(next);
        if (frame?.complete && frame.naturalWidth) card.dataset.expression = next;
      }
      if (Math.hypot(state.targetX-state.x,state.targetY-state.y)>.002 || Math.hypot(state.vx,state.vy)>.025) schedule();
      else state.last = 0;
    }

    const schedule = () => { if (!state.frame) state.frame = requestAnimationFrame(paint); };
    const reset = () => {
      state.targetX = 0;
      state.targetY = 0;
      state.pointer = null;
      schedule();
    };
    for (const img of frames.values()) img.addEventListener('load', schedule);
    scene.addEventListener('focusout', reset);
    scene.addEventListener('pointermove', event => {
      if (scene.classList.contains('is-flipped')) return;
      if (event.pointerType === 'touch') {
        if (state.pointer !== event.pointerId) return;
        state.targetX = limit((event.clientX - state.start) / 85);
        state.targetY = 0;
      } else {
        const rect = scene.getBoundingClientRect();
        state.targetX = limit(((event.clientX - rect.left) / rect.width) * 2 - 1);
        state.targetY = limit(((event.clientY - rect.top) / rect.height) * 2 - 1);
      }
      schedule();
    });
    scene.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'touch' || scene.classList.contains('is-flipped') ||
          event.target.closest('button, a')) return;
      state.pointer = event.pointerId;
      state.start = event.clientX;
      scene.setPointerCapture(event.pointerId);
    });
    scene.addEventListener('pointerleave', reset);
    scene.addEventListener('pointerup', event => { if (event.pointerType === 'touch') reset(); });
    scene.addEventListener('pointercancel', reset);
    scene.addEventListener('lostpointercapture', reset);
    face.addEventListener('blur', reset);
    face.addEventListener('keydown', event => {
      if (event.target !== face || frames.size < 2) return;
      if (event.key === 'Escape') reset();
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        state.targetX = event.key === 'ArrowLeft' ? -.8 : .8;
        schedule();
      }
    });
  }
}

function renderComingSoon(room) {
  return `<div class="page"><div class="section-head"><h1>${esc(rooms[room].label)}</h1><p class="muted">${esc(COMING_SOON_ROOMS[room])}，暂不可用。</p></div></div>`;
}

function activeRoomParticipants(room, state) {
  const saved = ui.roomParticipants[room];
  if (Array.isArray(saved) && saved.length) return saved;
  if (Array.isArray(state?.participants) && state.participants.length) return state.participants;
  return ui.characterConfig.officeRoster || ['opus', 'gemini', 'deepseek'];
}

function renderRoom(room) {
  const state = ui.roomStates[room] || { sessions: [], messages: [] };
  const busy = state.brief?.status === 'running' || state.sessions.some(t => t.status === 'running');
  const lounge = room === 'lounge';
  const round = room === 'roundtable';
  const meeting = room === 'meeting';
  const selectedParticipants = activeRoomParticipants(room, state);
  const allChars = allCharacters();
  const subtitle = lounge
    ? '共享留言板按顺序保存发言，成员接收未读消息。点名可指定回复人，闲聊室不访问项目目录。'
    : round
      ? '多成员独立盲答：交卷前彼此不可见，统一揭晓后可生成对比简报并转为项目任务。'
      : '多成员项目会议：围绕议题共同讨论，生成结构化决议与行动项，一键转为项目分工。';
  const label = lounge ? '群聊消息（支持 @角色名 点名）' : round ? '圆桌议题' : '会议议题或讨论背景';
  const archive = (state.history || []).filter(t => t.outputText);
  const done = state.sessions.length > 0 && state.sessions.every(t => t.status === 'done');
  const canTransfer = done && (!round || state.revealed);

  const rosterBar = `<div class="room-roster">
    <span class="small muted">参会成员（${selectedParticipants.length}）</span>
    <div class="room-roster-list">
      ${allChars.map(ch => {
        const picked = selectedParticipants.includes(ch.id);
        const bound = (ui.roles || []).find(r => r.id === ch.id);
        const native = Boolean(bound && engineProfileFor(bound.engine)?.isExternalCli);
        const engTag = bound ? `${engineLabel(bound.engine)}${native ? ' · 原生' : ''}` : '内置引擎 · 默认';
        return `<div class="room-member-chip ${picked ? 'active' : ''}">
          <button type="button" class="room-member-toggle" data-action="toggle-room-participant" data-room="${esc(room)}" data-id="${esc(ch.id)}" aria-pressed="${picked}" ${busy ? 'disabled' : ''}>
            ${avatar(ch.id,'avatar',bound?.model)}<span><strong>${esc(getCharacter(ch.id,bound?.model).name)}</strong><small class="engine-chip ${native ? 'native' : ''}">${esc(engTag)}</small></span>
          </button>
          ${picked && !round ? `<button type="button" class="room-mention-btn" data-action="mention-room-role" data-id="${esc(ch.id)}" title="在输入框插入 @${esc(ch.id)}">@</button>` : ''}
        </div>`;
      }).join('')}
    </div>
  </div>`;

  const loungeFeed = lounge ? `<div class="room-chat-feed">
    ${(state.messages || []).length
      ? state.messages.map(m => m.kind==='notice' ? `<p class="ip-note">${esc(m.content)}</p>` : m.role === 'user'
        ? `<div class="room-msg user"><div class="room-msg-bubble selectable">${renderMarkdown(m.content)}</div></div>`
        : `<div class="room-msg bot">${avatar(m.actor)}<div class="room-msg-body"><div class="room-msg-head"><strong>${esc(getCharacter(m.actor).name)}</strong>${m.engine ? badge(engineLabel(m.engine)) : ''}</div><div class="room-msg-bubble msg-text md selectable">${renderMarkdown(m.content)}</div></div></div>`).join('')
      : '<p class="small muted">选择上方在场成员，直接发消息开启多 Bot 群聊，或用 @角色名 点名发言。</p>'}
    ${state.sessions.filter(t => t.status === 'running').map(t => `<div class="room-msg bot">${avatar(t.roleId, 'thinking')}<div class="room-msg-body"><div class="room-msg-head"><strong>${esc(getCharacter(t.roleId).name)}</strong>${badge('正在回复…', 'blue')}${btn('停止', 'stop-room-run', { id: t.id, className: 'tiny' })}</div></div></div>`).join('')}
  </div>` : '';

  const boardCards = !lounge && state.sessions.length ? `<div class="room-cards">
    ${state.sessions.map(t => {
      const ch = getCharacter(t.roleId,t.modelId);
      const sealed = round && !state.revealed && t.status === 'done';
      return `<article class="room-card stack-sm">
        <div class="row" style="justify-content:space-between">
          <div class="row">${avatar(t.roleId, t.status === 'running' ? 'thinking' : 'avatar',t.modelId)}
            <div><strong>${esc(ch.name)}</strong>${t.engine ? `<div class="small muted">${esc(engineLabel(t.engine))}${t.modelId ? ` · ${esc(t.modelId)}` : ''}</div>` : ''}</div>
          </div>
          <div class="row">${badge(sealed ? '已密封交卷' : (statusLabels[t.status]?.[0] || t.status), t.status === 'running' ? 'blue' : t.status === 'done' ? 'mint' : '')}${t.status === 'running' ? btn('停止', 'stop-room-run', { id: t.id, className: 'tiny' }) : ''}</div>
        </div>
        ${sealed ? '<p class="small muted">独立盲答已完成，等待点击下方「统一揭晓」同时展示所有成员方案。</p>' : t.output ? `<div class="msg-text md selectable">${renderMarkdown(t.output)}</div>` : ''}
      </article>`;
    }).join('')}
  </div>` : '';

  const briefTitle = meeting ? '会议纪要与行动决议' : '圆桌合并简报';
  const canSummarize = (round && state.revealed && !['done', 'running'].includes(state.brief?.status))
    || (meeting && done && !['done', 'running'].includes(state.brief?.status));

  return `<div class="page room-page room-${esc(room)}"><div class="section-head room-head"><span class="room-head-icon">${icon(rooms[room].icon)}</span><div><h1>${esc(rooms[room].label)}</h1><p class="muted">${esc(subtitle)}</p></div>${btn("看办公室","nav",{id:"studio",icon:"users"})}</div>
    <section class="panel stack room-panel">
      ${rosterBar}
      ${state.topic && !lounge ? `<div class="room-topic"><strong>当前议题</strong><span>${esc(state.topic)}</span></div>` : ''}
      ${loungeFeed}
      ${boardCards}
      ${(round || meeting) && state.brief ? `<article class="room-brief stack-sm">
        <div class="row" style="justify-content:space-between">
          <div class="row"><strong>${briefTitle}</strong>${badge(statusLabels[state.brief.status]?.[0] || state.brief.status, state.brief.status === 'done' ? 'mint' : 'blue')}</div>
          ${state.brief.status === 'running' ? btn('停止', 'stop-room-run', { id: state.brief.id, className: 'tiny' }) : ''}
        </div>
        ${state.brief.output ? `<div class="msg-text md selectable">${renderMarkdown(meeting && state.planItems?.length
          ? state.brief.output.split('\n').filter(line=>!/^ACTION\|[^|]+\|[^|]+\|.+$/.test(line.trim())).join('\n')
          : state.brief.output)}</div>` : ''}
        ${meeting && state.planItems?.length ? `<ol class="stack-sm">${state.planItems.map(item=>`<li><strong>${esc(getCharacter(item.owner,item.modelId).name)} · ${esc(item.title)}</strong> <small>${esc(item.state)}</small><div>${esc(item.criteria || '待补充验收标准')}</div></li>`).join('')}</ol>` : ''}
      </article>` : ''}
      <div class="actions" style="flex-wrap:wrap">
        ${round && done && !state.revealed ? btn('统一揭晓', 'round-reveal', { className: 'primary' }) : ''}
        ${canSummarize ? btn(meeting ? '生成会议纪要与决议' : '生成合并简报', 'room-summary', { id: room, className: 'accent' }) : ''}
        ${canTransfer ? btn('带入主控对话', 'room-to-task', { id: room }) : ''}
        ${meeting && state.planItems?.length ? btn(state.planItems[0].task_id?'查看会议任务单':'核对会议任务单','meeting-plan',{className:'primary'}) : ''}
        ${!meeting && canTransfer ? btn('直接发起项目分工', 'room-to-auto-plan', { id: room, className: 'primary' }) : ''}
      </div>
      <form class="room-composer" data-form="room-run"><label for="room-input" class="room-composer-label">${label}</label><textarea id="room-input" name="topic" rows="2" required placeholder="${lounge ? '输入消息，或用 @gemini / @deepseek 指定某位成员回答…' : round ? '输入要让多位成员独立盲答比稿的问题…' : '输入会议议题、约束条件或待拍板方案…'}">${esc(ui.roomDrafts[room] || '')}</textarea>
      <div class="room-composer-bar"><small>${selectedParticipants.length} 位成员在场${lounge ? ' · @角色名 可点名' : ''}</small><button type="submit" class="btn primary room-send" ${busy || (round && done && !state.revealed) ? 'disabled' : ''}>${lounge ? '发送到群聊' : round ? '发起独立盲答' : '发起多成员会议讨论'}</button></div></form>
      ${archive.length ? `<details><summary>历史讨论记录（${archive.length}）</summary><div class="stack-sm" style="margin-top:8px">${archive.map(t => `<article class="room-card stack-sm"><strong>${esc(t.title)} · ${esc(getCharacter(t.leadRoleId).name)}</strong><div class="msg-text md selectable">${renderMarkdown(t.outputText)}</div></article>`).join('')}</div></details>` : ''}
    </section></div>`;
}

// ---- Modals ----
function openModal(title, html, wide = false) {
  dialog.classList.toggle('wide', wide);
  dialog.innerHTML = `<div class="modal-head"><h2 id="dialog-title">${esc(title)}</h2><button class="icon-button" aria-label="关闭弹窗" data-action="close-modal">${icon('close')}</button></div><div class="modal-body">${html}</div>`;
  if (!dialog.open) dialog.showModal();
}

function startDesk(roleId, execution, workspaceId) {
  switchSurface('office');
  saveSessionDraft();
  Object.assign(ui, { desk:normalizeCharId(roleId), view:'desk', activeDetail:null, activeSessionId:null, draft:'',
    draftAttachments:[], draftSource:null, draftExecution:execution, deskWorkspaceId:workspaceId || null,
    modelFanOpen:false, streamingText:'', inspectorOpen:false, navOpen:false });
  render();
  $('#draft')?.focus();
}

function displayedWorkspaceId() {
  if (ui.view === 'desk') return ui.deskWorkspaceId;
  if (Object.hasOwn(rooms, ui.view)) return null;
  return ui.view === 'session' ? ui.activeDetail?.session.workspaceId : ui.selectedWorkspaceId;
}

async function useWorkspace(id) {
  if (ui.view === 'session' && ui.activeSessionId) {
    await rpc('session.attachWorkspace', { sessionId: ui.activeSessionId, workspaceId: id });
  } else if (ui.view === 'desk') {
    ui.deskWorkspaceId = id;
  } else {
    await rememberSelectedWorkspace(id);
  }
  dialog.close();
  await refreshAll(true);
  toast('工作区已选用');
}

function openWorkspaceModal() {
  const boundId = ui.view === 'session' ? ui.activeDetail?.session.workspaceId : null;
  openModal('管理真实工作区', `
    <p class="small muted">选择或登记本地文件夹。会话权限决定哪些改动可由主控代批。</p>
    ${boundId ? '<p class="small">本对话已绑定目录。使用其他目录请新建对话。</p>' : ''}
    ${desktopBridge && !boundId ? `<div class="actions">${btn('打开系统文件夹选择器…', 'pick-native-dir', { className: 'primary', icon: 'folder' })}</div>` : ''}
    <div class="stack-sm">${ui.workspaces.map(w => `
      <div class="file-row">
        <div><strong>${esc(w.displayName)}</strong><div class="small mono selectable">${esc(w.realPath)}</div></div>
        <div class="actions">
          ${desktopBridge ? btn('在访达中显示', 'reveal-native-dir', { id: w.id }) : ''}
          ${btn(displayedWorkspaceId() === w.id ? '已选中' : '选用', 'select-workspace', { id: w.id, className: displayedWorkspaceId() === w.id ? 'accent' : '', disabled: Boolean(boundId && boundId !== w.id) })}
          ${btn('移除', 'remove-workspace', { id: w.id, className: 'danger' })}
        </div>
      </div>`).join('')}</div>
    ${ui.view !== 'session' && ui.selectedWorkspaceId ? btn(ui.view==='desk'?'清除本次选择':'改用个人工作区', 'clear-workspace') : ''}
    ${desktopBridge || boundId ? '' : `<form class="stack-sm" data-form="register-workspace">
      <label class="field"><span>登记新的本地文件夹绝对路径</span><input name="path" required placeholder="/Users/.../my-project"></label>
      <label class="field"><span>显示名称（可选）</span><input name="name" placeholder="例如：输送机技术文档"></label>
      <div class="actions"><button type="submit" class="btn primary">登记并选用</button></div>
    </form>`}`);
}

function notifyDesktop(title, body) {
  try {
    if (ui.appPrefs.soundEffects && typeof AudioContext !== 'undefined') {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 660;
      gain.gain.setValueAtTime(0.06, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.19);
    }
    if (desktopBridge?.notify) {
      // Electron main-process notification (works without renderer Notification permission).
      void desktopBridge.notify(title, body);
    } else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification(title, { body });
    }
  } catch {
    // Ignore audio/notification failures in restricted contexts
  }
}

function renderSettingsPage() {
  const hs = ui.harnessSettings || { maxStepsPerRun: 0, commandTimeoutMs: 120000, commandApprovalPolicy: 'always_ask', defaultPermission: 'ask', maxTokensPerRun: 0, maxMinutesPerRun: 30 };
  const ap = ui.appPrefs || {};
  const prof = activeProfile();
  const leadChar = getCharacter(ui.leadCharId);
  const q = ui.settingsQuery.trim().toLowerCase();

  const coreTabs = [
    ['general', '通用', 'general 布局 权限 极速 输入框 排队 发送 enter cmd'],
    ['appearance', '外观与角色', 'appearance 角色 卡牌 3d 光栅 画板 侧栏 遥测'],
    ['shortcuts', '快捷键', 'shortcuts keyboard enter cmd+enter 审批 搜索'],
    ['notifications', '通知', 'notifications sound 桌面提醒 声音'],
    ['models', '引擎配置', 'models provider api key magpie openai anthropic 引擎'],
    ['network', '网络与搜索', 'network web search fetch proxy 联网 搜索 代理 域名'],
    ['mcp', 'MCP 与技能', 'mcp server skills 技能 扩展 插件 skill.md'],
    ['memory', '长期记忆', 'memory 长期记忆 偏好 规则 上下文'],
    ['permissions', '权限与审批', 'permissions harness approve run_command diff 步数 超时 工具'],
    ['environment', '环境与内核', 'environment daemon pid socket runtime 安全 护栏 acp 脱敏 只读 沙箱 隔离'],
  ];

  const settingRow = (title, desc, controlHtml) =>
    `<div class="setting-row"><div class="setting-row-text"><strong>${esc(title)}</strong>${desc ? `<span>${esc(desc)}</span>` : ''}</div><div class="setting-control">${controlHtml}</div></div>`;
  const toggleBtn = (key, on) =>
    `<button type="button" class="toggle-switch" data-action="toggle-app-pref" data-key="${esc(key)}" aria-pressed="${Boolean(on)}" aria-label="${esc(key)}"></button>`;
  const segSwitch = (key, current, options) =>
    `<div class="seg-pill" role="group">${options.map(([val, label]) =>
      `<button type="button" class="${current === val ? 'active' : ''}" data-action="set-app-pref" data-key="${esc(key)}" data-val="${esc(val)}">${esc(label)}</button>`).join('')}</div>`;

  // Modern Harness 3-level default permission mode (decoupled from artificial step limits).
  const defaultPerm = hs.defaultPermission || (hs.commandApprovalPolicy === 'session_allowlist' ? 'auto-edit' : 'ask');

  let contentHtml = '';
  const tab = ui.settingsTab || 'general';

  if (tab === 'general') {
    contentHtml = `<div class="settings-inner">
      <header class="settings-header">
        <h1>通用</h1>
        <p>选择工作台布局和输入框的交互方式。</p>
      </header>

      <section class="setting-section">
        <h2 class="setting-section-title">界面布局</h2>
        <div class="layout-cards">
          <button type="button" class="layout-card ${ap.layoutMode === 'knowledge' ? 'active' : ''}" data-action="set-app-pref" data-key="layoutMode" data-val="knowledge">
            ${icon('briefcase')}
            <strong>知识工作</strong>
            <span>隐藏输入框上方的遥测指标条，右侧工具栏变淡；检视面板仍可点开。</span>
          </button>
          <button type="button" class="layout-card ${ap.layoutMode !== 'knowledge' ? 'active' : ''}" data-action="set-app-pref" data-key="layoutMode" data-val="engineering">
            ${icon('wrench')}
            <strong>软件工程</strong>
            <span>显示遥测指标条，右侧工具栏保持全亮，适合编程、Diff 审阅和终端审批。</span>
          </button>
        </div>
      </section>

      <section class="setting-section">
        <h2 class="setting-section-title">输入框</h2>
        <div class="setting-group">
          ${settingRow('发送消息', '选择在对话输入框中发送消息的快捷键。', segSwitch('sendKey', ap.sendKey || 'enter', [['enter', 'Enter'], ['cmd_enter', 'Cmd+Enter']]))}
          ${settingRow('实时遥测指标栏', '显示上下文、本轮预算、输出速度与缓存命中率。', toggleBtn('showTelemetry', ap.showTelemetry !== false))}
          ${settingRow('按模型自动匹配角色', '切换支持角色的模型家族时自动联动主控角色形象。', toggleBtn('autoMatchCharacter', ap.autoMatchCharacter !== false))}
        </div>
      </section>
    </div>`;
  } else if (tab === 'appearance') {
    const chars = allCharacters();
    contentHtml = `<div class="settings-inner">
      <header class="settings-header">
        <h1>外观与角色</h1>
        <p>定制 3D / 光栅角色卡渲染、公司画板风格与主控形象。</p>
      </header>

      <section class="setting-section">
        <h2 class="setting-section-title">界面风格</h2>
        <div class="setting-group">
          ${settingRow('角色卡渲染模式', '在 3D 视差卡片与倾斜变表情的光栅卡牌之间切换。', segSwitch('cardMode', ap.cardMode || '3d', [['3d', '3D 视差'], ['lenticular', '光栅卡牌']]))}
          ${settingRow('办公室视图', '选择办公室主画面的默认呈现形式。', segSwitch('officeLayout', ap.officeLayout || 'map', [['map', '动态场景'], ['list', '紧凑卡片']]))}
          ${settingRow('实时遥测指标栏', '显示上下文、本轮预算、输出速度与缓存命中率。', toggleBtn('showTelemetry', ap.showTelemetry !== false))}
        </div>
      </section>

      <section class="setting-section">
        <h2 class="setting-section-title">主控角色形象</h2>
        <div class="setting-group">
          <div class="setting-row" style="flex-direction:column;align-items:stretch;gap:12px">
            <div class="setting-row-text">
              <strong>当前主控：${esc(leadChar.name)} · ${esc(leadChar.shortLabel)}</strong>
              <span>点击下方角色立即切换，或前往 3D 角色卡馆上传自定义立绘与配置思考深度。</span>
            </div>
            <div class="actions" style="flex-wrap:wrap">
              ${chars.map(ch => `<button type="button" class="btn ${normalizeCharId(ui.leadCharId) === ch.id ? 'primary' : ''}" data-action="set-lead-char" data-id="${esc(ch.id)}">${avatar(ch.id)}${esc(ch.name)}</button>`).join('')}
            </div>
          </div>
          ${settingRow('角色卡馆', '浏览全部角色卡、上传透明 PNG 立绘与调整办公室上阵工位。', btn('打开角色卡馆', 'nav', { id: 'roles', className: 'accent', icon: 'cards' }))}
        </div>
      </section>
    </div>`;
  } else if (tab === 'shortcuts') {
    const sendCombo = ap.sendKey === 'cmd_enter' ? '⌘ + Enter' : 'Enter';
    const newlineCombo = ap.sendKey === 'cmd_enter' ? 'Enter' : 'Shift + Enter';
    contentHtml = `<div class="settings-inner">
      <header class="settings-header">
        <h1>快捷键</h1>
        <p>工作台内置的键盘快捷操作，发送键可在「通用 → 输入框」中切换。</p>
      </header>
      <section class="setting-section">
        <h2 class="setting-section-title">对话与审批</h2>
        <div class="setting-group">
          ${settingRow('发送消息', '提交当前输入框中的消息或追问。', `<kbd class="kbd-chip">${sendCombo}</kbd>`)}
          ${settingRow('输入框换行', '在当前消息中插入换行符。', `<kbd class="kbd-chip">${newlineCombo}</kbd>`)}
          ${settingRow('快捷处理审批卡', '出现命令或文件 Diff 审批卡时直接按数字键执行对应选项。', `<span class="row"><kbd class="kbd-chip">1</kbd><kbd class="kbd-chip">2</kbd><kbd class="kbd-chip">3</kbd></span>`)}
          ${settingRow('收起浮层 / 退出搜索', '关闭模型卡组、右键菜单或侧栏搜索框。', `<kbd class="kbd-chip">Esc</kbd>`)}
        </div>
      </section>
      <section class="setting-section">
        <h2 class="setting-section-title">全局导航</h2>
        <div class="setting-group">
          ${settingRow('打开设置', '从任意视图快速进入设置中心。', `<kbd class="kbd-chip">⌘ ,</kbd>`)}
          ${settingRow('折叠 / 展开左侧栏', '在宽屏阅读和会话列表之间切换。', `<kbd class="kbd-chip">⌘ B</kbd>`)}
          ${settingRow('搜索会话', '打开左侧会话列表搜索并自动聚焦。', `<kbd class="kbd-chip">⌘ K</kbd>`)}
        </div>
      </section>
    </div>`;
  } else if (tab === 'notifications') {
    const perm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
    contentHtml = `<div class="settings-inner">
      <header class="settings-header">
        <h1>通知</h1>
        <p>当长耗时任务完成或智能体请求你的审批时，及时发出提醒。</p>
      </header>
      <section class="setting-section">
        <div class="setting-group">
          ${settingRow('任务完成时通知', '后台运行中的智能体完成回复或出错时发送系统通知。', toggleBtn('notifyOnComplete', ap.notifyOnComplete !== false))}
          ${settingRow('等待审批时提醒', '遇到命令执行审批或文件变更审批时立即提示。', toggleBtn('notifyOnApproval', ap.notifyOnApproval !== false))}
          ${settingRow('轻柔提示音', '随通知播放短促柔和的提示音。', toggleBtn('soundEffects', ap.soundEffects === true))}
          ${settingRow('发送测试通知', desktopBridge
            ? '桌面端通过系统通知提醒，不受浏览器通知权限影响。'
            : `浏览器通知权限：${perm === 'granted' ? '已授权' : perm === 'denied' ? '已被拒绝' : '未请求'}。`, btn('发送测试通知', 'test-notification'))}
        </div>
      </section>
    </div>`;
  } else if (tab === 'models') {
    const page = enginePages().find(item => item.id === ui.settingsEngine);
    contentHtml = `<div class="settings-inner wide">
      <header class="settings-header">
        ${page ? '<button class="btn" data-action="engine-page">← 全部引擎</button>' : ''}
        <div class="heading-row"><h1>${esc(page?.label || '引擎配置')}</h1>
          ${Object.keys(stationServices()).length?`<button type="button" class="btn" data-action="model-display" data-id="${esc(Object.keys(stationServices()).find(id=>engineGroup(stationServices()[id].engine)===page?.id)||ui.providers.activeService||'')}">${icon('settings')} 型号展示</button>`:''}
        </div>

      </header>
      ${page ? `${page.id === 'acp:custom' ? `<section class="setting-section" style="margin-bottom:18px">
        <h2 class="setting-section-title">自定义 ACP 命令配置</h2>
        <form class="setting-group stack-sm" style="padding:16px" data-form="custom-acp">
          <label class="small">显示名称<input name="label" value="${esc(ui.customAcp?.label || '自定义 ACP CLI')}" placeholder="例如：DSH / 自研 ACP"></label>
          <label class="small">可执行命令路径<input name="command" value="${esc(ui.customAcp?.command || '')}" placeholder="例如：/usr/local/bin/my-acp-cli"></label>
          <label class="small">启动参数（空格分隔）<input name="args" value="${esc((ui.customAcp?.args || []).join(' '))}" placeholder="例如：--acp --stdio"></label>
          <label class="small">额外放行的宿主机环境变量（逗号分隔）<input name="envAllow" value="${esc((ui.customAcp?.envAllow || []).join(', '))}" placeholder="默认仅放行最小安全白名单，例如：MY_CLI_HOME"></label>
          <div class="actions"><button type="submit" class="btn primary">保存 ACP 命令</button></div>
        </form>
      </section>` : ''}<div id="settings-models-host"></div>` : `<div class="engine-pages">${enginePages().map(item => {
        const cli = Array.isArray(ui.cliStatus) ? ui.cliStatus.find(c => c.engine === item.id) : null;
        const caps = [
          item.modes ? item.modes.map(modeName).join(' / ') : item.isExternalCli ? '外部 CLI' : '内置内核',
          cli ? (cli.installed ? (cli.source === 'bundled' ? '已内置适配器' : `已安装${cli.version ? ` · ${cli.version}` : ''}`) : '未安装 CLI') : null,
          cli?.hasLocalAuth ? '本机已登录' : null,
          item.supportsDispatch ? '可派遣团队' : null,
          item.supportsCompaction ? '自动压缩' : null,
          item.supportsLocalLogin && !cli ? '本机登录' : null,
          item.readonly ? '硬只读' : null,
        ].filter(Boolean);
        const logo=({'acp:codex':'openai','acp:claude':'anthropic','acp:gemini':'google'})[item.id];
        const mark=logo?brandMark(logo):icon(item.id==='builtin'?'spark':item.readonly?'shield':item.id==='acp:custom'?'plug':'terminal');
        return `<button type="button" class="layout-card" data-action="engine-page" data-id="${esc(item.id)}"><strong><i>${mark}</i>${esc(item.label)}</strong><span>${esc(item.description)}</span><div class="engine-cap-tags">${caps.map(c => `<em class="badge">${esc(c)}</em>`).join('')}</div></button>`;
      }).join('')}</div>`}
    </div>`;
  } else if (tab === 'network') {
    const net = ui.networkSettings || { enabled: true, searchProvider: 'auto', customSearchEndpoint: '', proxyUrl: '', allowedDomains: [], blockedDomains: [], requireFetchApproval: false, timeoutMs: 15000, maxFetchBytes: 524288 };
    contentHtml = `<div class="settings-inner">
      <header class="settings-header">
        <h1>网络与搜索</h1>
        <p>为 Personal Agent 提供内置联网检索（web_search）与网页正文读取（fetch_url），并保护内网地址不被 SSRF 探测。</p>
      </header>
      <section class="setting-section">
        <h2 class="setting-section-title">联网开关与检索源</h2>
        <div class="setting-group">
          ${settingRow('启用联网检索与网页抓取', '开启后主控助手即使未绑定代码目录也能搜索资料并阅读网页；工位与房间仍保持隔离。', `<button type="button" class="toggle-switch" data-action="toggle-network-enabled" aria-pressed="${net.enabled !== false}" aria-label="启用联网"></button>`)}
          ${settingRow('默认搜索引擎', '自动模式优先使用 Bing RSS 检索，无结果时回退 DuckDuckGo；也可指定自建 JSON 搜索端点。', `
            <select class="setting-select" data-change="network-field" data-key="searchProvider">
              <option value="auto" ${net.searchProvider === 'auto' ? 'selected' : ''}>自动（Bing + DuckDuckGo）</option>
              <option value="bing" ${net.searchProvider === 'bing' ? 'selected' : ''}>Bing 检索</option>
              <option value="duckduckgo" ${net.searchProvider === 'duckduckgo' ? 'selected' : ''}>DuckDuckGo</option>
              <option value="custom" ${net.searchProvider === 'custom' ? 'selected' : ''}>自定义 JSON 端点</option>
            </select>`)}
          ${net.searchProvider === 'custom' ? settingRow('自定义搜索端点', '支持 ?q= 或 {query} 占位符，返回 { results: [{ title, url, snippet }] }。', `<input id="net-custom-endpoint" class="setting-input" type="url" value="${esc(net.customSearchEndpoint || '')}" placeholder="https://search.example.com/api?q={query}">`) : ''}
          ${settingRow('HTTP/HTTPS 代理地址', '如本机运行代理工具可填写（如 http://127.0.0.1:7890），留空则直连。', `<input id="net-proxy-url" class="setting-input" type="url" value="${esc(net.proxyUrl || '')}" placeholder="http://127.0.0.1:7890">`)}
          ${settingRow('抓取网页前弹窗审批', '开启后调用 fetch_url 前会生成审批卡；绑定工作区时可逐次确认放行。', `<button type="button" class="toggle-switch" data-action="toggle-fetch-approval" aria-pressed="${Boolean(net.requireFetchApproval)}" aria-label="抓取审批"></button>`)}
        </div>
      </section>
      <section class="setting-section">
        <h2 class="setting-section-title">域名访问策略</h2>
        <p class="setting-section-desc">内置自动拦截 localhost、127.0.0.1 及内网私有 IP；白名单留空时允许任意公网域名（黑名单除外）。</p>
        <div class="setting-group" style="padding:14px 16px;display:grid;gap:12px">
          <label class="small-label">允许访问域名白名单（逗号或换行分隔，如 docs.python.org, github.com）
            <textarea id="net-allowed-domains" rows="2" class="setting-textarea" placeholder="留空则不限制公网域名">${esc((net.allowedDomains || []).join(', '))}</textarea>
          </label>
          <label class="small-label">禁止访问域名黑名单（逗号或换行分隔）
            <textarea id="net-blocked-domains" rows="2" class="setting-textarea" placeholder="例如：internal.corp">${esc((net.blockedDomains || []).join(', '))}</textarea>
          </label>
          <div class="row" style="gap:12px;flex-wrap:wrap;align-items:end">
            <label class="small-label">请求超时（秒）<input id="net-timeout-sec" class="setting-num" type="number" min="2" max="60" value="${Math.round((net.timeoutMs || 15000) / 1000)}"></label>
            <label class="small-label">单页最大读取（KB）<input id="net-max-kb" class="setting-num" type="number" min="16" max="2048" value="${Math.round((net.maxFetchBytes || 524288) / 1024)}"></label>
            <button type="button" class="btn primary" data-action="save-network-form">保存网络配置</button>
          </div>
        </div>
      </section>
    </div>`;
  } else if (tab === 'mcp') {
    const servers = Array.isArray(ui.mcpServers) ? ui.mcpServers : [];
    const skState = ui.skillsState || { globalDirs: [], extraDirs: [], skills: [] };
    const skills = Array.isArray(skState.skills) ? skState.skills : [];
    contentHtml = `<div class="settings-inner">
      <header class="settings-header">
        <h1>MCP 与技能</h1>
        <p>为 Personal Agent 动态挂载社区或本地 MCP Server，并自动扫描全局/项目目录内的 SKILL.md 技能包。</p>
      </header>
      <section class="setting-section">
        <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px">
          <h2 class="setting-section-title">MCP 扩展服务</h2>
          <button type="button" class="btn primary tiny" data-action="open-mcp-modal">＋ 添加 MCP 服务</button>
        </div>
        <p class="setting-section-desc">保存后下一轮主控对话立即生效，无需重启应用；被派出的工位不会越权继承个人 MCP。</p>
        <div class="setting-group">
          ${servers.length ? servers.map(srv => `
            <div class="setting-row">
              <div class="setting-row-text">
                <strong>${esc(srv.name)} <span class="badge">${esc(srv.transport)}</span></strong>
                <span class="mono">${esc(srv.transport === 'stdio' ? [srv.command, ...(srv.args || [])].join(' ') : (srv.url || ''))}</span>
              </div>
              <div class="setting-control row" style="gap:8px">
                <button type="button" class="toggle-switch" data-action="toggle-mcp-server" data-id="${esc(srv.id)}" aria-pressed="${srv.enabled !== false}" aria-label="${esc(srv.name)}"></button>
                <button type="button" class="ip-btn" data-action="open-mcp-modal" data-id="${esc(srv.id)}">编辑</button>
                <button type="button" class="ip-btn danger" data-action="remove-mcp-server" data-id="${esc(srv.id)}">移除</button>
              </div>
            </div>`).join('')
            : settingRow('尚未配置外部 MCP 服务', '点击右上角「＋ 添加 MCP 服务」，支持 Stdio 本地进程与 HTTP / SSE 远端服务。', badge('未配置'))}
        </div>
      </section>
      <section class="setting-section">
        <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px">
          <h2 class="setting-section-title">已发现技能包（Skills）</h2>
          <button type="button" class="btn tiny" data-action="refresh-skills">重新扫描</button>
        </div>
        <p class="setting-section-desc">默认扫描数据目录、~/.agents/skills、~/.ai-room/skills 及当前工作区 .ai-room/skills 下的 */SKILL.md；启用后主控会按需调用 read_skill 加载。</p>
        <div class="setting-group">
          ${skills.length ? skills.map(sk => `
            <div class="setting-row">
              <div class="setting-row-text">
                <strong>${esc(sk.name)} <span class="badge ${sk.source === 'workspace' ? 'mint' : ''}">${esc(sk.source === 'workspace' ? '项目' : sk.source === 'extra' ? '自定义' : '全局')}</span></strong>
                <span>${esc(sk.description)}</span>
                <span class="small mono muted">${esc(sk.path)}</span>
              </div>
              <div class="setting-control">
                <button type="button" class="toggle-switch" data-action="toggle-skill" data-id="${esc(sk.id)}" data-enabled="${sk.enabled ? '1' : '0'}" aria-pressed="${sk.enabled}" aria-label="${esc(sk.name)}"></button>
              </div>
            </div>`).join('')
            : settingRow('暂未扫描到 SKILL.md', '可在下方添加自定义技能目录，或将包含 SKILL.md 的目录放入 ~/.agents/skills。', badge('0 个'))}
          ${settingRow('额外技能扫描目录', '每行或用逗号分隔一个目录路径，用于挂载你的团队或第三方技能库。', `
            <div class="row" style="gap:8px;align-items:center">
              <input id="skill-extra-dirs" class="setting-input" type="text" value="${esc((skState.extraDirs || []).join(', '))}" placeholder="/path/to/skills">
              <button type="button" class="btn tiny" data-action="save-skill-dirs">保存目录</button>
            </div>`)}
        </div>
      </section>
    </div>`;
  } else if (tab === 'memory') {
    const mem = ui.personalMemory || { content: '', updatedAt: null };
    contentHtml = `<div class="settings-inner">
      <header class="settings-header">
        <h1>长期记忆</h1>
        <p>保存在这里的工作习惯、身份说明与常用约束会自动带入每一次 Personal Agent 对话；助手也可通过 save_memory 主动更新。</p>
      </header>
      <section class="setting-section">
        <h2 class="setting-section-title">长期偏好记忆</h2>
        <div class="setting-group" style="padding:14px 16px;display:grid;gap:10px">
          <textarea id="personal-memory-input" rows="10" maxlength="8000" class="setting-textarea" placeholder="例如：&#10;- 所有代码解释用简洁中文，默认不要创建演示数据&#10;- 提交前必须运行 pnpm check 与 pnpm test">${esc(mem.content || '')}</textarea>
          <div class="row" style="justify-content:space-between;align-items:center">
            <span class="small muted">${mem.updatedAt ? `最近保存：${esc(new Date(mem.updatedAt).toLocaleString())}` : '尚未保存长期记忆'}（上限 8000 字，自动脱敏已知密钥）</span>
            <button type="button" class="btn primary" data-action="save-personal-memory">保存记忆</button>
          </div>
        </div>
      </section>
    </div>`;
  } else if (tab === 'permissions') {
    const permChoices = [
      { id: 'ask', iconName: 'shield', title: '请求批准', desc: '你核对每一项文件改动。主控不会替成员批准写入或命令。', danger: false },
      { id: 'auto-edit', iconName: 'terminal', title: '帮我批准', desc: '允许助手编辑文件。分工后，主控可代批任务范围内的小改动，写入时保留恢复点。终端命令仍需你批准。', danger: false },
      { id: 'full-auto', iconName: 'alert', title: '全自动', desc: '限独立 Git 工作树。助手可自动编辑和执行允许的命令。分工后，主控也能代批受限检查。普通目录默认用「帮我批准」。', danger: true },
    ];
    contentHtml = `<div class="settings-inner">
      <header class="settings-header">
        <h1>权限与审批</h1>
        <p>选择哪些事可以交给助手，哪些要等你确认。</p>
      </header>
      <section class="setting-section">
        <h2 class="setting-section-title">默认执行权限</h2>
        <p class="setting-section-desc">只影响新对话。可在输入框下方单独切换，已派发任务的权限不会随之提高。</p>
        <div class="perm-mode-list" role="radiogroup" aria-label="默认执行权限">
          ${permChoices.map(c => `<button type="button" class="perm-mode-card ${defaultPerm === c.id ? 'active' : ''} ${c.danger ? 'danger' : ''}" data-action="set-default-permission" data-val="${c.id}" role="radio" aria-checked="${defaultPerm === c.id}">
            <span class="perm-mode-icon">${icon(c.iconName)}</span>
            <span class="perm-mode-copy">
              <strong>${esc(c.title)}</strong>
              <span>${esc(c.desc)}</span>
            </span>
            <span class="perm-mode-check">${defaultPerm === c.id ? '✓' : ''}</span>
          </button>`).join('')}
        </div>
        <div class="setting-group" style="margin-top:12px">
          ${settingRow('文件写入保护', defaultPerm==='ask'?'成员提交改动后，你可以在主对话里看差异并决定是否写入。':'登录、权限、数据或大范围改动，以及主控拿不准的操作，都交给你。你也可以说「这份文件我亲自审批」。', badge(defaultPerm==='ask'?'你来审批':'主控逐项审查','mint'))}
          ${settingRow('终端命令审批策略', defaultPerm==='full-auto'?'主控只能替成员批准 Node 版本查询和语法检查。其他允许执行的命令仍需你确认。':defaultPerm==='ask'?'你决定是否执行命令。无人值守的成员不能自动放行命令。':'成员请求执行命令时，需要你在主对话里单次批准。', badge(defaultPerm==='full-auto'?'仅限受控检查':'不代批命令'))}
          ${settingRow('审批记录', '展开主对话中的「审批记录」，可以查看操作、批准人和判断依据。正式验收与合并由你决定。', badge('保留记录','mint'))}
        </div>
      </section>
      <section class="setting-section">
        <h2 class="setting-section-title">执行护栏与超时（可选 · 0 表示不限）</h2>
        <div class="setting-group">
          ${settingRow('单轮最大工具步数', '现代 Harness 默认 0（不限，内部防死循环熔断）；如需手动限步可填 1–500。', `<input class="setting-num" type="number" min="0" max="500" value="${hs.maxStepsPerRun ?? 0}" data-change="harness-field" data-key="maxStepsPerRun">`)}
          ${settingRow('单轮 Token 预算', '0 表示不限累计用量，标准模式支持自动压缩上下文；填正整数则在达到累计 Token 后停步并保留阶段总结。', `<input class="setting-num" type="number" min="0" max="5000000" step="10000" value="${hs.maxTokensPerRun ?? 0}" data-change="harness-field" data-key="maxTokensPerRun">`)}
          ${settingRow('单轮时间预算（分钟）', '单轮最长连续运行时长，默认 30 分钟；填 0 表示不限（0–240）。', `<input class="setting-num" type="number" min="0" max="240" value="${hs.maxMinutesPerRun ?? 30}" data-change="harness-field" data-key="maxMinutesPerRun">`)}
          ${settingRow('命令超时上限（秒）', '单条终端命令运行超过该时长后自动中断（5–600，默认 120 秒）。', `<input class="setting-num" type="number" min="5" max="600" value="${Math.round((hs.commandTimeoutMs || 120000) / 1000)}" data-change="harness-field" data-key="commandTimeoutSec">`)}
        </div>
      </section>
      <section class="setting-section">
        <h2 class="setting-section-title">已挂载的 Harness 工具集</h2>
        <div class="setting-group">
          ${settingRow('list_workspace_files', '列出授权目录内的安全文件，自动跳过 .git 与敏感密钥文件。', badge('只读', 'mint'))}
          ${settingRow('read_workspace_file', '读取文件正文并校验 SHA-256 基线哈希。', badge('只读', 'mint'))}
          ${settingRow('search_workspace', '工作区全文关键词检索，自动排除敏感文件。', badge('只读', 'mint'))}
          ${settingRow('git_readonly', '只读执行 git status / diff / log。', badge('只读', 'mint'))}
          ${settingRow('propose_file_change', '成员提交逐行差异，按权限由你或主控批准。写入前核对版本。', badge('按权限审批', 'amber'))}
          ${settingRow('run_command', '执行前核对会话权限和工作目录。成员的命令还受分工范围限制。', badge('按权限审批', 'amber'))}
          ${settingRow('web_search', '通过可配置搜索引擎联网检索实时资料（受网络总开关控制）。', badge('个人助手', 'mint'))}
          ${settingRow('fetch_url', '读取网页正文或 JSON，内置 SSRF 拦截与域名黑白名单保护。', badge('个人助手', 'mint'))}
          ${settingRow('read_skill', '按需读取已启用的 SKILL.md 专业技能指南。', badge('个人助手', 'mint'))}
          ${settingRow('save_memory', '保存跨会话的长期偏好与规则到个人记忆。', badge('个人助手', 'mint'))}
        </div>
        <p class="setting-section-desc">助手默认独立处理。你要求分工后，由主控选人、分配职责并汇总，AI ROOM 负责调度。工位只能汇报和交付自己的任务。</p>
        <div class="setting-group">
          ${settingRow('list_roles', '列出可派遣的角色、各自的引擎以及是否还能再派遣。', badge('助手专用'))}
          ${settingRow('dispatch_task', '把任务派给某个角色在后台执行，可指定目录与权限模式（不得高于当前会话）。', badge('助手专用'))}
          ${settingRow('list_tasks', '列出已派遣的任务及其状态。', badge('助手专用'))}
          ${settingRow('get_task', '查询某个派遣任务的状态、输出与失败原因。', badge('助手专用'))}
          ${settingRow('cancel_task', '取消一个派遣任务。', badge('助手专用'))}
          ${settingRow('report_progress', '执行中的任务汇报进度。', badge('助手专用'))}
          ${settingRow('complete_task', '提交最终摘要与产物，标记任务完成。', badge('助手专用'))}
        </div>
      </section>
    </div>`;
  } else if (tab === 'environment') {
    const pendingCmds = (ui.allCommandApprovals || []).filter(c => c.status === 'pending').length;
    const pendingDiffs = (ui.allChangesets || []).filter(c => c.status === 'pending' || c.status === 'conflict').length;
    contentHtml = `<div class="settings-inner">
      <header class="settings-header">
        <h1>环境与内核</h1>
        <p>本地常驻 Daemon 守护进程、IPC 通道与安全边界诊断。</p>
      </header>
      <section class="setting-section">
        <h2 class="setting-section-title">本地运行时</h2>
        <div class="setting-group">
          ${settingRow('守护进程 PID', '所有会话状态与审批记录持久化于本机 SQLite WAL。', `<code class="kbd-chip">PID ${esc(String(ui.daemon?.pid || '—'))}</code>`)}
          ${settingRow('本地 IPC 通道', '桌面端与 CLI 通过受限权限 Unix Socket 共享同一内核。', `<span class="small mono muted">${esc(ui.daemon?.socketPath || '—')}</span>`)}
          ${settingRow('当前活跃线路', '当前正在使用的模型提供方与默认执行引擎。', `<span class="small mono">${esc(`${prof.provider} · ${prof.modelId}`)}</span>`)}
          ${settingRow('运行状态与待审闸门', '活跃执行数与尚未处理的命令 / Diff 审批数量。', `<span class="small muted">运行中 ${ui.daemon?.activeRuns ?? 0} · 待批命令 ${pendingCmds} · 待审 Diff ${pendingDiffs}</span>`)}
        </div>
      </section>
      <section class="setting-section">
        <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px">
          <h2 class="setting-section-title">本机外部 CLI 检测</h2>
          ${btn('重新检测', 'refresh-cli-status', { className: 'tiny' })}
        </div>
        <div class="setting-group">
          ${Array.isArray(ui.cliStatus) && ui.cliStatus.length
            ? ui.cliStatus.map(cli => {
                const statusBadge = cli.runnable
                  ? badge(cli.source === 'bundled' ? '可用（内置适配器）' : `可用 · ${cli.version || '已安装'}`, 'mint')
                  : cli.installed
                    ? badge(`已安装 · ${cli.version || '待后续阶段接入'}`, 'amber')
                    : badge('未安装');
                const sandboxTag = cli.sandboxSupport === 'native-os' ? '原生 OS 沙箱' : cli.sandboxSupport === 'acp-permission-gate' ? 'ACP 审批闸' : '无沙箱';
                const detailLine = [
                  cli.binaryPath ? cli.binaryPath : `未在 PATH 中找到 ${cli.binaryName}`,
                  !cli.engine ? cli.authHint : cli.hasLocalAuth ? '检测到本机登录配置' : '无本机登录态',
                  sandboxTag,
                ].join(' · ');
                return settingRow(cli.label, detailLine, statusBadge);
              }).join('')
            : settingRow('正在探测本机 CLI', '点击右上角「重新检测」扫描本机 codex / claude / gemini / opencode / agy / dsh 安装状态。', badge('等待探测'))}
        </div>
      </section>
      <section class="setting-section">
        <h2 class="setting-section-title">安全边界</h2>
        <div class="setting-group">
          ${settingRow('敏感文件拦截', 'Broker 默认拒绝读取 .env、*.pem、*.key、id_rsa 等密钥文件。', badge('已启用', 'mint'))}
          ${settingRow('命令环境变量脱敏', 'run_command 仅传入最小运行环境，自动剥离所有 API Key。', badge('已启用', 'mint'))}
          ${settingRow('外部 CLI 环境变量白名单', 'ACP 及外部 CLI 子进程仅继承最小安全白名单（保留登录目录，剥离宿主机无关密钥），禁用虚假 FS 代理能力。', badge('白名单脱敏', 'mint'))}
          ${settingRow('外部 CLI MCP 进度桥接', '向非只读 ACP 外部 CLI 注入仅限当前会话的 report_progress / complete_task MCP 桥接，禁止跨会话或越权审批。', badge('会话隔离', 'mint'))}
          ${settingRow('只读引擎与房间讨论硬隔离', 'readonly 引擎与房间讨论在审批闸硬拦截命令与直接写入，并锁定只读权限。', badge('硬拦截', 'mint'))}
          ${settingRow('密钥存储方式', 'Provider 凭据保存在本机加密保险箱中，不写入任务账本。', badge('加密 Vault', 'mint'))}
        </div>
      </section>
    </div>`;
  } else if (tab === 'sessions') {
    const counts = ui.trashState?.counts || { archived: 0, deleted: 0 };
    const demoCount = ui.sessions.filter(t => t.provider === 'demo').length;
    contentHtml = `<div class="settings-inner">
      <header class="settings-header">
        <h1>会话列表与存储</h1>
        <p>管理活跃会话、已归档历史与回收站数据。</p>
      </header>
      <section class="setting-section">
        <div class="setting-group">
          ${settingRow('活跃会话', '当前在左侧主控与办公室中显示的全部会话。', `<strong>${ui.sessions.length} 条</strong>`)}
          ${settingRow('已归档会话', '只读保存，不再触发审批提醒，可随时恢复。', `<strong>${counts.archived} 条</strong>`)}
          ${settingRow('回收站', '可随时恢复，清空后将从本地 SQLite 永久移除。', `<span class="row"><strong>${counts.deleted} 条</strong>${counts.deleted ? btn('清空回收站', 'trash-clear', { className: 'danger' }) : ''}</span>`)}
          ${demoCount > 0 ? settingRow('历史演示对话', '检测到之前演示模式创建的旧对话，可一键移入回收站。', btn(`清理 ${demoCount} 条演示对话`, 'clean-demo-tasks', { className: 'danger' })) : ''}
        </div>
      </section>
    </div>`;
  } else if (tab.startsWith('project:')) {
    const wsId = tab.slice(8);
    const ws = ui.workspaces.find(w => w.id === wsId);
    if (!ws) {
      contentHtml = `<div class="settings-inner"><header class="settings-header"><h1>项目已移除</h1><p>请选择左侧其他项目或设置项。</p></header></div>`;
    } else {
      const wsSessions = ui.sessions.filter(t => t.workspaceId === ws.id);
      contentHtml = `<div class="settings-inner">
        <header class="settings-header">
          <h1>${esc(ws.displayName)}</h1>
          <p class="mono">${esc(ws.realPath)}</p>
        </header>
        <section class="setting-section">
          <h2 class="setting-section-title">项目工作区设置</h2>
          <div class="setting-group">
            ${settingRow('目录路径', 'Agent 的文件读写与受控命令均严格限定在该目录边界内。', desktopBridge ? btn('在访达中显示', 'reveal-native-dir', { id: ws.id }) : `<span class="small mono muted">${esc(ws.platform)}</span>`)}
            ${settingRow('工作区权限', '每个会话可以单独选权限。分工后，成员的修改按主控已获授权逐项审查。', badge('按会话授权', 'mint'))}
            ${settingRow('关联活跃会话', '当前归属于该项目的对话数量。', `<strong>${wsSessions.length} 条</strong>`)}
            ${settingRow('设为当前默认工作区', '新建主控对话时自动绑定此目录。', btn(ui.selectedWorkspaceId === ws.id ? '已选中' : '选用此项目', 'select-workspace', { id: ws.id, className: ui.selectedWorkspaceId === ws.id ? 'accent' : 'primary' }))}
            ${settingRow('从项目列表移除', '仅从 AI ROOM 移除登记，绝不会删除本地磁盘文件。', btn('移除项目', 'remove-workspace', { id: ws.id, className: 'danger' }))}
          </div>
        </section>
      </div>`;
    }
  }

  const visibleCoreTabs = coreTabs.filter(([, label, kw]) => !q || settingsMatchesQuery(`${label} ${kw}`, q));
  const visibleWorkspaces = ui.workspaces.filter(w => !q || settingsMatchesQuery(`${w.displayName} ${w.realPath}`, q));
  const itemHits = settingsItemHits(q);
  const totalSessions = ui.sessions.length + (ui.trashState?.counts?.archived || 0) + (ui.trashState?.counts?.deleted || 0);

  return `<div class="settings-page">
    <aside class="settings-nav" aria-label="设置导航">
      <div class="settings-search-wrap">
        ${icon('search')}
        <input id="settings-search" class="settings-search" type="search" value="${esc(ui.settingsQuery)}" placeholder="搜索设置项" autocomplete="off">
      </div>
      ${itemHits.length
        ? `<div class="settings-nav-group">设置项</div>${itemHits.map(h =>
            `<button type="button" class="settings-tab-btn settings-hit-btn" data-action="settings-jump" data-id="${h.tab}" data-label="${esc(h.label)}"><span>${esc(h.label)}</span><em>${esc(SETTINGS_TAB_NAMES[h.tab])}</em></button>`).join('')}`
        : q && !visibleCoreTabs.length && !visibleWorkspaces.length ? '<p class="settings-nav-empty">没有匹配的设置项</p>' : ''}
      <div class="settings-nav-group">设置</div>
      ${visibleCoreTabs.map(([id, label]) =>
        `<button type="button" class="settings-tab-btn ${tab === id ? 'active' : ''}" data-action="settings-tab" data-id="${id}">${icon(({general:'settings',appearance:'cards',shortcuts:'terminal',notifications:'alert',models:'layers',network:'globe',mcp:'plug',memory:'db',permissions:'shield',environment:'box'})[id]||'panel')}<span>${esc(label)}</span></button>`).join('')}
      <div class="settings-nav-group">项目列表</div>
      ${visibleWorkspaces.length
        ? visibleWorkspaces.map(w => `<button type="button" class="settings-tab-btn ${tab === `project:${w.id}` ? 'active' : ''}" data-action="settings-tab" data-id="project:${esc(w.id)}" title="${esc(w.realPath)}"><span>${esc(w.displayName)}</span></button>`).join('')
        : `<button type="button" class="settings-tab-btn" data-action="open-workspace"><span>＋ 添加本地项目…</span></button>`}
      <div class="settings-nav-group">未归属项目</div>
      <button type="button" class="settings-tab-btn ${tab === 'sessions' ? 'active' : ''}" data-action="settings-tab" data-id="sessions"><span>会话列表</span><em>${totalSessions}</em></button>

      <div class="settings-nav-foot">
        <button type="button" class="settings-profile-pill" data-action="settings-tab" data-id="appearance" title="切换主控角色">
          <img src="${esc(avatarUrlFor(leadChar.id, 'avatar'))}" alt="">
          <span><strong>${esc(leadChar.name)}</strong><small>${esc(prof.provider === 'demo' ? '演示模式' : prof.modelId)}</small></span>
        </button>
        <button type="button" class="settings-tab-btn" data-action="nav" data-id="${ui.activeSessionId ? 'session' : stage() === 'office' ? 'office' : 'home'}"><span>← 返回${stage() === 'office' ? '工作台' : '助手'}</span></button>
      </div>
    </aside>
    <div class="settings-content">${contentHtml}</div>
  </div>`;
}

function mountSettingsModelsForm() {
  const host = document.getElementById('settings-models-host');
  if (!host) return;
  mountServiceManager(host, () => {
    ui.discoveredModels = [];
  });
}

function openModelDisplay(initialId) {
  const services=stationServices(), ids=Object.keys(services);
  if(!ids.length){openProviderModal();return}
  let sid=ids.includes(initialId)?initialId:ids[0];
  const drafts=new Map(),changed=new Set();
  const prefs=()=>{
    if(!drafts.has(sid))drafts.set(sid,structuredClone(displayPrefs(sid)));
    return drafts.get(sid);
  };
  openModal('型号展示',`<section class="display-manager">
    <nav class="fan-engines">${ids.map(id=>`<button type="button" data-display-tab="${esc(id)}">${esc(stationLabel(id))}</button>`).join('')}</nav>
    <div class="display-controls"><input type="search" placeholder="搜索型号或角色" aria-label="搜索全部型号">
      <select aria-label="按展示状态筛选"><option value="">全部</option><option value="priority">优先</option><option value="normal">普通</option><option value="hidden">隐藏</option></select>
      <button type="button" class="btn" data-display-refresh>刷新</button></div>
    <div class="display-bar"><label><input type="checkbox" data-only-priority> 只看优先</label><span data-summary></span></div>
    <div class="display-list"></div>
    <small data-display-note aria-live="polite"></small>
    <footer><button type="button" class="btn" data-display-reset>重置此工位</button>
      <button type="button" class="btn primary" data-display-save>保存展示偏好</button></footer>
  </section>`,true);
  const root=dialog.querySelector('.display-manager');
  const get=q=>root.querySelector(q), list=get('.display-list'),search=get('input[type=search]'),filter=get('select'),only=get('[data-only-priority]');
  const labels={priority:'优先',normal:'普通',hidden:'隐藏'};
  function paint(reset=false){
    if(!root.isConnected)return;
    const pref=prefs(),svc=services[sid],key=endpointKey(sid,svc);
    const loading=stationRequests.has(key);
    const q=search.value.trim().toLowerCase();
    const rows=stationRows(sid,svc);
    const status=mid=>pref.hidden.includes(mid)?'hidden':pref.priority.includes(mid)?'priority':'normal';
    const priority=rows.filter(row=>status(row.modelId)==='priority').length;
    const hidden=rows.filter(row=>status(row.modelId)==='hidden').length;
    for(const tab of root.querySelectorAll('[data-display-tab]'))tab.setAttribute('aria-pressed',String(tab.dataset.displayTab===sid));
    only.checked=pref.onlyPriority;
    get('[data-summary]').textContent=`展示 ${pref.onlyPriority?priority:rows.length-hidden} / ${rows.length}　优先 ${priority}　隐藏 ${hidden}`;
    get('[data-display-refresh]').disabled=loading;
    get('[data-display-note]').textContent=loading?'正在获取这个工位的型号…':stationErrors.get(key)||
      (pref.onlyPriority&&!priority?'还没有优先型号，当前工位的选牌列表将为空。':'优先型号按选择顺序置顶。隐藏不删除配置，也不改变已有会话。');
    const filtered=rows.filter(row=>handMatches(row,q)&&(!filter.value||status(row.modelId)===filter.value));
    list.innerHTML=filtered.map(row=>{
      const mid=row.modelId,family=cardFamily(mid),state=status(mid);
      const name=row.name!==mid?row.name:family?getCharacter(family,mid).name:mid.split('/').pop();
      return `<div class="display-item" data-mid="${esc(mid)}">
        ${family?avatar(family,'avatar',mid):`<span class="display-letter">${esc(modelMonogram(mid).letter)}</span>`}
        <div><strong>${esc(name)}</strong><small title="${esc(mid)}">${esc(mid)}</small></div>
        <div class="display-options" role="group" aria-label="${esc(mid)}">${Object.entries(labels).map(([k,v])=>`<button type="button" data-visibility="${k}" aria-pressed="${state===k}">${v}</button>`).join('')}</div>
      </div>`;
    }).join('')||`<p class="hand-empty">${loading?'正在读取型号…':'没有匹配的型号'}</p>`;
    if(reset)list.scrollTop=0;
  }
  function load(force=false){
    const job=loadStation(sid,force);
    paint(true);job.then(()=>paint());
  }
  search.oninput=filter.onchange=()=>paint(true);
  only.onchange=()=>{prefs().onlyPriority=only.checked;changed.add(sid);paint()};
  root.onclick=async e=>{
    const button=e.target.closest('button');if(!button)return;
    const d=button.dataset;
    if(d.displayTab){
      sid=d.displayTab;search.value='';filter.value='';load();return;
    }
    if(d.visibility){
      const mid=button.closest('[data-mid]').dataset.mid, pref=prefs();
      if(button.getAttribute('aria-pressed')==='true')return;
      for(const k of ['priority','hidden'])pref[k]=pref[k].filter(id=>id!==mid);
      if(d.visibility!=='normal')pref[d.visibility].push(mid);
      changed.add(sid);paint();
    }else if('displayRefresh' in d)load(true);
    else if('displayReset' in d){
      drafts.set(sid,{priority:[],hidden:[],onlyPriority:false});changed.add(sid);filter.value='';search.value='';paint(true);
    }else if('displaySave' in d){
      button.disabled=true;
      try{
        if(changed.size){
          const patch=Object.fromEntries([...changed].map(id=>[id,drafts.get(id)]));
          ui.appPrefs=await rpc('settings.updateApp',{modelDisplay:patch});
        }
        dialog.close();
        if(ui.view!=='settings')render();
        toast('已保存型号展示偏好');
      }catch(err){button.disabled=false;get('[data-display-note]').textContent=err.message}
    }
  };
  load();
}

function openProviderModal() {
  ui.view = 'settings';
  ui.settingsTab = 'models';
  ui.settingsEngine = null;
  ui.modelFanOpen = false;
  render();
}

function mountServiceManager(host, onSaved) {
  const gateway = 'http://127.0.0.1:3425/v1';
  const presets = [
    ['magpie', '本地网关', 'openai', 'chat', gateway],
    ['magpie-responses', '本地网关 · Responses', 'openai', 'responses', gateway],
    ['magpie-anthropic', '本地网关 · Anthropic', 'anthropic', 'anthropic', gateway],
    ['deepseek', 'DeepSeek', 'openai', 'chat', 'https://api.deepseek.com/v1'],
    ['openai', 'OpenAI', 'openai', 'responses', ''],
    ['anthropic', 'Anthropic', 'anthropic', 'anthropic', ''],
  ];
  const page = ui.settingsEngine;
  const ep = enginePages().find(p=>p.id===page);
  const modes = ep?.modes;
  const initial = modes?.[0] || page;
  let engine = initial;
  const isExternalCli = Boolean(ep?.isExternalCli);
  const allowedProviders = ep?.supportedProviders?.length ? ep.supportedProviders : ['openai', 'anthropic'];
  const singleProvider = allowedProviders.length === 1 ? allowedProviders[0] : null;
  const savedServices = ui.providers.services || {};
  const compatible = presets.filter(([, , provider]) => allowedProviders.includes(provider));
  const services = new Map(compatible.map(([id, name, provider, protocol, baseUrl]) => {
    const prefix = initial.replace(':','-') + '-' + id;
    let key = [id, prefix, ...(modes || []).map(m=>m+'-'+id)].find(k=>savedServices[k] && engineGroup(savedServices[k].engine)===page) || prefix;
    if (savedServices[key] && engineGroup(savedServices[key].engine)!==page) key = 'new-'+crypto.randomUUID();
    return [key, { id: key, name, provider, protocol, baseUrl, modelId: '', models: {}, engine }];
  }));
  for (const [id, saved] of Object.entries(ui.providers.services || {})) {
    if (saved.provider === 'demo' || engineGroup(saved.engine) !== page) continue;
    services.set(id, { ...services.get(id), ...structuredClone(saved),name:saved.name?.replace(/magpie/ig,'本地网关')||'自定义连接',
      protocol: saved.provider === 'openai' ? saved.generation?.apiFormat || 'responses' : saved.provider });
  }
  const localId=isExternalCli?Object.keys(ui.providers.localStations||{}).find(key=>key.startsWith('@local/')&&ui.providers.localStations[key].engine===initial):undefined;
  const localPreset=localId && [...services.values()].find(s=>!s.baseUrl&&!savedServices[s.id]&&s.provider===ui.providers.localStations[localId].provider);
  if(localPreset)localPreset.name=engineLabel(initial)+' · 本机登录';
  let id = [ui.settingsService[page], ui.providers.activeService, ...Object.keys(savedServices),localPreset?.id].find(key => services.has(key))
    || services.keys().next().value;
  let revision = 0;
  let catalog = [];
  const drafts = new Map();
  host.innerHTML = `<div class="service-manager">
    <aside><div class="svc-heading"><strong>服务商</strong><button class="icon-button" type="button" id="add-service" aria-label="添加服务商">＋</button></div><nav id="service-list"></nav></aside>
    <form id="service-detail" class="provider-form"></form></div>`;
  const form = host.querySelector('form');
  const f = form.elements;
  const nav = host.querySelector('#service-list');
  function renderNav() {
    nav.innerHTML = [...services.values()].map(s => `<button type="button" data-service="${esc(s.id)}" aria-pressed="${s.id === id}">
      <b>${s.baseUrl ? icon('globe') : brandMark(({'acp:claude':'anthropic','acp:codex':'openai','acp:gemini':'google'})[s.engine])||icon('terminal')}</b><span>${esc(s.name)}<small>${esc([s.id === ui.providers.activeService ? '正在使用' : s.protocol,modeName(s.engine)].filter(Boolean).join(' · '))}</small></span></button>`).join('');
  }
  function generation() {
    const result = {};
    if (isExternalCli) return result;
    for (const key of ['maxTokens','temperature','contextWindow']) if (f[key]?.value !== '' && f[key]) result[key] = Number(f[key].value);
    if (!f.effort.disabled && f.effort.value) result.reasoningEffort = f.effort.value;
    return result;
  }
  function stash() {
    if (!f.name) return;
    const s = services.get(id);
    Object.assign(s,{ name:f.name.value, protocol:f.protocol.value, baseUrl:f.baseUrl.value, engine, modelId:f.modelId.value.trim() });
    drafts.set(id, f.apiKey.value);
    if (s.modelId) s.models = {...s.models, [s.modelId]:generation()};
  }
  function showModel() {
    const s = services.get(id);
    if (isExternalCli) return;
    const item = catalog.find(m=>m.id === f.modelId.value);
    const opts = Object.hasOwn(s.models, f.modelId.value) ? s.models[f.modelId.value] :
      f.modelId.value === s.modelId ? s.generation || {} : {};
    f.contextWindow.value = opts.contextWindow ?? item?.context ?? '';
    f.maxTokens.value = opts.maxTokens ?? '';
    f.maxTokens.placeholder = /^http:\/\/(?:127\.0\.0\.1|localhost):3425(?:\/v1)?\/?$/i.test(f.baseUrl.value.trim()) ? '16384' : '4096';
    f.maxTokens.title = item?.maxOutput ? '服务端最大输出：' + item.maxOutput : '';
    f.temperature.value = opts.temperature ?? '';
    let levels = item?.levels?.length ? item.levels : engine === 'pi' ? ['none','minimal','low','medium','high','xhigh'] : ['low','medium','high'];
    if (f.protocol.value === 'chat') levels = levels.filter(level => level !== 'ultra');
    if (engine !== 'pi' && f.protocol.value === 'anthropic') levels = levels.filter(level => ['low','medium','high'].includes(level));
    f.effort.replaceChildren(new Option('模型默认', ''), ...levels.map(x=>new Option(x,x)));
    const supportsEffort = engine === 'pi' || (f.protocol.value === 'anthropic'
      ? /^claude-(?:sonnet|opus)-4-[6-9](?:-|$)/i.test(f.modelId.value)
      : Boolean(f.baseUrl.value.trim()) || (/^(?:o[134]|gpt-5)(?:[.-]|$)/i.test(f.modelId.value) && !/chat|pro(?:-|$)/i.test(f.modelId.value)));
    f.effort.disabled = !supportsEffort;
    if (!supportsEffort) f.effort.replaceChildren(new Option('当前模型使用默认值', ''));
    if (supportsEffort && opts.reasoningEffort && levels.includes(opts.reasoningEffort)) f.effort.value = opts.reasoningEffort;
  }
  function rows() {
    const s = services.get(id);
    const all = new Map(catalog.map(m=>[m.id,m]));
    for (const key of Object.keys(s.models)) if (!all.has(key)) all.set(key,{id:key,name:key});
    const query = f.filter.value.trim().toLowerCase();
    const matches = [...all.values()].filter(m=>(m.id + ' ' + (m.name || '')).toLowerCase().includes(query));
    form.querySelector('[data-count]').textContent = all.size;
    form.querySelector('.model-rows').innerHTML = matches.map(m=>`<button type="button" data-model="${esc(m.id)}" aria-pressed="${f.modelId.value === m.id}">
      <span><strong>${esc(m.name || m.id)}</strong><small>${esc(m.id)}</small></span>
      <i>${[m.context && Intl.NumberFormat('en',{notation:'compact'}).format(m.context),m.image && '图像',m.reasoning && '推理'].filter(Boolean).map(esc).join(' · ')}</i></button>`).join('') ||
      '<p class="muted small">没有匹配的模型，可手动添加。</p>';
  }
  async function discover() {
    const token = ++revision;
    const s = services.get(id);
    const hint = form.querySelector('[data-hint]');
    hint.textContent = '正在获取…';
    try {
      const native=isExternalCli&&!f.apiKey.value.trim()&&f.baseUrl.value.trim()===(savedServices[id]?.baseUrl||'')?
        (savedServices[id]?id:localId):null;
      const records = native?(stationServices()[native]?await loadStation(native,true):await rpc('station.models',{serviceId:native})):await rpc('provider.models',{serviceId:id,provider:f.protocol.value === 'anthropic' ? 'anthropic' : 'openai',baseUrl:f.baseUrl.value.trim(),apiKey:f.apiKey.value.trim()});
      if (token !== revision || !form.isConnected) return;
      if(native&&!records.length)throw new Error('未读取到工位型号，请检查本机登录或连接');
      catalog = records;

      hint.textContent = `已获取 ${records.length} 个模型`;
      const opts = generation();
      if (f.modelId.value) s.models = {...s.models,[f.modelId.value]:opts};
      showModel(); rows();
    } catch (err) {
      if (token === revision) hint.textContent = err.message + '。仍可手动添加。';
    }
  }
  function show() {
    revision++; catalog = [];
    ui.settingsService[page] = id;
    const s = services.get(id);
    engine = engineKind(s.engine) || initial;
    renderNav();
    form.innerHTML = `<h2>${esc(s.name)}</h2>
      ${modes ? `<details class="kernel-settings"><summary>高级设置 <span data-mode></span></summary>
        <label>执行模式<select name="kernel">${modes.map(m=>`<option value="${m}" ${m===engine?'selected':''}>${m==='pi'?'标准模式（Pi）':'轻量模式（Vercel AI SDK）'}</option>`).join('')}</select></label>
        <p data-kernel-info></p><p data-kernel-copy></p></details>` : ''}
      <fieldset><legend>连接方式</legend>
      <label>名称<input name="name" required value="${esc(s.name)}"></label>
      <label>API Key<input name="apiKey" type="password" autocomplete="off" placeholder="留空沿用该线路凭据，本地网关可留空"></label>
      <label>接口地址<input name="baseUrl" value="${esc(s.baseUrl || '')}" placeholder="官方服务可留空"></label>
      <label>协议<select name="protocol" ${singleProvider ? 'disabled' : ''}><option value="chat">OpenAI Chat Completions</option><option value="responses">OpenAI Responses</option><option value="anthropic">Anthropic Messages</option></select></label>
      ${initial==='acp:claude'?`<small data-route-note></small>`:ep?.supportsLocalLogin ? `<small>官方连接可沿用本机 ${esc(ep.label)} 登录。使用网关时填写其地址和凭据。</small>` : ''}</fieldset>
      <div class="svc-heading"><h3>模型 <small data-count></small></h3><div><button type="button" class="btn" id="list-models">获取模型列表</button> <button class="btn" type="button" id="add-model">＋ 添加</button></div></div>
      <input name="filter" type="search" aria-label="筛选模型" placeholder="按名称或模型 ID 筛选"><div class="model-rows"></div>
      <small data-hint aria-live="polite"></small>
      <fieldset><legend>选用模型与参数</legend>
      <label>模型 ID<input name="modelId" ${ep?.requiresModelId === false ? '' : 'required'} placeholder="${ep?.requiresModelId === false ? '留空使用 CLI 默认模型，或手动填写' : '从列表选择或手动填写'}"></label>
      ${isExternalCli ? '' : `<label>上下文窗口<input name="contextWindow" type="number" min="1" step="1" placeholder="自动估算"></label>
      <label>最大输出 tokens<input name="maxTokens" type="number" min="1" step="1" placeholder="4096"></label>
      <label>温度<input name="temperature" type="number" min="0" max="2" step="any" placeholder="模型默认"></label>
      <label>默认思考深度<select name="effort"></select></label>
      <small>角色卡的思考深度优先，采样参数取决于模型支持情况。</small>`}</fieldset>
      <div class="actions"><button type="submit" class="btn primary">保存配置</button><button type="submit" class="btn" value="activate">设为新对话默认</button>${Object.hasOwn(ui.providers.services || {}, id) ? '<button type="button" class="btn danger" id="delete-service">删除服务</button>' : ''}</div>`;
    f.protocol.value=s.protocol; f.modelId.value=s.modelId; f.apiKey.value=drafts.get(id)||'';
    function describeRoute(){
      if(initial!=='acp:claude')return;
      const gateway=!!f.baseUrl.value.trim();
      f.modelId.required=gateway;
      f.modelId.placeholder=gateway?'选择网关型号，或填写完整的模型 ID':'留空使用 CLI 默认型号';
      form.querySelector('[data-route-note]').textContent=gateway?
        '通过 Anthropic Messages 连接网关。可选择 DeepSeek、MiniMax 等网关型号，工具支持取决于所选模型。不会使用本机登录凭据。':
        '这里显示 Claude Code 登录可用的型号。其他厂商的型号请在服务商中选择「本地网关 · Anthropic」。';
    }
    describeRoute();
    function updateMode() {
      const fork = savedServices[id] && engineKind(savedServices[id].engine)!==engine;
      form.querySelector('[data-mode]').textContent = modeName(engine)+'模式';
      form.querySelector('[data-kernel-info]').textContent = engine==='pi'
        ? '适合长期项目、连续工具调用和主控调度，支持自动压缩上下文。'
        : '适合短问答、讨论和纪要。支持工具调用与派遣，不支持原生上下文压缩。';
      form.querySelector('[data-kernel-copy]').textContent = fork ? '将另存一条配置，原会话与已派任务继续使用原配置。相同接口可沿用密钥。' : '';
      form.querySelector('button[type="submit"]').textContent = fork ? '另存为'+modeName(engine)+'模式' : '保存配置';
    }
    if (modes) {
      updateMode();
      f.kernel.onchange=()=>{
        stash();
        engine=f.kernel.value;
        s.engine=engine;
        updateMode(); showModel(); renderNav();
      };
    }
    showModel(); rows();
    f.filter.oninput=rows;
    form.querySelector('#list-models').onclick=discover;
    form.querySelector('#add-model').onclick=()=>{stash(); f.modelId.value=''; showModel(); rows(); f.modelId.focus();};
    form.querySelector('#delete-service')?.addEventListener('click', () => {
      const current = services.get(id);
      openModal(`删除服务「${current.name}」？`, `<div class="stack-sm">
        <p class="small">会删除这个服务已保存的连接配置、模型列表和密钥，无法撤销。其他服务不受影响。</p>
        <div class="actions">${btn('取消', 'close-modal')}${btn('删除服务', 'confirm-delete-service', { id: current.id, className: 'danger' })}</div>
      </div>`);
    });
    form.querySelector('.model-rows').onclick=e=>{
      const button=e.target.closest('[data-model]'); if (!button) return;
      stash(); f.modelId.value=button.dataset.model; showModel(); rows();
    };
    f.modelId.onchange=()=>{ showModel(); rows(); };
    for (const field of [f.baseUrl,f.apiKey,f.protocol]) {
      // Changing the endpoint keeps the key the user typed: it is theirs to edit, not ours to wipe.
      field.oninput=()=>{ revision++; catalog=[]; describeRoute(); rows(); };
      field.onchange=()=>{ discover(); };
    }
    if (isExternalCli && (savedServices[id]||s===localPreset) || !ep?.supportsLocalLogin || s.baseUrl || s.hasApiKey) discover();
  }
  nav.onclick=e=>{const b=e.target.closest('[data-service]'); if(b && b.dataset.service!==id){stash();id=b.dataset.service;show();}};
  host.querySelector('#add-service').onclick=()=>{
    stash(); id='service-'+crypto.randomUUID(); services.set(id,{id,name:'自定义服务',protocol:singleProvider === 'anthropic' ? 'anthropic' : 'chat',models:{},baseUrl:'',engine:initial,modelId:''});show();f.name.select();
  };
  form.onsubmit=async e=>{
    e.preventDefault(); e.stopPropagation();
    try {
      stash(); const s=services.get(id);
      const provider=s.protocol==='anthropic'?'anthropic':'openai';
      const opts=generation();
      if(provider==='openai') opts.apiFormat=s.protocol;
      const activate = e.submitter?.value === 'activate';
      const fork = modes && savedServices[id] && engineKind(savedServices[id].engine)!==engine;
      const serviceId = fork ? 'service-'+crypto.randomUUID() : id;
      await rpc('provider.configure',{provider,activate,serviceId,serviceName:!fork&&savedServices[id]?.name?.replace(/magpie/ig,'本地网关')===s.name?savedServices[id].name:s.name,
        copyFromService:fork && !drafts.get(id) ? id : undefined,modelId:s.modelId,
        baseUrl:s.baseUrl || '',apiKey:drafts.get(id)||undefined,engine:s.engine,generation:opts,models:s.models});
      if(savedServices[id])stationCache.delete(endpointKey(id,savedServices[id]));
      ui.settingsService[page] = serviceId;
      if (activate) ui.draftExecution = null;
      if (onSaved) onSaved();
      await refreshAll(true); toast(activate ? `新对话将使用 ${s.name} · ${s.modelId}` : '已保存 '+s.name+' 的引擎配置');
    } catch(err){toast(err.message);}
  };
  show();
}

function openRenameSessionModal(session) {
  openModal('重命名会话', `<form class="stack-sm" data-form="rename-session" data-id="${esc(session.id)}">
    <label class="field"><span>新的会话标题</span><input name="title" required maxlength="120" value="${esc(session.title)}"></label>
    <div class="actions"><button type="submit" class="btn primary">保存标题</button></div>
  </form>`);
  const inp = dialog.querySelector('input[name="title"]');
  inp?.focus();
  inp?.select();
}

function openMoveSessionModal(session) {
  const chars = allCharacters();
  openModal('移动会话归属', `<form class="stack" data-form="move-session" data-id="${esc(session.id)}">
    <label class="field">
      <span>所属工作区${session.origin === 'room' ? '（房间讨论不绑定目录）' : ''}</span>
      <select name="workspaceId" ${session.origin === 'room' ? 'disabled' : ''}>
        <option value="" ${!session.workspaceId ? 'selected' : ''}>无目录对话（纯文本）</option>
        ${ui.workspaces.map(w => `<option value="${esc(w.id)}" ${session.workspaceId === w.id ? 'selected' : ''}>${esc(w.displayName)}</option>`).join('')}
      </select>
    </label>
    <label class="field">
      <span>角色形象</span>
      <select name="leadRoleId">
        ${chars.map(ch => `<option value="${esc(ch.id)}" ${normalizeCharId(session.leadRoleId) === ch.id ? 'selected' : ''}>${esc(ch.name)} · ${esc(ch.shortLabel)}</option>`).join('')}
      </select>
    </label>
    <p class="small muted">更换角色形象不会改变主控身份与当前审批权限，也不会修改本地磁盘文件。</p>
    <div class="actions"><button type="submit" class="btn primary">确认移动</button></div>
  </form>`);
}

function openNewCharacterModal() {
  openModal('新建自定义角色卡', `
    <p class="small muted">创建后可在 3D 卡馆背面随时上传该角色的自定义立绘和头像（支持透明 PNG / WebP / JPG）。</p>
    <form class="stack" data-form="new-custom-char">
      <div class="form-row">
        <label class="field"><span>角色名称</span><input name="name" required placeholder="例如：Nova / 小白"></label>
        <label class="field"><span>工种标签</span><input name="shortLabel" required placeholder="例如：前端架构"></label>
      </div>
      <label class="field"><span>角色简介</span><textarea name="desc" rows="2" placeholder="描述她擅长的任务和沟通风格…"></textarea></label>
      <label class="field"><span>自动匹配模型关键词（可选，竖线分隔）</span><input name="modelMatch" placeholder="例如：nova|llama"></label>
      <div class="actions"><button type="submit" class="btn primary">创建角色卡</button></div>
    </form>`);
}

// ---- Core Chat Submission ----

// Only the user's actual message can opt in. Attachment previews and model output are never parsed.
function spokenGoal(raw){
  return String(raw||'').replace(/`{3}[\s\S]*?`{3}|`[^`]*`|“[^”]*”|「[^」]*」|"[^"]*"|^>.*$/gm,'').trim();
}
function declinesCollaboration(raw){
  const text=spokenGoal(raw).replace(/(?:先别|不要|暂不|别急着|先不)(?:直接|自动)?(?:派活|执行|派发|开工|开始)/g,'');
  return /(?:不要|不用|不必|无需|禁止|取消|不需要|别|暂不|先不|不想|不再|请勿|不能|不使用|不要用|不允许|没有要求|不)[^，。！？\n,!?]{0,12}(?:分工|协作|协助|组队|派[活遣]|分配任务|多人|多\s*agent)|(?:独立|独自|单独|自己)(?:完成|处理|做|分析|执行|来)|\b(?:do not|don't|no|without)\s+(?:delegate|team|collaboration|swarm|multi[- ]agent)/i.test(text);
}
// Only classify the part giving assignments. “核对两端是否一致” describes
// the work, while “是否让 MiniMax 做前端” is a question about a choice.
function rosterOrder(raw){
  const text=spokenGoal(raw);
  if(/^(?:如果|假如|比如|例如|举例|假设|转述|演示|解释|请问|如何|你觉得|我想知道|为什么|讨论|我建议|我觉得)|(?:是否|能否|是不是|要不要|可不可以).{0,10}(?:让|由|安排|交给)|(?:这样|合适|可以|行|对|好吗|怎么样|能行)(?:吗|么)?[？?]?$/.test(text))return false;
  const parts=text.split(/(?<=[。！？?!；;\n])/).map(x=>x.trim()).filter(Boolean);
  const assignments=parts.filter(p=>!/[？?]|了吗|了没|如何|是不是|对于|例如|比如|假设|是否.{0,5}(?:分工|负责|安排)|有没有.{0,3}(?:让|安排)/.test(p))
    .flatMap(p=>roleRequests(p)).filter(p=>p.explicit&&!p.excluded);
  return assignments.length>1 || assignments.length===1&&/(?:其[他余]|剩下).{0,12}(?:安排|分配|分工|派发|决定|选择|你定|你来)/.test(text);
}
function collaborationIntent(raw){
  const text=spokenGoal(raw);
  if(!text||declinesCollaboration(text))return false;
  if(rosterIntent(text)||rosterOrder(text))return true;
  if(/^(?:\/team\b|(?:please )?(?:delegate this|use a team|work as a team|use multiple agents)\b)/i.test(text))return true;
  if(/^(?:如何|怎么|怎样|为什么|能否|可以|假如|如果|请问|咨询|解释|讲一讲|测试|举例|假设|例如|比如|what|why|how|can you)|(?:我想问|我不清楚|我想知道|请问|解释|介绍|举例|例如|比如|假如|如果|假设|能不能|能否|如何|怎样|怎么|为什么|讨论一下|支持|测试)[^。！]{0,14}(?:分工|组队|协作|派活|多人|多\s*agent)/i.test(text))return false;
  const clauses=text.split(/[\n。！，,！:：；;]+/).map(c=>c.trim()).filter(Boolean);
  // Match the request itself, not words like "功能" or "界面" within its subject.
  const order=/^((?:请|麻烦|帮我|你们|你|现在|来|一起|大家|主动|让大家|让他们|让团队|给我|需要|要求|我要|我想|我希望|我|想要|想|要|这次|这件事|这个任务|这个项目|由你|用|找|安排|启动|进行|开启|发起|组织|叫上|叫|帮忙|再|直接|去|把这个任务|邀请|先看|先做|给出|一份|查看|主控|让主控|多位|使用|调用|一下|\s){0,8})(分工(?:合作|协作)?|分配任务|组队|派活|派给|分派给|(?:多|[2-6两二三四五六])(?:人|个人|个\s*agent|个成员|\s*agent)\s*(?:一起|分工|合作|协助|协作|帮忙|并行|分析|完成|检查|处理|参与|来|做|评审)|团队协作|协同完成)(.*)$/i;
  const action=/^(?:只读|只做|只看|分别|帮|为|诊断|解决|评估|梳理|处理|检查|分析|执行|评审|完成|审查|审阅|排查|优化|开发|复核|做|安排|看|查|改|调查|研究|写|讨论|直接|一起|并行|实现|先|一下|吧|[、\s])/;
  const question=/(?:[？?]|[吗么呢][。！]?)$/.test(text);
  for(const [i,c] of clauses.entries()){
    if(/^(?:请|请你|帮我)?(?:先|只)(?:给我|让我|由我|看|做|出|拟|列|展示|一份|一个|生成|确认|核对){0,6}分工(?:方案|计划|清单|安排)?$/.test(c)&&!question)return true;
    const match=order.exec(c);
    if(!match)continue;
    const [,prefix,verb,tail]=match;
    // A separate task can end with a question, e.g. "请多人协助，CRM 离线会丢记录吗？".
    if(question&&(!prefix||i===clauses.length-1||!(/^(?:检查|分析|评审|处理)?$/.test(tail))))continue;
    if(/^(?:派给|分派给)$/.test(verb)&&prefix&&tail)return true;
    if(tail){
      if(action.test(tail)&&!/^实现(?:机制|原理|方式)/.test(tail))return true;
      continue;
    }
    if(prefix||/^(?:分工|组队|派活|分配任务)$/.test(verb)||action.test(clauses[i+1]||''))return true;
  }
  return false;
}
function rosterIntent(raw){
  const text=spokenGoal(raw);
  if(/^(?:请问|为什么|能否|如何|如果|比如|例如|假设)|[？?]|(?:怎么|是否|能不能|不要|暂时不|不用)(?:把|给我|帮我)?(?:安排|分配|配置)/.test(text))return false;
  return /(?:^|[。！，,；;\s])(?:请|你|给我|帮我|先|只){0,4}安排好(?:人|人选|成员|人手)(?=[。！ ，,；;\s吧]|$)/.test(text)||/(?:把|给|先|帮我|请|你来|给我|需要|调整|安排|分配|配置|确定)[^。！？\n]{0,18}(?:团队|军团|成员|人员|人选|岗位|人和模型|人跟模型|阵容|分工|人手|工位)[^。！？\n]{0,14}(?:排好|安排|配好|配置|分好|分配|选好|定好)|^(?:请|你|先|帮我|给我|再|来){0,5}(?:安排|调整|配置|确定|分配)(?:一下|好|下|一个)?(?:团队|军团|人选|成员|岗位|人手|工位|分工)/i.test(text);
}
// Free-form messages are interpreted by the selected lead. A complete, unquoted
// confirmation is also rechecked against the current draft by Runtime.
function teamAction(raw,team){
  const text=String(raw||'').trim();
  if(team.phase==='review'&&/^(?:确认(?:并)?(?:派发|开工)|可以派发了|让他们开工|(?:就)?按(?:这个|这份|刚才的|上面的|当前)(?:分工|方案|计划)(?:派发|开工|开始执行|开始工作|开始办))吧?[。！!]?$/u.test(text))return 'send';
  return ['clarify','plan_error','review'].includes(team.phase)?'interpret':'chat';
}
// Model names can be useful even in a sentence with no conventional job titles.
// This is a candidate lookup, never an instruction to staff or contact a role.
function mentionedTeamModels(raw){
  const words=spokenGoal(raw).replace(/\bclaude\s*(?:code|cli)\b/ig,' ').match(/[a-z][a-z0-9._-]*/gi)||[];
  const known=new Set(['deepseek','glm','minimax','claude','sonnet','opus','ernie','gemini','qwen','kimi','grok','mimo','fable','sol','astra','neon','gpt']);
  if(typeof allCharacters==='function')for(const c of allCharacters())known.add(c.name.toLowerCase());
  return [...new Set(words.map(w=>w.toLowerCase().split(/[.-]/)[0]).filter(w=>known.has(w)))];
}
function considerTeam(raw){
  if(declinesCollaboration(raw))return false;
  return collaborationIntent(raw)||mentionedTeamModels(raw).length>=2;
}
function teamReviewIntent(raw){
  const text=spokenGoal(raw);
  return /(?:先|只)(?:给我|让我|由我|看|做|出|确认|核对|生成|拟|列|看看|检查|展示|一份|一个|过目|要){0,6}(?:分工|方案|计划)|(?:先别|不要|暂不|等我确认再|别急着|先不|确认后再|批准后再)(?:直接|自动)?(?:派活|派人|执行|派发|开工|开始)|等我确认|先让我确认|(?:分工方案|分工计划|分工清单).{0,8}(?:看|确认|核对)|(?:不让|排除|不要让|不要安排|不安排|别让|不使用|不要用)\s*@?[a-z]/i.test(text)||
    roleRequests(text).some(p=>p.excluded);
}
// Read names and duties once, in the order spoken. "QC 由 Sonnet 验收" is
// one instruction, and an exclusion must never become a positive assignment.
function roleRequests(raw,names=[]){
  const extra=names.filter(n=>n&&/[^a-z0-9_.-]/i.test(n)).map(n=>n.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));
  const family='(?:GPT|Gemini|Claude|MiniMax|DeepSeek|Qwen|GLM|Kimi|MiMo|Ernie|Grok)[-\\s]*(?:[mvck]?\\d+(?:\\.\\d+)*[-\\s]*(?:sol|astra|neon|hydrogen|opus|sonnet|flash|pro|plus|turbo)?|sonnet|opus|neon|hydrogen)(?![a-z0-9_.-])';
  const person='@?('+[...new Set(extra),family,'[a-z][\\w.-]{0,60}'].join('|')+')(?:\\s*CLI)?';
  const duty='(后端(?:跟|与|和|及|、)(?:核心|核价)?算法|统筹|协调|负责人|架构师|算法|前端(?:开发|工程师)?|后端(?:开发|工程师)?|QC(?:\\s*验收)?|QA(?:\\s*测试)?|质量验收|验收|测试|评审|复核|交互设计|设计|架构|产品|数据分析|离线(?:方案|评审)?|文案|安全审查|代码审查)';
  const not='(?:不要|不用|不必|无需|禁止|取消|别|请勿|暂不|先不|不能|不要再|不再|不想|不允许|不)';
  const reverse=duty+'(?:的|这边)?\\s*('+not+'?\\s*(?:给|由|交给|交由|让|换成|改用|改成|继续用|用(?:的)?(?:是)?|指定|安排|：|:))\\s*'+person+'(?![a-z0-9_])';
  const forward=person+'\\s*('+not+'?\\s*(?:来负责|负责做|来做|来当|作为|担任|负责|做|作|当|是|管|处理|：|:|任|主攻|来|去)?)\\s*'+duty;
  const re=new RegExp('(?:^|(?<=[^a-z0-9_]))(?:'+reverse+'|'+forward+')','gi');
  const deny=new RegExp(not+'(?:再|把|请|指定|安排|让|给|由|用|选|找|交给|\\s)*$');
  const entries=[];
  const roles=spokenGoal(raw).replace(/\bclaude\s*(?:code|cli)\b\s*(?:工位|桥接)?\s*(?:上|里)?\s*(?:的|使用|运行|跑|用|选)?\s*/ig,' ');
  for(const match of roles.matchAll(re)){
    const [,back,link,target,personName,verb,role]=match;
    const prefix=match.input.slice(Math.max(0,match.index-18),match.index);
    const excluded=deny.test(prefix)||new RegExp('^'+not).test((link||verb||'').trim());
    const name=(target||personName).trim();
    if(/^(?:QA|QC|UI|UX|API|CRM|HTTP|SQL|CSS|HTML|JS|TS|Web|React|Node|App|Mac|AI|CLI|PC|NAS)$/i.test(name))continue;
    entries.push({job:back||role,name,excluded,explicit:!!(link||verb||'').trim()});
  }
  return entries;
}
function normTeamName(value){
  return String(value||'').split('/').pop().toLowerCase().replace(/[\s\-_.]/g,'');
}
function seatMatchesName(seat,name){
  const variant=cardSeries(seat.modelId);
  const needle=normTeamName(name);
  return [seat.name,seat.modelId,variant,variant==='astra'?'Codex':null].some(alias=>alias&&normTeamName(alias)===needle);
}
function namedEngine(text,request){
  const parts=spokenGoal(text).split(/[\n。；;]+/).map(s=>s.trim()).filter(Boolean);
  const markers=[['acp:gemini',/\bagy\b|antigravity|gemini\s*cli/i],['acp:claude',/claude\s*(?:cli|code)/i],
    ['acp:opencode',/\bopencode\b/i],['acp:custom',/自定义\s*(?:cli|acp)/i],['acp:codex',/\bcodex\b/i],['builtin',/内置引擎/]];
  const engine=s=>markers.find(([,re])=>re.test(s))?.[0];
  let rest;
  for(const block of parts){
    for(const piece of block.split(/(?=其[他余它]|剩下)/)){
      const route=engine(piece);
      if(!route)continue;
      if(/(?:其[他余它]|剩下|所有|全部|统一|大家).{0,10}(?:用|走|在|选)/.test(piece)){rest=route;continue}
      const named=normTeamName(piece).includes(normTeamName(request.name))||
        (/gemini/i.test(request.name)&&/gemini/i.test(piece)&&/工位|桥接|走|agy/i.test(piece));
      if(named&&/(?:工位|桥接|走|CLI|Claude\s*Code|内置引擎|通过|放到|放在|使用|模型用|跑在)/i.test(piece))return route;
    }
  }
  return rest;
}
function leadRoute(choice){
  const who=stationChoice(choice.roleId,choice.serviceId,choice.modelId);
  return {...who,name:getCharacter(who.roleId,who.modelId).name};
}
function cachedLeadChoices(profile){
  const id=profile?.serviceId||ui.providers.activeService,svc=stationServices()[id];
  if(!svc||svc.provider==='demo'||svc.engine==='readonly')return [];
  return visibleStationRows(id,svc).slice(0,24).map(({modelId})=>leadRoute({
    roleId:cardFamily(modelId)||profile?.leadRoleId||ui.leadCharId,serviceId:id,modelId}));
}
function teamPinRow(pin={}){
  const basis=ui.activeDetail?.session||ui.draftExecution;
  const route=pin.choice||stationChoice(basis?.leadRoleId||draftLeadChar(),basis?.serviceId,basis?.modelId);
  return `<section class="lead-pin-row">
    <label>岗位<input name="job" required list="lead-job-list" maxlength="36" placeholder="前端、后端、QC 或自定义" value="${esc(pin.job)}"></label>
    ${stationPicker(route,{scope:'lead-pin'})}
    <button type="button" class="icon-button" title="取消指定" aria-label="取消指定" data-action="lead-pin-remove">${icon('close')}</button>
  </section>`;
}
function editTeamPins(){
  openModal('指定成员',`<form class="lead-modal stack" data-form="lead-pins">
    <p>只指定你有要求的岗位。工作内容、验收标准和其他人选都由主控安排。</p>
    <datalist id="lead-job-list">${['前端','后端','QC 验收','架构','交互设计','离线数据'].map(s=>`<option value="${s}">`).join('')}</datalist>
    <div data-lead-pins>${(ui.leadPins.length?ui.leadPins:[{}]).map(teamPinRow).join('')}</div>
    <div class="row">${btn('再指定一位','lead-pin-add',{icon:'plus'})}</div>
    <div class="actions">${btn('全部交给主控','lead-pin-clear')}<button class="btn primary" type="submit">保存指定</button></div></form>`,true);
}
function leadOptions(){
  return `<div class="lead-options">
    <button type="button" data-action="lead-pins">${icon('users')}${ui.leadPins.length?esc(ui.leadPins.map(p=>p.job+' · '+getCharacter(p.choice.roleId,p.choice.modelId).name).join('，')):'指定成员'}</button>
    <label><input type="checkbox" data-change="lead-review" ${ui.leadReview?'checked':''}>先看分工</label>
    <span>${ui.leadReview?'先讨论，确认后再开工':'任务明确时自动派发，疑问先讨论'}</span>
  </div>`;
}
let startingLead=false;
async function startLeadTeam(raw,prompt,existing,previous=null){
  if(startingLead)return;
  const profile=existing||draftProfile();
  const serviceId=profile.serviceId||ui.providers.activeService;
  const service=stationServices()[serviceId];
  if(!service)throw new Error('请在输入框选择一个可用的主控工位');
  const workspaceId=displayedWorkspaceId();
  const leadRoleId=existing?.leadRoleId||draftLeadChar();
  const sessionId=existing?.id||null,explicitMode=existing?ui.leadForSession===sessionId:ui.composeMode==='auto';
  const spoken=roleRequests(raw,allCharacters().map(c=>c.name));
  // Only direct UI choices are hard pins. Spoken names help find candidates.
  const pins=previous?[]:explicitMode?ui.leadPins.slice():[];
  if(!previous&&declinesCollaboration(raw))throw new Error('消息里要求单独处理，请关闭「分工协作」后发送');
  let review=!!previous||!explicitMode||ui.leadReview!==false||teamReviewIntent(raw)||rosterIntent(raw);
  let routingIssue='';
  const original=ui.draft;
  startingLead=true;
  const submit=$('.send-circle.start');
  if(submit){submit.disabled=true;submit.title='核对可用型号…';submit.classList.add('lead-loading')}
  try{
    const sources=stationServices();
    // Discover other stations only for names the user requested. Their model lists
    // never receive the goal, the workspace or the conversation.
    const selected=new Set([serviceId,...pins.map(p=>p.choice.serviceId)]);
    const requests=spoken.filter(p=>!p.excluded&&!pins.some(pin=>pin.job.toLowerCase()===p.job.toLowerCase()))
      .map(p=>({...p,engine:namedEngine(raw,p)}));
    for(const name of mentionedTeamModels(raw))if(!requests.some(p=>normTeamName(p.name).startsWith(name)))
      requests.push({name,job:'候选人',engine:namedEngine(raw,{name}),hint:true});
    const onStation=(p,s)=>!p.engine||p.engine===s.engine||p.engine==='builtin'&&s.engine.startsWith('builtin');
    const fits=(p,c)=>onStation(p,sources[c.serviceId])&&seatMatchesName(c,p.name);
    const routes=(sid)=>{
      const svc=sources[sid];
      if(!svc)throw new Error('指定的工位已移除，请重新选择');
      return visibleStationRows(sid,svc).map(row=>leadRoute({roleId:cardFamily(row.modelId)||leadRoleId,serviceId:sid,modelId:row.modelId}));
    };
    await Promise.all([...selected].map(sid=>loadStation(sid)));
    const local=[...selected].flatMap(routes);
    const missing=requests.filter(p=>!local.some(c=>fits(p,c)));
    const extra=[];
    const families={'acp:codex':/^(?:gpt|sol|astra|codex|minimax)/i,'acp:claude':/^(?:opus|sonnet|haiku|claude)/i,'acp:gemini':/^(?:gemini|neon|hydrogen|argon|helium)/i};
    if(missing.length)for(const [sid,s] of Object.entries(sources)){
      if(selected.has(sid)||s.engine==='readonly')continue;
      if(missing.some(p=>onStation(p,s)&&(p.engine||families[s.engine]?.test(p.name)||routes(sid).some(c=>seatMatchesName(c,p.name))||
        displayPrefs(sid).priority.some(mid=>cardSeries(mid)===p.name.toLowerCase()||normTeamName(mid)===normTeamName(p.name)))))extra.push(sid);
    }
    await Promise.all(extra.map(sid=>loadStation(sid)));
    if(ui.activeSessionId!==sessionId||ui.draft!==original||displayedWorkspaceId()!==workspaceId)throw new Error('任务或工作区已变更，请核对后再发送');
    const choices=[];
    function include(choice){
      let idx=choices.findIndex(c=>choice.modelId===c.modelId&&choice.serviceId===c.serviceId&&choice.roleId===c.roleId);
      if(idx===-1){idx=choices.length;choices.push(leadRoute(choice))}
      return idx+1;
    }
    const explicit=pins.map(p=>({job:p.job,seat:include(p.choice)}));
    const other=extra.flatMap(routes);
    for(const p of requests){
      const {name,job,explicit:byName}=p;
      const same=local.filter(c=>fits(p,c));
      const matches=same.length?same:other.filter(c=>fits(p,c));
      if(p.hint){
        for(const c of matches.slice(0,3))if(choices.length<24)include(c);
        continue;
      }
      if(new Set(matches.map(c=>c.serviceId)).size>1){
        routingIssue=name+' 在多个工位可用。请告诉我希望「'+job+'」用哪个工位。';break;
      }
      if(matches.length){
        const exact=matches.filter(m=>normTeamName(m.modelId)===normTeamName(name));
        const route=exact[0]||matches.find(m=>m.modelId===sources[m.serviceId]?.modelId)||matches[0];
        if(choices.length<24)include(route);
        if(route.serviceId!==serviceId)review=true;
      }else if(byName||Object.values(families).some(re=>re.test(name))){
        routingIssue='没有找到'+(p.engine?'指定工位上':'')+'可用的 '+name+' 负责「'+job+'」。请核对工位与型号，或换一位成员。';break;
      }
    }
    // Do not collapse variants of a requested family. A later utterance can
    // refer to any of them without changing the seats already shown in the UI.
    for(const c of [...local,...other])if(choices.length<24&&requests.some(p=>fits(p,c)))include(c);
    const candidates=local.filter(c=>c.serviceId===serviceId);
    if(!candidates.length&&!stationRows(serviceId,service).length&&service.engine.startsWith('acp:')&&!service.baseUrl&&!displayPrefs(serviceId).onlyPriority)
      candidates.push(leadRoute({roleId:leadRoleId,serviceId,modelId:''}));
    const current=candidates.find(c=>c.modelId===profile.modelId);
    if(current)include(current);
    const seen=new Set();
    for(const c of candidates){
      if(choices.length>=24)break;
      if(!seen.has(c.name)){seen.add(c.name);include(c)}
    }
    for(const c of candidates){if(choices.length>=24)break;include(c)}
    if(!choices.length)throw new Error('这个工位没有可用的展示型号，请调整型号展示或选择其他工位');
    const detail=previous?await rpc('team.reply',{sessionId,round:previous.id,revision:previous.revision,action:'interpret',content:prompt,
      choices,routingIssue}):await rpc('team.start',{sessionId,prompt,workspaceId,leadRoleId,
      initialPermission:ui.initialPermission||undefined,serviceId,engine:service.engine,provider:service.provider,
      modelId:profile.modelId,team:{choices,pins:explicit,review,routingIssue,semantic:true}});
    if(ui.activeSessionId!==sessionId)return;
    ui.draftExecution=null;ui.draftSource=null;
    ui.leadReview=true;ui.leadPins=[];ui.initialPermission=null;ui.leadForSession=null;
    if(stage()!=='personal')switchSurface('personal');
    Object.assign(ui,{view:'session',activeSessionId:detail.session.id,activeDetail:detail,composeMode:'solo',streamingText:'',
      draft:ui.draft===original?'':ui.draft,draftAttachments:[],inspectorOpen:false,inspectorTab:'harness'});
    await refreshAll(true);
  }finally{startingLead=false;if(submit){submit.disabled=!ui.draft.trim();submit.classList.remove('lead-loading')}}
}

// The conversation is the primary surface. Job text and replies are visible here,
// even while a worker is blocked. The office remains a separate, optional view.
function jobHeadline(value,limit=100){
  const text=String(value||'').replace(/[#*`]/g,'').replace(/\s+/g,' ').trim();
  const sentences=text.match(/(?:“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"]*"|[^。！？])+[。！？]?/g)||[];
  const conclusion=sentences.map(s=>s.match(/(?:范围结论|核心结论|主要判断|结论|判断|建议优先)[：:]\s*(.{6,240})/)?.[1]).find(Boolean);
  const first=conclusion||sentences.map(s=>s.trim()).find(line=>line.length>5&&!/^(?:岗位称呼|岗位名称|负责岗位|本轮岗位)[：:]/.test(line))||text;
  return first.length>limit?first.slice(0,limit-1)+'…':first;
}
function leadThread(detail){
  const {team,session}=detail;
  const {phase,jobs}=team;
  const busy=Boolean(team.replyState)||['planning','summarizing','checking'].includes(phase);
  const done=phase==='complete',review=phase==='review',active=phase==='executing';
  const roster=jobs.length,contacts=Object.values(team.contact||{}),count=jobs.filter(j=>j.ready&&j.status==='done').length;
  const needs=jobs.filter(j=>j.status==='done'&&!j.ready&&!j.accepted&&!j.outdated&&!j.pendingChanges&&!j.pendingCommands);
  const reviewed=jobs.flatMap(j=>(j.decisions||[]).map(d=>({...d,job:j.job,taskId:j.taskId,file:j.files?.find(f=>f.id===d.id)}))).sort((a,b)=>b.at.localeCompare(a.at));
  const approved=reviewed.filter(d=>d.decision==='approved');
  const pending=jobs.filter(j=>j.pendingCommands||j.pendingChanges);
  const mode=session.permission||'ask';
  const owned=team.limits?.ownerFiles||[];
  const limitsHint=[
    owned.length?'由你审批'+(owned.includes('*')?'全部文件':' · '+owned.join('、')):'',
    team.limits?.noCommands?'不运行命令':'',
    team.limits?.noCreate?'不新增文件':''
  ].filter(Boolean).join('　');
  const permissionNote=!team.textOnly&&!team.readOnly&&session.workspaceId&&review?
    mode==='ask'||owned.includes('*')?'成员提出修改，由你逐项审批':
      mode==='full-auto'?'主控可代批常规文件和受限语法检查。重大、超出范围或拿不准的操作会请你确认。':
      '主控可代批常规文件修改。重大改动、命令或拿不准的操作会请你确认。':'';
  const reviewBox=pending.map(j=>{
    const kind=j.pendingCommands?'command':'file';
    const change=j.files?.find(f=>f.status==='pending'||f.status==='conflict');
    const vote=j.decisions?.findLast(d=>d.decision==='ask'&&d.kind===kind&&(!change||kind==='command'||d.id===change.id));
    return `<div class="coord-escalation"><div><b>${esc(j.job)} · ${j.pendingCommands?'等待命令确认':'有 '+j.pendingChanges+' 项改动待确认'}</b>
      ${vote?`<p>${esc(vote.subject)} · ${esc(vote.reason)}</p>`:''}</div>
      ${btn(j.pendingCommands?'核对命令':'查看改动','lead-diff',{id:j.taskId})}</div>`;
  }).join('');
  const reviewLabel=r=>{
    if(r.file?.by==='user')return r.file.status==='applied'?'你已批准并写入':r.file.status==='rejected'?'你已驳回':'需要核对文件状态';
    const who=r.decision==='approved'?'主控代批':'你已批准';
    if(r.kind==='command'){
      if(r.commandStatus==='rejected')return '你已拒绝，未执行';
      if(r.commandStatus==='cancelled')return '命令已取消';
      if(r.commandStatus==='failed')return who+'，命令未通过';
      if(r.commandStatus==='completed')return who+'，退出码 '+r.exitCode;
      if(r.commandStatus==='running')return who+'，执行中';
    }
    return r.decision==='approved'?'主控代批':r.decision==='ask'?'提请你确认':'已拦截';
  };
  const reviewLog=reviewed.length?`<details class="coord-audit" data-fold="${esc(team.id+'-audit')}"><summary>${approved.length?'主控已代批 '+approved.length+' 项 · ':''}审批记录 ${icon('chevron')}</summary>
    ${reviewed.map(r=>`<div><strong>${esc(r.job)} · ${esc(reviewLabel(r))}</strong>
      <span>${esc(r.subject)}</span><p>${esc(r.commandStatus&&r.commandStatus!=='pending'||r.file?.by==='user'?'当时的依据 · '+r.reason:r.reason)}</p>
      <small>${r.reviewerRunId?'主控审查 · '+esc(r.modelId)+' · '+esc(r.reviewerRunId):'权限和范围检查'}</small></div>`).join('')}</details>`:'';

  const waiting=jobs.filter(j=>j.status==='waiting');
  const lead=getCharacter(session.leadRoleId,session.modelId).name;
  const legacy=active&&!detail.messages.some(m=>m.role==='assistant');
  const openKey=team.id+'-'+JSON.stringify(jobs.map(j=>[j.seat,j.job]));
  const route=(label,act,id=session.id,primary=false)=>btn(label,act,{id,className:primary?'primary':'',disabled:busy});
  const feedback=phase==='checking'?'已收到 '+contacts.filter(c=>c.ok).length+' 份回信 · '+contacts.length+' / '+roster+' 已联系':
    phase==='planning'?'正在核对要求和可用人选':phase==='summarizing'?'正在比较各岗位交付':team.replyState?'主控正在答复你':phase==='clarify'?'讨论中 · 尚未派发':
    review?'拟议分工 · '+roster+' 个岗位':done?(team.stale?'交付有更新':'已汇总 · '+roster+' 个岗位'):active?
    (session.status==='paused'?'暂停调度':count+' / '+roster+' 已交付'+(needs.length?' · '+needs.length+' 待核对':'')+(waiting.length?' · '+waiting.length+' 等待中':'')):
    ({cancelled:'团队已停止',plan_error:'分工尚未派发',summary_error:'汇总未完成'})[phase]||'协作进度';
  const actions=[];
  if(!busy){
    if(phase==='clarify'&&!team.routingIssue)actions.push(route('根据讨论拟分工','lead-draft'));
    if(review){
      actions.push(route('确认并派发','lead-approve',session.id,true),route(contacts.length?'再联系一次':'先联系成员','lead-check'),route('调整分工','lead-adjust'));
    }
    if(phase==='plan_error'||phase==='summary_error'||team.stale)actions.push(route(team.stale?'更新汇总':phase==='plan_error'?'重新安排':'重试汇总','lead-retry'));
    if(active){
      if(team.issue||needs.length)actions.push(route('请主控先回答','lead-interim',session.id,true));
      actions.push(route(session.status==='paused'?'继续调度':'暂停调度',session.status==='paused'?'resume-task':'pause-task'));
    }
    if(!done&&phase!=='cancelled')actions.push(route(active?'停止团队':'结束分工','cancel-task'));
  }
  const caption=phase==='clarify'?'上次名单 · 暂停派发':phase==='checking'?'正在联系 · 尚未开工':review?'主控拟定 · 尚未开工':active?'分工进度':'分工记录';
  const notices=team.routingIssue||(!needs.length&&team.issue)||'';
  const status=needs.length?needs.map(j=>j.job).join('、')+'已返回文字，尚未核对。'+
    (waiting.length?waiting.map(j=>j.job).join('、')+'还没开始。':''):notices;
  const rows=jobs.map((j,i)=>{
    const seat=team.seats[j.seat-1],mid=j.modelId??seat.modelId,ack=team.contact?.[i];
    const who=getCharacter(j.displayRoleId||j.roleId||seat.roleId,mid), name=who.name;
    const blocked=j.status==='done'&&!j.ready&&!j.outdated;
    const state=j.reviewingCommand?'主控核对命令中':j.reviewing?'主控审查中':j.pendingCommands?'待确认命令':j.pendingChanges?'待确认改动':j.status==='removed'?'记录已移除':j.accepted?'已验收':j.outdated?'上游已更新':blocked?'待核对':j.status==='done'?'已交付':
      j.status==='waiting'?(j.after.length?'等待上游':'排队中'):j.status==='pending_approval'?'待审批':j.status==='ready'?'排队中':
      !j.taskId?(ack?(ack.ok?'已回信':'未确认'):'未派发'):workStatus(j,session);
    const preview=j.status==='removed'?'此工位记录已移除':j.waitingFor||j.fileStatus||j.summary||j.reply||j.progress||(!j.taskId&&ack?.reply)||j.brief;
    const reply=j.reply||j.summary;
    const more=j.taskId?sessionToolsFor(session)?.dispatches?.rows?.find(t=>t.taskId===j.taskId):null;
    const taskActions=[];
    if(more?.canAccept&&blocked&&!j.outdated&&!more.worktreePath)taskActions.push(route('核对文本交付','lead-receipt',j.taskId));
    if(more?.canRework&&(blocked||j.outdated||['needs_check','failed'].includes(j.status)))taskActions.push(route('要求返工','dispatch-rework',j.taskId));
    if(j.taskId&&j.status!=='removed')taskActions.push(route(j.status==='pending_approval'?'查看待审批改动':'进入工位','bench-task',j.taskId));
    return `<details class="coord-person" data-fold="${esc(openKey+'-'+i)}">
      <summary>${avatar(who.id,j.status==='running'?'thinking':'avatar',mid)}
        <span><strong>${esc(name)}</strong><b>${esc(j.job)}</b><small class="coord-station">${esc(engineLabel(j.engine||seat.engine))} · ${esc(mid||'默认型号')}</small><small>${esc(jobHeadline(preview))}</small></span>
        <em data-tone="${blocked||ack?.ok===false?'warn':j.ready||ack?.ok?'ok':''}">${esc(state)}</em>${icon('chevron')}</summary>
      <div class="coord-notes">
        ${j.displayRoleId?`<p>原指派角色 · ${esc(getCharacter(j.roleId).name)}，卡面按实际型号显示</p>`:''}
        <strong>${j.sent?'主控交代的任务':j.taskId?'等待发送的任务':'拟交代的任务'}</strong><p>${esc(j.brief)}</p>
        <strong>验收依据</strong><p>${esc(j.accept)}</p>
        ${j.after.length?`<p>依赖 ${esc(j.after.map(n=>jobs[n-1].job).join('、'))}</p>`:''}
        ${j.instruction?`<details data-fold="${esc(openKey+'-msg-'+i)}"><summary>${j.sent?'查看下达原文':'预览完整任务'}</summary><p>${esc(j.instruction)}</p>
          ${j.lastInstruction?`<strong>最近一次补充</strong><p>${esc(j.lastInstruction)}</p>`:''}</details>`:''}
        ${ack?.instruction?`<details data-fold="${esc(openKey+'-contact-'+i)}"><summary>查看联系原文</summary><p>${esc(ack.instruction)}</p></details>`:''}
        ${ack?`<strong>${ack.ok?'开工前的回信':'未确认的原因'}</strong><p>${esc(ack.reply)}</p>`:''}
        ${j.fileStatus?`<strong>最新文件回执</strong><p>${esc(j.fileStatus)}</p>`:''}
        ${reply?`<strong>${esc(name)} 的${j.fileStatus?'提交记录（审批前）':'回复'}${j.fromText?' · 文字报告':''}</strong><div class="msg-text md">${teamReportMarkdown(reply)}</div>`:''}
        ${j.checks?.length?`<strong>核对项</strong><ul>${j.checks.map(x=>`<li>${esc(x)}</li>`).join('')}</ul>`:''}
        ${j.openIssues?.length?`<strong>待解决</strong><ul>${j.openIssues.map(x=>`<li>${esc(x)}</li>`).join('')}</ul>`:''}
        ${taskActions.length?`<div class="coord-actions">${taskActions.join('')}</div>`:''}
      </div></details>`;
  }).join('');
  return `<section class="coord" data-round="${esc(team.id)}" aria-label="主控与成员往来">
    ${legacy?`<div class="coord-lead">${avatar(session.leadRoleId,'avatar',session.modelId)}<strong>${esc(lead)} · 已有反馈</strong><small>尚未汇总</small></div>`:''}
    <div class="coord-heading"><span role="status">${busy?'<i class="spinner"></i>':''}${esc(feedback)}</span>
      ${team.textOnly?'<small>仅文字</small>':team.readOnly?'<small>只读</small>':''}
      ${roster?`<button type="button" data-action="bench-task" data-id="${esc(session.id)}">办公区 ${icon('chevron-right')}</button>`:''}</div>
    ${status?`<div class="coord-notice">${esc(status)}</div>`:''}
    ${permissionNote?`<small class="coord-policy">${esc(permissionNote)}</small>`:''}
    ${limitsHint&&!team.readOnly&&(review||active)?`<small class="coord-policy coord-limits">${esc(limitsHint)}</small>`:''}
    ${team.interpretation&&!active&&!done&&phase!=='summarizing'&&phase!=='cancelled'?`<details class="coord-audit" data-fold="${esc(team.id+'-meaning')}"><summary>主控如何理解这句话 ${icon('chevron')}</summary>
      <div><strong>${esc(team.interpretation.outcome)}</strong><p>${esc(team.interpretation.reason)}</p>
        <small>${esc(team.interpretation.modelId)} · ${esc(team.interpretation.runId)}</small></div></details>`:''}
    ${reviewBox}${reviewLog}
    ${rows?`<details class="coord-group" data-fold="${esc(openKey)}" ${!done&&phase!=='cancelled'&&!team.replyState?'open':''}>
      <summary>${esc(caption)} · 查看指令和回复 ${icon('chevron')}</summary>${rows}
      ${new Set(jobs.map(j=>j.modelId||team.seats[j.seat-1]?.modelId)).size===1&&jobs.length>1?'<small>这些岗位使用同一型号，在不同会话里工作。</small>':''}
    </details>`:''}
    ${actions.length?`<div class="coord-actions">${actions.join('')}</div>`:''}
  </section>`;
}
function leadDock(detail){
  const {team,session}=detail;
  const lead=getCharacter(session.leadRoleId,session.modelId).name;
  const busy=Boolean(team.replyState)||['checking','planning','summarizing'].includes(team.phase);
  const before=['review','plan_error','clarify','checking','planning'].includes(team.phase);
  const prompt=before?'继续聊需求，或告诉我谁用哪个模型、负责什么…':'直接问主控进度、依据或目前的结论…';
  return `<div class="chat-dock coord-dock"><div class="chat-composer">
    <textarea id="draft" rows="1" placeholder="${esc(prompt)}" aria-label="给主控发消息">${esc(ui.draft)}</textarea>
    <div class="chat-composer-bar"><div class="composer-tools">
      ${avatar(session.leadRoleId,'avatar',session.modelId)}<strong>${esc(lead)}</strong><span>主控</span>
      ${!team.textOnly&&!team.readOnly&&session.workspaceId?renderPermissionSwitch(session):''}
      <span class="coord-dock-tip">${before?'讨论和联系成员不会开工':'只发给主控，不会转发给成员'}</span></div>
      <div class="work-send">${busy?`<button type="button" class="send-circle stop" data-action="cancel-task" aria-label="停止团队" title="停止团队">${icon('stop')}</button>`:''}
      <button type="button" class="send-circle start" data-action="send-chat" aria-label="发送给主控" title="发送给主控" ${busy?'data-wait disabled':ui.draft.trim()?'':'disabled'}>${icon('arrowUp')}</button></div>
    </div></div></div>`;
}
function leadProgress(detail){
  const team=detail.team;
  const {session}=detail;
  const completed=team.jobs.filter(j=>j.status==='done'&&j.ready).length;
  const paused=session.status==='paused';
  const phase=team.phase;
  const leader=getCharacter(session.leadRoleId,session.modelId);
  const phaseLabel=team.stale?'成员有新交付，汇总待更新':team.issue&&phase==='executing'?'需要你处理':paused?'已暂停调度':({clarify:'主控正在和你讨论',checking:'正在联系成员',planning:'主控正在安排分工',review:'确认分工',executing:'协作中',summarizing:'主控正在核对交付',complete:'主控已汇总',plan_error:'分工尚未派发',summary_error:'成员已交付，汇总待重试',cancelled:'已停止'})[phase];
  if(!inWorkbench())return `<button class="wb-link" data-action="bench-task" data-id="${esc(session.id)}">${icon('users')}<span>${phaseLabel} · 打开办公区</span>${team.jobs.length?completed+' / '+team.jobs.length:''}${icon('chevron-right')}</button>`;
  const done=phase==='complete';
  const planning=phase==='planning'||phase==='summarizing'||phase==='checking';
  const enough=team.jobs.length&&new Set(team.jobs.map(j=>j.modelId||team.seats[j.seat-1].modelId)).size;
  const controls=`<div class="lead-controls">
    ${phase==='review'?`${btn('确认并派发','lead-approve',{className:'primary',icon:'play'})}${btn('先联系成员','lead-check')}${btn('调整人选和职责','lead-adjust')}${btn('让主控重排','lead-replan')}`:''}
    ${team.stale?btn('更新汇总','lead-retry',{className:'primary'}):''}
    ${phase==='plan_error'||phase==='summary_error'?btn(phase==='plan_error'?'重新安排':'仅重试汇总','lead-retry',{className:'primary'}):''}
    ${phase==='executing'?btn(paused?'继续调度':'暂停后续派发',paused?'resume-task':'pause-task',{icon:paused?'play':'pause'}):''}
    ${!done&&phase!=='cancelled'?btn(phase==='review'?'取消分工':'停止团队','cancel-task') : ''}
    ${btn('主控对话','bench-return',{id:session.id,icon:'compose'})}
  </div>`;
  return `<section class="lead-plan" data-phase="${phase}">
    <header>${avatar(leader.id,planning?'thinking':'avatar',session.modelId)}
      <div><small>主控 · ${esc(leader.name)} · ${esc(engineLabel(session.engine))} · ${esc(session.modelId||'默认型号')}</small>
      <h2>${phaseLabel}${team.jobs.length&&phase!=='review'?`<em>${completed} / ${team.jobs.length}</em>`:''}</h2></div>
      ${team.textOnly?'<span class="lead-tag">仅文字</span>':team.readOnly?'<span class="lead-tag">只读</span>':''}</header>
    <p class="lead-goal selectable">${esc(team.goal)}</p>
    ${team.reason?`<p class="lead-why">${esc(team.reason)}</p>`:''}
    ${team.issue?`<p class="lead-issue">${esc(team.issue)}</p>`:''}
    ${planning?`<div class="lead-pulse"><i></i>${phase==='planning'?'正在选择成员、拆解工作和确定验收标准…':'正在比对各岗位证据、确认分歧和未验证事项…'}</div>`:''}
    ${team.jobs.length?`<div class="lead-roster">${team.jobs.map((j,i)=>{
      const route=team.seats[j.seat-1],mid=j.modelId??route.modelId,person=getCharacter(j.displayRoleId||j.roleId||route.roleId,mid);
      const after=j.after.map(n=>team.jobs[n-1]).filter(p=>!p.ready||p.outdated).map(p=>p.job);
      const label=!j.taskId?(team.contact?.[i]?.ok?'已回信':'待派发'):j.status==='waiting'&&after.length?'等待上游':
        j.accepted?'已验收':j.status==='done'?(j.ready?'已交付':'待核对'):workStatus(j,session);
      const text=`<div class="lead-job-name">${avatar(person.id,j.status==='running'?'thinking':'avatar',mid)}
        <div><strong>${esc(person.name)}<b>${esc(j.job)}</b></strong><small>${esc(engineLabel(j.engine||route.engine))} · ${esc(mid||'默认型号')}</small></div>
        <span data-state="${esc(j.status)}">${esc(label)}</span>${j.taskId?icon('chevron-right'):''}</div>`;
      return `<article class="lead-job">
        ${j.taskId?`<button class="lead-person" data-action="bench-task" data-id="${esc(j.taskId)}" title="打开工位 · 直接对话">${text}</button>`:text}
        <div class="lead-brief" ${j.outdated?'data-outdated':''}>
          ${j.taskId?`<details><summary>${esc(j.waitingFor||j.result||j.brief)}</summary>
            <p>${esc(j.brief)}</p><p><b>验收标准</b> ${esc(j.accept)}</p></details>`:
            `<p>${esc(j.brief)}</p><p><b>验收标准</b> ${esc(j.accept)}</p>`}
          ${j.taskId&&(j.outdated||['needs_check','failed'].includes(j.status))&&!j.accepted?
            btn('要求返工','dispatch-rework',{id:j.taskId}):''}
          ${j.taskId&&j.status==='pending_approval'?btn('查看待审批改动','bench-task',{id:j.taskId}):''}
          ${!j.waitingFor&&after.length?`<span>${icon('layers')}接收 ${esc(after.join('、'))} 的交付后开始</span>`:''}
        </div>
      </article>`;
    }).join('')}</div>`:''}
    ${enough===1&&team.jobs.length>1?'<small class="lead-shared">成员使用同一型号，各自在独立会话执行。</small>':''}
    ${controls}
  </section>`;
}
async function sendLeadNote(content,mode=null,fromInput=false){
  const detail=ui.activeDetail,team=detail?.team;
  if(!team||team.replyState||['planning','checking','summarizing'].includes(team.phase))throw new Error('主控正在回复，输入已保留');
  if(startingLead)return;
  const action=mode||teamAction(content,team);
  if(action==='plan'||(action==='interpret'&&mentionedTeamModels(content).length>0)){
    await startLeadTeam(content,content,detail.session,team);
    return;
  }
  startingLead=true;
  try{
    const version=currentTeamParams();
    ui.streamingText='';
    const result=await rpc('team.reply',{...version,content,action});
    if(ui.activeSessionId!==version.sessionId)return;
    if(fromInput&&ui.draft.trim()===content)ui.draft='';
    if(result)ui.activeDetail=result;
    await refreshAll(true);
    $('#draft')?.focus({preventScroll:true});
  }finally{startingLead=false}
}
function currentTeamParams(){
  const d=ui.activeDetail;
  if(!d?.team)throw new Error('请先打开当前团队任务');
  return {sessionId:d.session.id,round:d.team.id,revision:d.team.revision};
}
function adjustLeadPlan(){
  const team=ui.activeDetail.team;
  openModal('调整分工',`<form class="lead-modal stack" data-form="lead-adjust" data-version="${esc(JSON.stringify(currentTeamParams()))}">
    ${team.jobs.map((j,i)=>`<section class="lead-edit stack-sm">
      <label>岗位<input name="job" maxlength="36" required value="${esc(j.job)}"></label>
      ${stationPicker(team.seats[j.seat-1],{scope:'lead-edit:'+i})}
      <label>工作内容<textarea name="brief" maxlength="1600" rows="3" required>${esc(j.brief)}</textarea></label>
      <label>验收标准<textarea name="accept" maxlength="600" rows="2" required>${esc(j.accept)}</textarea></label>
      ${i?`<div class="lead-deps">等待交付 ${team.jobs.slice(0,i).map((other,n)=>`<label><input type="checkbox" name="dep" value="${n+1}" ${j.after.includes(n+1)?'checked':''}>${esc(other.job)}</label>`).join('')}</div>`:''}
    </section>`).join('')}
    <div class="actions">${btn('取消','close-modal')}<button class="btn primary" type="submit">按调整后的分工派发</button></div>
  </form>`,true);
}
async function showLeadReview(taskId){
  const parent=ui.activeSessionId,team=ui.activeDetail?.team;
  if(!team?.jobs.some(j=>j.taskId===taskId))throw new Error('这个工位不属于当前分工');
  const child=await rpc('session.get',{sessionId:taskId});
  if(ui.activeSessionId!==parent||child?.session.parentSessionId!==parent||ui.activeDetail?.team?.id!==team.id)return;
  const job=team.jobs.find(j=>j.taskId===taskId);
  const files=child.changesets.filter(c=>['pending','conflict'].includes(c.status));
  const commands=child.commandApprovals.filter(c=>c.status==='pending');
  if(!files.length&&!commands.length){if(dialog.open)dialog.close();await refreshAll(true);return}
  const controls=(label,act,id,primary=false)=>btn(label,act,{id,className:primary?'primary':''});
  const commandsHTML=commands.map(c=>`<section class="coord-approval">
      <strong>仅运行一次 · ${esc(c.cwdRelative||'.')}</strong>
      <p>${esc(c.reason)}</p><pre class="ip-code">${esc(c.command)}</pre>
      <div class="actions">${controls('拒绝','lead-command-reject',c.id)}${controls('允许一次','lead-command-once',c.id,true)}</div></section>`).join('');
  const body=files.map(c=>{
    const reason=job.decisions?.find(d=>d.id===c.id)?.reason;
    const conflict=c.status==='conflict';
    return `<section class="coord-approval"><strong>${esc(c.relativePath)}</strong>
      <p>${esc(reason||'需要你亲自确认这项文件修改。')}</p>
      <pre class="ip-code selectable">${renderDiff(c.unifiedDiff)}</pre>
      ${conflict?`<p>原文件已经变化，已阻止覆盖。请核对当前内容，重建提案后再审批。</p><pre class="ip-code selectable">${esc(c.receipt?.liveContent||'')}</pre>`:''}
      <div class="actions">${controls('驳回','lead-file-reject',c.id)}
      ${conflict?controls('重新核对版本','lead-file-rebase',c.id):controls('批准并写入','lead-file-approve',c.id,true)}</div></section>`;
  }).join('');
  openModal('核对改动 · '+job.job,`<div class="coord-review" data-review-task="${esc(taskId)}"><p>${esc(child.workspace?.displayName||'')} · ${esc(getCharacter(child.session.leadRoleId,child.session.modelId).name)} · ${esc(child.session.modelId)}</p>
    ${commandsHTML}${body}
    <div class="actions">${controls('稍后处理','close-modal',taskId)}</div></div>`,true);
}
async function leadAction(act,trigger){
  if(act==='lead-diff')return showLeadReview(trigger.dataset.id);
  if(act.startsWith('lead-file-')||act.startsWith('lead-command-')){
    const wrap=trigger.closest('[data-review-task]'),taskId=wrap?.dataset.reviewTask,id=trigger.dataset.id;
    if(!wrap||!taskId||!ui.activeDetail?.team?.jobs.some(j=>j.taskId===taskId))throw new Error('工位已切换，请重新核对');
    const actions={'lead-file-approve':'changeset.approve','lead-file-reject':'changeset.reject','lead-file-rebase':'changeset.rebase',
      'lead-command-once':'command.approve','lead-command-reject':'command.reject'};
    if(!actions[act]||wrap.hasAttribute('aria-busy'))return;
    wrap.setAttribute('aria-busy','true');
    try{
      const command=act.startsWith('lead-command-');
      const updated=await rpc(actions[act],command?{approvalId:id,scope:'once'}:{changeId:id});
      await refreshAll(true);
      if(dialog.open&&wrap.isConnected)await showLeadReview(taskId);
      toast(updated?.status==='conflict'?'文件已被修改，已阻止写入':updated?.status==='applied'?'已写入 '+updated.relativePath:
        act==='lead-file-rebase'?'已重建，请再核对新差异':act.endsWith('-reject')?'已驳回':'已批准本次执行');
    }finally{wrap.removeAttribute('aria-busy')}
    return;
  }
  if(act==='lead-draft')return sendLeadNote('请按刚才的讨论拟好分工，先不派发。','plan');
  if(act==='lead-check')return sendLeadNote('先联系各位成员，确认他们理解各自的职责，不要开工。','check');
  if(act==='lead-interim')return sendLeadNote('请先直接回答我的原问题。根据已有回复说清建议、理由、待确认事项和哪些工作还没落实。不要新增派发。','chat');
  if(act==='lead-receipt'){
    const active=ui.activeDetail?.session,id=trigger.dataset.id;
    if(!active)return;
    const owner=active.id===id?active.parentSessionId:active.id;
    if(!owner)return;
    const latest=await rpc('session.get',{sessionId:owner});
    if(active.id!==ui.activeSessionId)return;
    const job=latest.team?.jobs.find(j=>j.taskId===id);
    if(!job||job.ready||job.accepted||job.outdated||job.status!=='done'||!job.reviewRunId)
      throw new Error('交付已更新，请重新打开');
    const waiting=latest.team.jobs.filter(j=>j.status==='waiting'&&j.after.some(n=>latest.team.jobs[n-1]?.taskId===id));
    openModal('核对'+job.job+'的文字交付',`<section class="coord-review">
      <p>请核对这份回复是否满足要求。${waiting.length?'验收后，「'+esc(waiting.map(j=>j.job).join('、'))+'」满足其余条件时将开始执行，使用模型额度。':'验收后主控可能继续汇总并使用模型额度。'}</p>
      <div class="msg-text md">${teamReportMarkdown(job.reply||job.summary||'')}</div>
      <form method="dialog" class="actions">
        <button type="submit" class="btn" value="dismiss" autofocus>暂不验收</button>
        <button type="button" class="btn primary" data-action="lead-confirm-report"
          data-id="${esc(id)}" data-owner="${esc(owner)}" data-run="${esc(job.reviewRunId)}">验收并继续</button>
      </form></section>`,true);
    return;
  }
  if(act==='lead-confirm-report'){
    const {id,owner,run}=trigger.dataset;
    if(!owner||!run||![id,owner].includes(ui.activeSessionId))throw new Error('交付已更新，请重新核对');
    trigger.disabled=true;
    try{
      await rpc('dispatch.accept',{sessionId:owner,taskId:id,expectedRunId:run});
      dialog.close();await refreshAll(true);
    }finally{trigger.disabled=false}
    return;
  }
  if(act==='lead-arm'){
    ui.leadForSession=ui.activeSessionId===ui.leadForSession?null:ui.activeSessionId;
    ui.leadPins=[];ui.leadReview=true;render();$('#draft')?.focus();return;
  }
  if(act==='lead-pins'){editTeamPins();return}
  if(act==='lead-pin-add'){
    const holder=dialog.querySelector('[data-lead-pins]');
    if(holder.children.length>=6)throw new Error('最多指定 6 个岗位');
    holder.insertAdjacentHTML('beforeend',teamPinRow());return;
  }
  if(act==='lead-pin-remove'){trigger.closest('.lead-pin-row').remove();return}
  if(act==='lead-pin-clear'){ui.leadPins=[];dialog.close();render();return}
  if(act==='lead-adjust'){adjustLeadPlan();return}
  if(act==='lead-replan'){
    openModal('让主控重排',`<form class="stack" data-form="lead-replan" data-version="${esc(JSON.stringify(currentTeamParams()))}"><label>调整要求<textarea rows="4" name="adjustment" placeholder="例如，增加独立的 QC 验收，等两位工程师交付后再检查。" maxlength="2000" required></textarea></label>
      <div class="actions">${btn('取消','close-modal')}<button class="btn primary" type="submit">重新安排</button></div></form>`);return;
  }
  if(act==='lead-approve'||act==='lead-retry'){
    trigger.disabled=true;
    try{await rpc(act==='lead-approve'?'team.approve':'team.retry',currentTeamParams());await refreshAll(true)}
    finally{trigger.disabled=false}
  }
}
async function leadSubmit(form,kind){
  if(kind==='lead-pins'){
    ui.leadPins=[...form.querySelectorAll('.lead-pin-row')].map(row=>({job:row.querySelector('[name=job]').value.trim(),choice:readStation(row)}));
    dialog.close();render();$('#draft')?.focus();return;
  }
  const version=JSON.parse(form.dataset.version);
  if(kind==='lead-adjust'){
    const choices=[];
    const jobs=[...form.querySelectorAll('.lead-edit')].map(row=>{
      const field=name=>row.querySelector('[name="'+name+'"]').value.trim();
      const seat=choices.push(leadRoute(readStation(row)));
      return {seat,job:field('job'),brief:field('brief'),accept:field('accept'),
        after:[...row.querySelectorAll('input[name=dep]:checked')].map(d=>Number(d.value))};
    });
    await rpc('team.approve',{...version,choices,jobs});
  }else if(kind==='lead-replan'){
    await rpc('team.retry',{...version,adjustment:form.elements.adjustment.value});
  }
  dialog.close();await refreshAll(true);
}

async function submitComposer(overrideText, overrideMode) {
  const attachments = (ui.draftAttachments || []).slice();
  const attachNote = formatAttachmentNote(attachments);
  const rawText = (overrideText ?? ui.draft).trim();
  const text = [rawText, attachNote].filter(Boolean).join('\n').trim();
  if (!text) return;
  if ((ui.view !== 'session' || ui.activeDetail?.session.provider === 'demo') && draftProfile().provider === 'demo') {
    openProviderModal(); toast('请先连接模型，再发送消息'); return;
  }
  ui.lastSentMessage = rawText;       // ArrowUp recall source
  const active=ui.view==='session'?ui.activeDetail?.session:null;
  if(active&&ui.activeDetail.team&&!['complete','cancelled'].includes(ui.activeDetail.team.phase)){
    if(attachments.length)throw new Error('团队讨论暂时只接受文字，附件已保留');
    await sendLeadNote(rawText,null,true);return;
  }
  const requested=(overrideMode??ui.composeMode);
  const canOrchestrate=active?active.mode==='solo'&&active.authority==='personal'&&!active.parentSessionId&&active.origin==='personal'&&active.status!=='running':
    ui.view==='home'&&requested!=='manual'&&!ui.draftSource;
  if(canOrchestrate&&((!active&&requested==='auto')||(active&&ui.leadForSession===active.id)||considerTeam(rawText))){
    await startLeadTeam(rawText,text,active);return;
  }
  const planningChoices=canOrchestrate&&!attachments.length&&!declinesCollaboration(rawText)?
    cachedLeadChoices(active||draftProfile()):undefined;
  ui.completionMenu = null;

  if (ui.view === 'session' && ui.activeSessionId) {
    if(ui.activeDetail?.session.parentSessionId&&ui.activeDetail.session.status==='waiting'&&!ui.activeDetail.runs.length){
      if(attachments.length)throw new Error('待开工的成员仅接收文字补充');
      await sendDirective(ui.activeSessionId,undefined,text);
      if(ui.draft.trim()===rawText)ui.draft='';
      await refreshAll(true);return;
    }
    if(ui.activeDetail?.session.status==='running'){
      if(attachments.length)throw new Error('实时补充仅支持文字，附件请在本轮后发送');
      const run=ui.activeDetail.runs[0];
      if(run?.subtaskId){await openWorkbenchTask(ui.activeSessionId,run.subtaskId,true);ui.directDrafts.set(run.subtaskId,text);render();$('#desk-message')?.focus();return}
      await sendDirective(ui.activeSessionId,undefined,text,run?.id);
      if(ui.draft.trim()===rawText)ui.draft='';
      await refreshAll(true);return;
    }
    if(ui.activeDetail?.session.mode==='auto'&&['needs_check','planned','pending_approval','paused','review'].includes(ui.activeDetail.session.status)){
      if(ui.activeDetail.session.status==='planned'){toast('先确认分工，岗位和工作内容都可以直接修改');return;}
      const target=focusStep(ui.activeDetail);
      if(target){ui.directDrafts.set(target.id,text);await openWorkbenchTask(ui.activeSessionId,target.id,true);$('#desk-message')?.focus();toast('请确认接收指令的成员');return}
    }
    ui.streamingText = '';
    await rpc('session.sendMessage', { sessionId: ui.activeSessionId, content: text,planningChoices, ...(attachments.length ? { attachments } : {}), ...(ui.activeDetail?.session.provider === 'demo' ? {provider: activeProfile().provider, modelId: activeProfile().modelId, engine: effectiveEngine()} : {}) });
    if (ui.draft.trim() === (overrideText ?? rawText)) ui.draft = '';
    ui.draftAttachments = [];
    await refreshAll(true);
    $('#draft')?.focus();
    return;
  }

  const isDesk = ui.view === 'desk';
  const mode = isDesk ? 'solo' : (overrideMode ?? ui.composeMode);
  ui.streamingText = '';
  const detail = await rpc('session.create', {
    ...ui.draftExecution,
    prompt: text,planningChoices,
    workspaceId: displayedWorkspaceId(),
    usePersonalWorkspace: !isDesk&&!displayedWorkspaceId(),
    initialPermission:ui.initialPermission||undefined,
    mode,
    leadRoleId: isDesk ? ui.desk : draftLeadChar(),
    source: isDesk ? 'desk' : ui.draftSource?.room || 'desktop',
    roomSessionIds: isDesk ? undefined : ui.draftSource?.sessionIds,
    origin: isDesk ? 'desk' : (mode === 'solo' ? 'personal' : 'office'),
    authority: isDesk ? 'worker' : 'personal',
  });
  ui.draft = '';
  ui.draftAttachments = [];
  if (isDesk) { ui.inspectorTab = 'team'; ui.inspectorOpen = window.innerWidth >= 1060; }
  ui.draftSource = null;
  ui.draftExecution = null;
  ui.initialPermission=null;
  ui.activeSessionId = detail.session.id;
  ui.activeDetail = detail;
  ui.view = 'session';
  await refreshAll(true);
  $('#draft')?.focus();
}

// At compact widths the inspector becomes a drawer. Never cover a pending decision on resize.
window.matchMedia('(max-width: 1059px)').addEventListener('change', event => {
  if (event.matches && inWorkbench() && ui.inspectorOpen) { ui.inspectorOpen = false; render(); }
});
let pendingUploadTarget = null;

// ---- Events ----
document.addEventListener('change', async e => {
  if(e.target.dataset.change==='lead-review'){ui.leadReview=e.target.checked;render();return}
  if(e.target.dataset.change==='initial-permission'){ui.initialPermission=e.target.value||null;return;}
  if(e.target.matches('[data-station-role]')){
    const picker=e.target.closest('[data-route-picker]');
    updateStation(picker,{...JSON.parse(picker.dataset.choice),roleId:e.target.value});
    return;
  }
  const form=e.target.closest('form[data-form="approve-plan"]');
  if(form){ui.deskDrafts.set(form.dataset.id,{budget:form.elements.budget.value});return;}
  if (e.target.dataset?.change === 'session-permission') {
    const target = e.target.value;
    const activeSession = ui.activeDetail?.session || ui.sessions.find(s => s.id === ui.activeSessionId);
    const readonlyLocked = Boolean(ui.permissionInfo?.readonly || engineKind(activeSession?.engine) === 'readonly' || activeSession?.origin === 'room');
    if (readonlyLocked && target !== 'ask') {
      await refreshAll(true);
      toast(ui.permissionInfo?.readonlyReason || '只读会话或房间讨论禁止开启自动写入或全自动模式');
      return;
    }
    // Greying guard: block selecting full-auto when the workspace isn't an isolated worktree.
    if (target === 'full-auto' && ui.permissionInfo?.fullAuto?.allowed === false) {
      await refreshAll(true); // reverts the <select> to the actual stored mode
      toast(ui.permissionInfo?.fullAuto?.reason || '全自动需要在独立的 Git worktree 中运行');
      return;
    }
    try {
      await rpc('session.setPermission', { sessionId: ui.activeSessionId, permission: target });
      await refreshAll(true);
      const label = (PERMISSION_MODES.find(m => m.id === target) || PERMISSION_MODES[0]).label;
      toast(`权限模式：${label}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err));
      await refreshAll(true);
    }
    return;
  }
  if (e.target.dataset?.change === 'harness-field') {
    const key = e.target.dataset.key;
    try {
      const patch = {};
      if (key === 'commandTimeoutSec') patch.commandTimeoutMs = Math.max(5000, Math.min(600000, Number(e.target.value || 120) * 1000));
      else if (['maxStepsPerRun','maxTokensPerRun','maxMinutesPerRun','maxTokensPerDay'].includes(key)) patch[key] = Number(e.target.value);
      else return;
      ui.harnessSettings = await rpc('settings.updateHarness', patch);
      render();
      toast('已保存设置');
    } catch (err) { toast(err instanceof Error ? err.message : String(err)); }
    return;
  }
  if (e.target.dataset?.change === 'network-field') {
    const key = e.target.dataset.key;
    try {
      ui.networkSettings = await rpc('settings.updateNetwork', { [key]: e.target.value });
      render();
      toast('已更新搜索源');
    } catch (err) { toast(err instanceof Error ? err.message : String(err)); }
    return;
  }
  if (e.target.id !== 'hidden-art-input' || !pendingUploadTarget) return;
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const { characterId, slot } = pendingUploadTarget;
  pendingUploadTarget = null;
  try {
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.readAsDataURL(file);
    });
    await rpc('character.uploadArt', { characterId, slot, mimeType: file.type || 'image/png', base64 });
    await refreshAll(true);
    if (dialog.open) openCardSettings(getCharacter(characterId));
    toast(`已上传 ${getCharacter(characterId).name} 的自定义${slot === 'portrait' ? '立绘' : '头像'}`);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
});

document.addEventListener('click', async e => {
  const trigger = e.target.closest('[data-action]');
  if (!trigger || trigger.disabled) return;
  const act = trigger.dataset.action;
  const id = trigger.dataset.id;
  try {
    if (act === 'close-modal') { dialog.close(); return; }
    if(act.startsWith('lead-')){await leadAction(act,trigger);return}
    if (act === 'toggle-nav') { ui.navOpen = !ui.navOpen; render(); return; }
    if (act === 'bench-task') { await openWorkbenchTask(id, trigger.dataset.step); return; }
    if (act === 'bench-return') { await openAssistant(id); return; }
    if (act === 'model-display') { openModelDisplay(id);return; }
    if (act === 'bench-new') { openBenchComposer(trigger.dataset.workspace); return; }
    if (act === 'toggle-member') {
      if (ui.expandedMembers.has(id)) ui.expandedMembers.delete(id); else ui.expandedMembers.add(id);
      render(); return;
    }
    if (act === 'bench-tab') { ui.benchTab = id; render(); return; }
    if (act === 'fold-tree') {
      if (ui.folded.has(id)) ui.folded.delete(id); else ui.folded.add(id);
      render(); return;
    }
    if (act === 'bench-direct') {
      const step = ui.activeDetail?.subtasks.find(s=>s.id===id);
      if (!step) return;
      const serviceId = deskRoute(step,ui.activeDetail.session)[0];
      if (!stationServices()[serviceId]) { openBenchComposer(ui.activeDetail.session.workspaceId); return; }
      startDesk(step.roleId, {serviceId, engine:step.engine, provider:step.provider, modelId:step.modelId}, ui.activeDetail.session.workspaceId);
      return;
    }
    if (act === 'nav') {
      saveSessionDraft();
      if (id === 'home') switchSurface('personal');
      if (id === 'office' || id === 'studio' || Object.hasOwn(rooms,id)) {
        switchSurface('office');
        ui.inspectorOpen = false;
      }
      if (isComingSoon(id)) { toast(COMING_SOON_ROOMS[id]); return; }
      ui.view = id; ui.navOpen = false; if(id==='roles') void syncCardCatalog(); if (Object.hasOwn(rooms,id)) await refreshAll(true); else render(); return;
    }
    if(act==='flight'){
      if(!flightGroups.some(([key])=>key===id))return;
      if(!dialog.open)openModal('会话仪表盘',`<div class="flight-panel" data-filter="${id}"></div>`);
      updateFlightPanel(id);return;
    }
    if(act==='flight-open'){
      const item=ui.sessions.find(s=>s.id===id);
      if(!item){updateFlightPanel();return;}
      dialog.close();
      if(isTeamSession(item)&&!item.teamPhase)await openWorkbenchTask(id);
      else await openAssistant(id);
      return;
    }
    if(act==='resume-recent'){await openAssistant(id);return;}
    if(act==='work-tools'){
      openModal('工具与技能',`<div class="stack">
        ${ui.activeSessionId?btn('文件与 Git','tool-drawer',{id:'files',icon:'folder'})+btn('变更与审批','tool-drawer',{id:'diff',icon:'diff'})+btn('上下文与额度','tool-drawer',{id:'harness',icon:'layers'}):''}
        ${btn('联网与搜索','work-settings',{id:'network',icon:'globe'})}
        ${btn('MCP 与技能','work-settings',{id:'mcp',icon:'plug'})}
      </div>`);return;
    }
    if(act==='tool-drawer'){dialog.close();ui.inspectorOpen=true;ui.inspectorTab=id;render();return}
    if(act==='work-settings'){dialog.close();ui.view='settings';ui.settingsTab=id;render();return}
    if(act==='compose-mode'){
      const draft=ui.draft,execution=ui.draftExecution,attachments=ui.draftAttachments,workspace=ui.selectedWorkspaceId;
      switchSurface(id==='manual'?'office':'personal');
      Object.assign(ui,{composeMode:id,view:'home',activeSessionId:null,activeDetail:null,inspectorOpen:false,
        draft,draftExecution:execution,draftAttachments:attachments,selectedWorkspaceId:workspace});
      render();$('#draft')?.focus();return;
    }
    if (act === 'new-task') {
      saveSessionDraft();
      if (stage() === 'office' && !id) { openBenchComposer(); return; }
      switchSurface(id==='manual'?'office':'personal');
      ui.inspectorOpen=false;ui.initialPermission=null;ui.leadReview=true;ui.leadPins=[];ui.leadForSession=null;
      ui.draftAttachments = [];
      ui.draftExecution = null;
      ui.draftSource = null;
      ui.draft = '';
      ui.composeMode = id === 'manual' ? 'manual' : id === 'auto' ? 'auto' : 'solo';
      ui.view = 'home';
      ui.activeSessionId = null;
      ui.activeDetail = null;
      ui.streamingText = '';
      render();
      $('#draft')?.focus();
      return;
    }
    if (act === 'stage') {
      saveSessionDraft();
      if (id === stage()) {
        if (id === 'office') { ui.view='office'; ui.inspectorOpen=false; }
        else ui.view=ui.activeSessionId ? 'session' : 'home';
      } else switchSurface(id);
      ui.navOpen = false;
      await refreshAll(true);
      return;
    }
    if(act==='card-filter'){connectedCardsOnly=id==='matched';render();return}
    if(act==='card-sync'){await syncCardCatalog(true);return}
    if (act === 'open-desk') {
      const pick=trigger.closest('.holo-card-scene') && cardEdition(getCharacter(id),cardCatalog().get(id)||[]).pick;
      const bound=ui.roles?.find(r=>r.id===id&&r.serviceId);
      const route=pick||bound;
      startDesk(id, route?{serviceId:route.serviceId,modelId:route.modelId??route.model??'',provider:route.provider,engine:route.engine}:null, ui.selectedWorkspaceId);
      return;
    }
    if (act === 'office-pause') { ui.officePaused=!ui.officePaused;render();return; }
    if (act === 'office-jobs') {
      const person=officePeople().find(p=>p.role.id===id);
      if(!person)return;
      openModal(person.role.name+' 的任务',`<div class="stack">${person.jobs.map(job=>
        `<button class="btn office-job-link" ${officeAction({role:person.role,jobs:[job]})}>${esc(job.label+' · '+job.title+' · '+(job.route.modelId||''))}</button>`).join('')}</div>`);
      dialog.querySelectorAll('.office-job-link').forEach(button=>button.addEventListener('click',()=>dialog.close(),{once:true}));
      return;
    }
    if (act === 'toggle-office-layout') {
      ui.officeLayout = ui.officeLayout === 'map' ? 'list' : 'map';
      ui.appPrefs = await rpc('settings.updateApp', { officeLayout: ui.officeLayout }).catch(() => ({ ...ui.appPrefs, officeLayout: ui.officeLayout }));
      render();
      return;
    }
    if (act === 'toggle-inspector') { ui.inspectorOpen = !ui.inspectorOpen; render(); return; }
    if (act === 'toggle-sidebar') { ui.sidebarCollapsed = !ui.sidebarCollapsed; render(); return; }
    if (act === 'toggle-search') {
      ui.searchOpen = !ui.searchOpen;
      if (!ui.searchOpen) ui.sessionQuery = '';

      if (ui.sidebarCollapsed) ui.sidebarCollapsed = false;
      render();
      $('#session-search')?.focus();
      return;
    }
    if (act === 'session-ws') { ui.sessionWs = id; render(); return; }
    if (act === 'session-tab') {
      ui.sessionTab = id || 'active';
      ui.sessionMenu = null;
      render();
      return;
    }
    if (act === 'open-session-menu') {
      e.stopPropagation();
      const rect = trigger.getBoundingClientRect();
      ui.sessionMenu = { sessionId: id, x: rect.right - 170, y: rect.bottom + 4 };
      renderSessionContextMenu();
      return;
    }
    if (act === 'close-session-menu') {
      ui.sessionMenu = null;
      renderSessionContextMenu();
      return;
    }
    if (act === 'task-toggle-pin') {
      ui.sessionMenu = null;
      const session = findSessionById(id);
      if (!session) return;
      await rpc('session.pin', { sessionId: id, pinned: !session.pinned });
      await refreshAll(true);
      toast(session.pinned ? '已取消置顶' : '已置顶会话');
      return;
    }
    if (act === 'open-rename-task') {
      ui.sessionMenu = null;
      renderSessionContextMenu();
      const session = findSessionById(id);
      if (session) openRenameSessionModal(session);
      return;
    }
    if (act === 'open-move-task') {
      ui.sessionMenu = null;
      renderSessionContextMenu();
      const session = findSessionById(id);
      if (session) openMoveSessionModal(session);
      return;
    }
    if (act === 'task-archive') {
      ui.sessionMenu = null;
      await rpc('session.archive', { sessionId: id, archived: true });
      await refreshAll(true);
      toast('已归档会话（可在侧栏「归档」中随时查看或恢复）');
      return;
    }
    if (act === 'task-unarchive') {
      ui.sessionMenu = null;
      await rpc('session.archive', { sessionId: id, archived: false });
      await refreshAll(true);
      toast('已恢复到活跃会话');
      return;
    }
    if (act === 'task-delete') {
      ui.sessionMenu = null;
      await rpc('session.delete', { sessionId: id });
      await refreshAll(true);
      toast('已移入回收站');
      return;
    }
    if (act === 'task-restore') {
      ui.sessionMenu = null;
      const restored = await rpc('session.restore', { sessionId: id });
      await refreshAll(true);
      toast(restored?.archivedAt ? '已恢复到归档' : '已恢复会话');
      return;
    }
    if (act === 'task-purge') {
      ui.sessionMenu = null;
      await rpc('session.purge', { sessionId: id });
      if (ui.activeSessionId === id) {
        ui.activeSessionId = null;
        ui.activeDetail = null;
        ui.view = 'home';
      }
      await refreshAll(true);
      toast('已永久删除该会话');
      return;
    }
    if (act === 'trash-clear') {
      const res = await rpc('trash.clear');
      if (ui.activeDetail?.session.deletedAt) {
        ui.activeSessionId = null;
        ui.activeDetail = null;
        ui.view = 'home';
      }
      await refreshAll(true);
      toast(res.remaining === 0 ? `已清空回收站（共 ${res.deleted} 条）` : `已删除 ${res.deleted} 条，剩余 ${res.remaining} 条`);
      return;
    }
    if (act === 'clean-demo-tasks') {
      const demoSessions = ui.sessions.filter(t => t.provider === 'demo' && t.status !== 'running');
      for (const dt of demoSessions) {
        await rpc('session.delete', { sessionId: dt.id });
      }
      await refreshAll(true);
      toast(`已将 ${demoSessions.length} 条历史演示对话移入回收站`);
      return;
    }
    if (act === 'show-session-tools' || act === 'refresh-session-tools') {
      if (act === 'show-session-tools') { ui.inspectorOpen = true; ui.inspectorTab = id; }
      render();
      await refreshSessionTools();
      render();
      return;
    }
    if (act === 'refresh-cli-status') {
      await ensureCliStatus(true);
      render();
      toast('已完成本机外部 CLI 检测');
      return;
    }
    if (act === 'dispatch-family') {
      await openWorkbenchTask(id, null, true);
      Object.assign(ui, { inspectorOpen:true, inspectorTab:'dispatches' });
      render(); return;
    }
    if (act === 'dispatch-recheck') {
      const session=ui.activeDetail?.session;
      if(!session)return;
      await rpc('dispatch.recheck',{sessionId:session.parentSessionId||session.id,taskId:id});
      await refreshAll(true);
      return;
    }
    if(act==='edit-directives'){
      const sessionId=ui.activeSessionId;
      const data=await rpc('session.pendingDirectives',{sessionId,stepId:id});
      if(!data.content){toast('当前没有待发指令');return}
      openModal('检查待发指令',`<form class="stack" data-form="edit-directives" data-id="${esc(id)}" data-session-id="${esc(sessionId)}" data-revision="${esc(data.revision)}">
        <p>只有下方保留的文字会随本次任务交给成员。清空并保存可以撤回全部待发内容，历史操作仍有记录。</p>
        <textarea name="content" rows="12" maxlength="12000" aria-label="待发指令">${esc(data.content)}</textarea>
        <div class="actions">${btn('取消','close-modal')}<button type="submit" class="btn primary">保存待发指令</button></div></form>`);
      return;
    }
    if (act === 'dispatch-rework') {
      const session = ui.activeDetail?.session;
      const own = session?.parentSessionId && id === session.id;
      const task = own ? sessionToolsFor(session)?.ownTask : sessionToolsFor(session)?.dispatches?.rows?.find(t => t.taskId === id);
      if (!task?.canRework) return;
      openModal('要求返工', `<p>${esc(task.title)} · ${esc(getCharacter(task.roleId,task.modelId).name)}</p>
        <textarea id="rework-note" rows="5" maxlength="4000" placeholder="哪些地方需要修改？请写明验收标准"></textarea>
        <p>将交回原工位执行，消耗新的模型额度。${task.isStep ? '依赖此结果的后续工位需要重新交接。' : ''}</p>
        <div class="actions">${btn('取消','close-modal')}<button class="btn primary" data-session-id="${esc(own ? session.parentSessionId : session.id)}" data-id="${esc(id)}" data-action="send-rework">提交返工</button></div>`);
      return;
    }
    if (act === 'send-rework') {
      const note = $('#rework-note').value.trim();
      if (!note) return toast('请填写修改要求');
      if (ui.sessionToolMutation) return;
      ui.sessionToolMutation = true;
      render();
      try {
        await rpc('dispatch.rework', { sessionId:trigger.dataset.sessionId, taskId:id, note });
        dialog.close();
        await refreshAll(true);
        toast('已交回原工位返工');
      } finally { ui.sessionToolMutation = false; render(); }
      return;
    }
    if (act === 'dispatch-land-plan') {
      const session = ui.activeDetail?.session;
      if (!session || ui.sessionToolMutation) return;
      const owner = id === session.id && session.parentSessionId || session.id;
      ui.sessionToolMutation = true;
      render();
      try {
        const plan = await rpc('dispatch.plan', { sessionId: owner, taskId: id });
        const list = (title, items, cls = '') => items?.length
          ? `<div class="land-section ${cls}"><strong>${esc(title)}（${items.length}）</strong><ul>${items.map(item => `<li>${esc(item)}</li>`).join('')}</ul></div>`
          : '';
        openModal('合流预演确认', `
          <div class="land-plan-grid">
            <div><small>合流模式</small><b>${esc(plan.mode === 'git-merge-tree' ? 'Git 整合树快进合并' : 'Broker 变更集验收')}</b></div>
            <div><small>目标分支</small><b>${esc(plan.targetBranch || '当前工作区')}${plan.targetHeadOid ? ` · ${esc(plan.targetHeadOid.slice(0, 7))}` : ''}</b></div>
            <div><small>候选 Tree</small><b class="mono">${esc(plan.candidateTreeOid ? plan.candidateTreeOid.slice(0, 7) : '—')}</b></div>
            <div><small>交付快照</small><b class="mono">${esc(plan.capturedTreeOid ? plan.capturedTreeOid.slice(0, 7) : '未记录')}${plan.staleVerification ? '（已过期）' : ''}</b></div>
          </div>
          ${plan.diffSummary ? `<p class="ip-note">变更规模：${esc(plan.diffSummary)}</p>` : ''}
          ${list('阻塞项（需处理后才能合流）', plan.blockers, 'land-blocker')}
          ${list('提醒', plan.warnings, 'land-warning')}
          ${list('冲突文件', plan.conflictFiles, 'land-blocker')}
          ${list('与主目录重叠的脏改动', plan.dirtyOverlaps, 'land-blocker')}
          ${list('本次改动文件', plan.changedFiles)}
          ${plan.diffStat ? `<pre class="session-tool-text">${esc(plan.diffStat)}</pre>` : ''}
          ${plan.canLand && plan.mode === 'git-merge-tree' ? `
            <div class="land-form">
              <strong>逐文件核对 · 全部批准后一次合入</strong>
              ${(plan.reviews||[]).map(r=>`<details><summary>${esc(r.path)}</summary><pre class="session-tool-text">${esc(r.diff)}</pre>
                <label><input type="checkbox" data-land-file="${esc(r.path)}"> 批准此文件</label></details>`).join('')}
              <label>合流前验证命令（${plan.requiresVerification?'必填':'可选'}，在独立整合目录执行）
                <input id="land-verify-cmd" type="text" placeholder="例如：pnpm test 或 node --test" maxlength="240" />
              </label>
              <label>合流备注（可选）
                <input id="land-note" type="text" placeholder="记录本次合流说明" maxlength="240" />
              </label>
              <label class="land-check"><input id="land-cleanup-wt" type="checkbox" checked /> 合流成功后清理该工位的独立 worktree</label>
            </div>` : ''}
          ${plan.canLand && plan.mode !== 'git-merge-tree' ? `
            <div class="land-form"><label>合流备注（可选）<input id="land-note" type="text" maxlength="240" /></label></div>` : ''}
          <div id="land-result-box"></div>
          <div class="actions">
            ${btn('关闭', 'close-modal')}
            ${plan.canLand ? `<button type="button" class="btn primary" data-action="dispatch-land" data-require-verify="${plan.requiresVerification?1:0}" data-session-id="${esc(owner)}" data-id="${esc(id)}" data-head="${esc(plan.targetHeadOid)}" data-branch="${esc(plan.targetBranch)}" data-merge="${esc(plan.mergedTree)}" data-tree-oid="${esc(plan.candidateTreeOid || '')}">${plan.mode === 'git-merge-tree' ? '确认整合与合流' : '确认验收'}</button>` : ''}
          </div>`, true);
      } finally {
        ui.sessionToolMutation = false;
        render();
      }
      return;
    }
    if (act === 'dispatch-land') {
      const sessionId = trigger.dataset.sessionId;
      if (!sessionId || ui.sessionToolMutation) return;
      const verifyCommand = $('#land-verify-cmd')?.value?.trim() || '';
      if(trigger.dataset.requireVerify==='1'&&!verifyCommand){
        $('#land-verify-cmd')?.focus();toast('请先填写合流前验证命令');return;
      }
      const note = $('#land-note')?.value?.trim() || '';
      const cleanupWorktree = $('#land-cleanup-wt') ? Boolean($('#land-cleanup-wt').checked) : true;
      const expectedTreeOid = trigger.dataset.treeOid || undefined;
      ui.sessionToolMutation = true;
      trigger.disabled = true;
      try {
        const res = await rpc('dispatch.land', { sessionId, taskId: id, verifyCommand, expectedTreeOid, cleanupWorktree, note,
          expectedHead:trigger.dataset.head,expectedBranch:trigger.dataset.branch,expectedMerge:trigger.dataset.merge,
          approvedFiles:[...dialog.querySelectorAll('[data-land-file]:checked')].map(el=>el.dataset.landFile) });
        if (!res?.landed) {
          const box = $('#land-result-box');
          if (box) {
            box.innerHTML = `<div class="land-section land-blocker"><strong>整合验证未通过（退出码 ${esc(String(res?.verificationExitCode ?? 1))}），主工作区与隔离目录均未改动</strong>${res?.verificationOutput ? `<pre class="session-tool-text">${esc(res.verificationOutput)}</pre>` : ''}</div>`;
          }
          await refreshSessionTools(sessionId);
          toast('整合验证未通过，已保持工作区原状');
          return;
        }
        dialog.close();
        await refreshAll(true);
        toast(res.mergeCommitOid ? `已合入目标分支（${res.mergeCommitOid.slice(0, 7)}）` : '已完成合流验收');
      } finally {
        ui.sessionToolMutation = false;
        if (trigger.isConnected) trigger.disabled = false;
        render();
      }
      return;
    }
    if (act === 'dispatch-accept') {
      const session = ui.activeDetail?.session;
      if (!session || ui.sessionToolMutation) return;
      ui.sessionToolMutation = true;
      render();
      try {
        const owner = id === session.id && session.parentSessionId || session.id;
        const result = await rpc('dispatch.accept', { sessionId: owner, taskId: id });
        if (result?.changeIds?.length) {
          if (owner !== session.id) await openWorkbenchTask(owner, null, true);
          Object.assign(ui, { inspectorOpen:true, inspectorTab:'diff', selectedDiffId:result.changeIds[0] });
          await refreshAll(true);
          return toast('请逐文件核对并批准写入，完成后再次验收');
        }
        await refreshSessionTools();
        toast(result?.worktreeKeptReason ? `已验收 · ${result.worktreeKeptReason}` : '已验收该派遣任务');
      } finally {
        ui.sessionToolMutation = false;
        render();
      }
      return;
    }
    if (act === 'confirm-checkpoint-undo' || act === 'confirm-dispatch-cancel') {
      const session = ui.activeDetail?.session;
      const data = sessionToolsFor(session);
      if (!data || ui.sessionToolMutation) return;
      const undo = act === 'confirm-checkpoint-undo';
      const item = undo ? data.checkpoints.rows?.[0] : data.dispatches.rows?.find(task => task.taskId === id);
      if (!item || (undo ? item.id !== id || checkpointBlockReason(session, item) : !item.canCancel)) return;
      openModal(undo ? '确认撤销文件修改' : '确认取消后台任务', `
        <p>${undo ? `把以下文件恢复到 ${esc(checkpointTime(item.createdAt))} 这轮写入前的状态。此操作不能重做。` : `停止「${esc(item.title)}」？任务已经写入的文件不会自动恢复。`}</p>
        ${undo ? `<ul class="session-tool-paths">${item.paths.map(file => `<li>${esc(file)}</li>`).join('')}</ul>` : ''}
        <div class="actions">${btn('返回', 'close-modal')}<button type="button" class="ip-btn danger" data-action="${undo ? 'perform-checkpoint-undo' : 'perform-dispatch-cancel'}" data-session-id="${esc(session.id)}" data-id="${esc(id)}">${undo ? '确认撤销' : '确认取消任务'}</button></div>`);
      return;
    }
    if (act === 'perform-checkpoint-undo' || act === 'perform-dispatch-cancel') {
      const sessionId = trigger.dataset.sessionId;
      if (!sessionId || sessionId !== ui.activeSessionId || ui.sessionToolMutation) return;
      ui.sessionToolMutation = true;
      trigger.disabled = true;
      try {
        if (act === 'perform-checkpoint-undo') {
          const undone = await rpc('checkpoint.undo', { sessionId, checkpointId: id });
          toast(`已撤销上一轮的 ${undone.paths.length} 个文件修改`);
        } else {
          const result = await rpc('dispatch.cancel', { sessionId, taskId: id });
          toast(result.cancelled ? '已取消后台任务' : '任务状态已变化，未取消');
        }
        dialog.close();
      } finally {
        ui.sessionToolMutation = false;
        if (trigger.isConnected) trigger.disabled = false;
        await refreshSessionTools(sessionId);
        render();
      }
      await refreshAll(true);
      return;
    }
    if (act === 'rail') {
      if (ui.inspectorOpen && ui.inspectorTab === id) {
        ui.inspectorOpen = false;
      } else {
        ui.inspectorOpen = true;
        ui.inspectorTab = id;
        if (id === 'files') {
          const wsId = displayedWorkspaceId();
          if (wsId) ui.gitOutput = await rpc('workspace.git', { workspaceId: wsId, command: ui.gitCmd });
        }
      }
      render();
      return;
    }
    if (act === 'open-diff-inspector') { ui.inspectorOpen = true; ui.inspectorTab = 'diff'; render(); return; }
    if (act === 'inspect-diff') { ui.inspectorOpen = true; ui.inspectorTab = 'diff'; ui.selectedDiffId = id; render(); return; }
    if (act === 'insp-tab') {
      ui.inspectorTab = id;
      if (id === 'files') {
        const wsId = displayedWorkspaceId();
        if (wsId) ui.gitOutput = await rpc('workspace.git', { workspaceId: wsId, command: ui.gitCmd });
      }
      render();
      return;
    }
    if (act === 'card-finish') {
      ui.appPrefs = await rpc('settings.updateApp',{cardFinish:id});
      render();
      document.querySelector('[data-action="card-finish"][aria-pressed="true"]')?.focus({preventScroll:true});
      return;
    }
    if (act === 'card-mode') {
      if (ui.cardMode !== id) {
        ui.cardMode = id;
        ui.appPrefs = await rpc('settings.updateApp', { cardMode: id }).catch(() => ({ ...ui.appPrefs, cardMode: id }));
        render();
        document.querySelector(`[data-action="card-mode"][aria-pressed="true"]`)?.focus();
      }
      return;
    }
    if (act === 'flip-card') { setCardFace(id); return; }
    if (act === 'set-depth') {
      const group = trigger.closest('.archive-depth');
      if (group.getAttribute('aria-busy') === 'true') return;
      group.setAttribute('aria-busy', 'true');
      try {
        const effort = trigger.dataset.effort;
        const saved = await rpc('character.setReasoningEffort', { characterId: id, effort });
        ui.characterConfig.reasoningEfforts = saved;
        for (const button of document.querySelectorAll('[data-action="set-depth"]')) {
          if (button.dataset.id === id) button.setAttribute('aria-pressed', String(button.dataset.effort === effort));
        }
        if (effort !== 'default' && draftProfile().provider === 'demo') {
          toast('已保存。演示模式不调用模型，切换到支持推理的模型后生效。');
        }
      } finally {
        group.removeAttribute('aria-busy');
      }
      return;
    }
    if (act === 'open-subtask-route') {
      const sessionId = trigger.dataset.sessionId || ui.activeSessionId;
      const detail = ui.activeDetail?.session.id === sessionId ? ui.activeDetail : await rpc('session.get', { sessionId });
      const step = detail?.subtasks?.find(s => s.id === id);
      if (detail && step) openSubtaskRouteModal(detail.session, step);
      return;
    }
    if (act === 'card-settings') { openCardSettings(getCharacter(id)); return; }
    if (act === 'toggle-roster') {
      const current = [...(ui.characterConfig.officeRoster || ['opus', 'gemini', 'deepseek'])];
      let next;
      if (current.includes(id)) {
        if (current.length <= 1) { toast('办公室至少保留 1 位在岗成员'); return; }
        next = current.filter(x => x !== id);
      } else {
        next = [...current.slice(-2), id]; // keep 3 desks full cleanly
      }
      await rpc('character.setRoster', { roster: next });
      await refreshAll(true);
      toast(`已更新办公室上阵名单`);
      return;
    }
    if (act === 'set-lead-char') {
      dialog.close();
      switchSurface('personal');
      void rememberLeadChar(normalizeCharId(id), true);
      ui.view = 'home';
      ui.activeSessionId = null;
      ui.activeDetail = null;
      render();
      toast(`已将 ${getCharacter(id).name} 设为当前主控`);
      return;
    }
    if (act === 'trigger-upload-art') {
      const [characterId, slot] = id.split('::');
      pendingUploadTarget = { characterId, slot };
      $('#hidden-art-input')?.click();
      return;
    }
    if (act === 'reset-art') {
      await rpc('character.resetArt', { characterId: id });
      await refreshAll(true);
      if (dialog.open) openCardSettings(getCharacter(id));
      toast(`已恢复 ${getCharacter(id).name} 默认内置 v2 角色图`);
      return;
    }
    if (act === 'open-new-character') { openNewCharacterModal(); return; }
    if (act === 'delete-custom-char') {
      await rpc('character.deleteCustom', { id });
      dialog.close();
      ui.flippedCards.delete(id);
      await refreshAll(true);
      toast('已删除自定义角色卡');
      return;
    }
    if (act === 'open-workspace') { openWorkspaceModal(); return; }
    if (act === 'pick-native-dir' && desktopBridge) {
      const ws = await desktopBridge.pickWorkspace();
      if (ws) await useWorkspace(ws.id);
      return;
    }
    if (act === 'reveal-native-dir' && desktopBridge) { await desktopBridge.revealWorkspace(id); return; }
    if (act === 'clear-workspace') { if (ui.view === 'desk') ui.deskWorkspaceId = null; else await rememberSelectedWorkspace(null); dialog.close(); await refreshAll(true); return; }
    if (act === 'select-workspace') { await useWorkspace(id); return; }
    if (act === 'remove-workspace') {
      await rpc('workspace.remove', { workspaceId: id });
      if (ui.selectedWorkspaceId === id) await rememberSelectedWorkspace(null);
      if (ui.sessionWs === id) ui.sessionWs = 'all';
      await refreshAll(true);
      if (dialog.open) openWorkspaceModal();
      toast('已从工作区列表移除（不会删除本地文件夹）');
      return;
    }
    if (act === 'open-provider') { openProviderModal(); return; }
    if (act === 'confirm-delete-service') {
      await rpc('provider.removeService', { serviceId: id });
      dialog.close();
      ui.discoveredModels = [];
      await refreshAll(true);
      toast('已删除服务及其密钥');
      return;
    }
    if (act === 'open-settings') {
      ui.view = 'settings';
      ui.settingsTab = id || ui.settingsTab || 'models';
      if (ui.settingsTab === 'models') ui.settingsEngine = null;
      ui.modelFanOpen = false;
      render();
      if (ui.settingsTab === 'models' || ui.settingsTab === 'environment') {
        void ensureCliStatus().then(() => { if (ui.view === 'settings') render(); });
      }
      return;
    }
    if (act === 'engine-page') { ui.settingsEngine = id || null; render(); return; }
    if (act === 'settings-tab') {
      if (id === 'models') ui.settingsEngine = null;
      ui.settingsTab = id || 'general';
      render();
      if (ui.settingsTab === 'models' || ui.settingsTab === 'environment') {
        void ensureCliStatus().then(() => { if (ui.view === 'settings') render(); });
      }
      return;
    }
    if (act === 'settings-jump') {
      ui.settingsTab = id || 'general';
      ui.settingsHit = trigger.dataset.label || null;
      render();
      return;
    }
    if (act === 'set-default-permission') {
      const val = trigger.dataset.val;
      if (!val) return;
      ui.harnessSettings = await rpc('settings.updateHarness', { defaultPermission: val });
      render();
      const label = (PERMISSION_MODES.find(m=>m.id===ui.harnessSettings.defaultPermission)||PERMISSION_MODES[0]).label;
      toast(`新会话默认权限：${label}`);
      return;
    }
    if (act === 'set-app-pref') {
      const key = trigger.dataset.key;
      const val = trigger.dataset.val;
      if (!key) return;
      ui.appPrefs = await rpc('settings.updateApp', { [key]: val });
      if (key === 'cardMode') ui.cardMode = ui.appPrefs.cardMode;
      if (key === 'officeLayout') ui.officeLayout = ui.appPrefs.officeLayout;
      render();
      toast('已保存设置');
      return;
    }
    if (act === 'toggle-app-pref') {
      const key = trigger.dataset.key;
      if (!key) return;
      const nextVal = !ui.appPrefs[key];
      if (!desktopBridge && (key === 'notifyOnComplete' || key === 'notifyOnApproval') && nextVal && typeof Notification !== 'undefined' && Notification.permission === 'default') {
        await Notification.requestPermission().catch(() => {});
      }
      ui.appPrefs = await rpc('settings.updateApp', { [key]: nextVal });
      if (key === 'autoMatchCharacter' && nextVal) {
        ui.manualLeadDraft = null;
        // Turning auto-match on applies to the current model right away, not only to the next switch.
        const prof = activeProfile();
        const strictChar = prof.provider !== 'demo' ? strictMatchCharacterForModel(prof.modelId) : null;
        if (strictChar) await rememberLeadChar(strictChar);
      }
      render();
      toast('已保存设置');
      return;
    }
    if (act === 'jump-settings') {
      ui.settingsTab = id || 'network';
      ui.view = 'settings';
      render();
      return;
    }
    if (act === 'toggle-network-enabled') {
      ui.networkSettings = await rpc('settings.updateNetwork', { enabled: !(ui.networkSettings?.enabled !== false) });
      render();
      toast(ui.networkSettings.enabled ? '已启用联网检索与网页抓取' : '已关闭联网工具');
      return;
    }
    if (act === 'toggle-fetch-approval') {
      ui.networkSettings = await rpc('settings.updateNetwork', { requireFetchApproval: !ui.networkSettings?.requireFetchApproval });
      render();
      toast(ui.networkSettings.requireFetchApproval ? '已开启抓取审批' : '已关闭抓取审批');
      return;
    }
    if (act === 'save-network-form') {
      const splitDomains = str => String(str || '').split(/[\n,，]+/).map(s => s.trim()).filter(Boolean);
      const patch = {
        proxyUrl: ($('#net-proxy-url')?.value || '').trim(),
        allowedDomains: splitDomains($('#net-allowed-domains')?.value),
        blockedDomains: splitDomains($('#net-blocked-domains')?.value),
        timeoutMs: Math.max(2, Math.min(60, Number($('#net-timeout-sec')?.value || 15))) * 1000,
        maxFetchBytes: Math.max(16, Math.min(2048, Number($('#net-max-kb')?.value || 512))) * 1024,
      };
      const ep = $('#net-custom-endpoint');
      if (ep) patch.customSearchEndpoint = ep.value.trim();
      ui.networkSettings = await rpc('settings.updateNetwork', patch);
      render();
      toast('已保存网络配置');
      return;
    }
    if (act === 'open-mcp-modal') {
      const existing = id ? (ui.mcpServers || []).find(s => s.id === id) : null;
      const envText = existing?.env ? JSON.stringify(existing.env, null, 2) : '';
      openModal(existing ? `编辑 MCP：${existing.name}` : '添加 MCP 扩展服务', `
        <form id="mcp-server-form" class="land-form" data-id="${esc(existing?.id || '')}">
          <label>服务名称（英文字母/数字/短横线）
            <input name="name" type="text" required maxlength="60" value="${esc(existing?.name || '')}" placeholder="例如：context7 或 filesystem">
          </label>
          <label>传输协议
            <select name="transport">
              <option value="stdio" ${(!existing || existing.transport === 'stdio') ? 'selected' : ''}>Stdio（本地命令）</option>
              <option value="http" ${existing?.transport === 'http' ? 'selected' : ''}>Streamable HTTP</option>
              <option value="sse" ${existing?.transport === 'sse' ? 'selected' : ''}>SSE</option>
            </select>
          </label>
          <label>Stdio 启动命令（Stdio 时填写）
            <input name="command" type="text" value="${esc(existing?.command || '')}" placeholder="例如：npx">
          </label>
          <label>Stdio 参数（空格分隔，Stdio 时填写）
            <input name="args" type="text" value="${esc((existing?.args || []).join(' '))}" placeholder="例如：-y @modelcontextprotocol/server-filesystem /path">
          </label>
          <label>工作目录（可选，Stdio 时填写）
            <input name="cwd" type="text" value="${esc(existing?.cwd || '')}" placeholder="留空默认当前工作区">
          </label>
          <label>远端 URL（HTTP/SSE 时填写）
            <input name="url" type="url" value="${esc(existing?.url || '')}" placeholder="https://example.com/mcp">
          </label>
          <label>环境变量 JSON（可选，如 {"API_KEY":"..."}）
            <textarea name="envJson" rows="3" placeholder='{"TOKEN": "xxx"}'>${esc(envText)}</textarea>
          </label>
          <div class="actions">
            ${btn('取消', 'close-modal')}
            <button type="button" class="btn primary" data-action="save-mcp-server">保存并启用</button>
          </div>
        </form>`, true);
      return;
    }
    if (act === 'save-mcp-server') {
      const form = $('#mcp-server-form');
      if (!form) return;
      const fd = new FormData(form);
      const envRaw = String(fd.get('envJson') || '').trim();
      let env;
      if (envRaw) {
        try { env = JSON.parse(envRaw); } catch { return toast('环境变量必须是合法 JSON 对象'); }
      }
      const argsStr = String(fd.get('args') || '').trim();
      const payload = {
        ...(form.dataset.id ? { id: form.dataset.id } : {}),
        name: String(fd.get('name') || '').trim(),
        transport: String(fd.get('transport') || 'stdio'),
        command: String(fd.get('command') || '').trim(),
        args: argsStr ? argsStr.split(/\s+/).filter(Boolean) : [],
        cwd: String(fd.get('cwd') || '').trim() || undefined,
        url: String(fd.get('url') || '').trim() || undefined,
        ...(env && typeof env === 'object' ? { env } : {}),
        enabled: true,
      };
      ui.mcpServers = await rpc('mcp.save', payload);
      dialog.close();
      render();
      toast('MCP 服务已保存，下轮对话立即生效');
      return;
    }
    if (act === 'toggle-mcp-server') {
      const cur = (ui.mcpServers || []).find(s => s.id === id);
      if (!cur) return;
      ui.mcpServers = await rpc('mcp.toggle', { id, enabled: !cur.enabled });
      render();
      toast(cur.enabled ? '已停用 MCP 服务' : '已启用 MCP 服务');
      return;
    }
    if (act === 'remove-mcp-server') {
      ui.mcpServers = await rpc('mcp.remove', { id });
      render();
      toast('已移除 MCP 服务');
      return;
    }
    if (act === 'toggle-skill') {
      const enabledNow = trigger.dataset.enabled === '1';
      const skills = await rpc('skills.toggle', { skillId: id, enabled: !enabledNow, workspaceId: ui.selectedWorkspaceId });
      ui.skillsState = { ...(ui.skillsState || {}), skills };
      render();
      toast(!enabledNow ? '已启用技能' : '已禁用技能');
      return;
    }
    if (act === 'save-skill-dirs') {
      const raw = $('#skill-extra-dirs')?.value || '';
      const dirs = raw.split(/[\n,，]+/).map(s => s.trim()).filter(Boolean);
      await rpc('skills.setDirs', { dirs });
      ui.skillsState = await rpc('skills.list', { workspaceId: ui.selectedWorkspaceId });
      render();
      toast('已保存并重新扫描技能目录');
      return;
    }
    if (act === 'refresh-skills') {
      ui.skillsState = await rpc('skills.list', { workspaceId: ui.selectedWorkspaceId });
      render();
      toast(`已扫描到 ${(ui.skillsState?.skills || []).length} 个技能包`);
      return;
    }
    if (act === 'save-personal-memory') {
      const content = $('#personal-memory-input')?.value ?? '';
      ui.personalMemory = await rpc('memory.update', { content });
      render();
      toast('长期记忆已保存');
      return;
    }
    if (act === 'test-notification') {
      if (!desktopBridge && typeof Notification !== 'undefined' && Notification.permission === 'default') {
        await Notification.requestPermission().catch(() => {});
      }
      notifyDesktop('AI ROOM 测试通知', '通知与提示音已就绪！');
      toast('已发送测试提醒');
      return;
    }
    if(act==='fan-engine'){ui.fanEngine=id;void ensureFanModelsLoaded();return;}
    if(act==='fan-refresh'){void ensureFanModelsLoaded(true);return;}
    if (act === 'toggle-model-fan') {
      ui.fanEngine = null;
      ui.modelFanOpen = !ui.modelFanOpen;
      if (ui.modelFanOpen) {
        ui.modelFanScope = trigger.dataset.session ? 'session' : 'global';
        ui.modelFanFilter = '';
        render();
        void ensureFanModelsLoaded();
      } else {
        render();
      }
      return;
    }
    if (act === 'pick-completion') {
      const menu = ui.completionMenu;
      const item = menu && menu.matches[Number(trigger.dataset.idx)];
      if (menu && item) applyCompletionPick(menu, item);
      return;
    }
    if (act === 'remove-attachment') {
      const idx = Number(trigger.dataset.idx);
      ui.draftAttachments = (ui.draftAttachments || []).filter((_a, i) => i !== idx);
      render();
      return;
    }
    if (act === 'session-permission-apply') { return; }
    if (act === 'close-model-fan') { ui.modelFanOpen = false; render(); return; }
    if (act === 'pick-fan-model') {
      const sid = trigger.dataset.service;
      const modelId = trigger.dataset.model;
      const svc=stationServices()[sid];
      if(!svc||!stationRows(sid,svc).some(r=>r.modelId===modelId)){toast('型号列表已变化，请重新选择');return;}
      const prof = activeProfile();
      const provider = svc?.provider || prof.provider;
      if (!provider || provider === 'demo' || !modelId) { openProviderModal(); return; }
      // Session-scoped switch: only override THIS session's provider/model/engine for subsequent turns.
      if (ui.modelFanScope === 'session' && ui.activeSessionId) {
        try {
          await rpc('session.configure', {
            sessionId: ui.activeSessionId,
            serviceId:sid,
            leadRoleId:(ui.activeDetail?.session.authority==='worker'||ui.appPrefs.autoMatchCharacter)?cardFamily(modelId)||undefined:undefined,
            provider,
            modelId,
            engine: svc?.engine || effectiveEngine(),
          });
          ui.modelFanOpen = false;
          await refreshAll(true);
          toast(`已切换到 ${stationLabel(sid,svc)} · ${modelId}`);
        } catch (err) { toast(err instanceof Error ? err.message : String(err)); }
        return;
      }
      chooseDraftModel({provider,modelId,engine:svc.engine,serviceId:sid});
      render();
      toast(`已切换到 ${stationLabel(sid,svc)} · ${modelId}`);
      return;
    }
    if (act === 'approve-command-once') {
      await rpc('command.approve', { approvalId: id, scope: 'once' });
      await refreshAll(true);
      toast('已放行命令执行（本次）');
      return;
    }
    if (act === 'approve-command-session') {
      await rpc('command.approve', { approvalId: id, scope: 'session' });
      await refreshAll(true);
      toast('本轮已放行同一目录下的相同命令');
      return;
    }
    if (act === 'reject-command') {
      await rpc('command.reject', { approvalId: id });
      await refreshAll(true);
      toast('已拒绝执行该命令');
      return;
    }
    if (act === 'reject-command-reason') {
      const reason = window.prompt('拒绝执行的原因（会反馈给模型，让它换一种做法）：', '');
      if (reason === null) return;
      await rpc('command.reject', { approvalId: id, reason: reason.trim() || undefined });
      await refreshAll(true);
      toast('已拒绝并附上原因');
      return;
    }
    if (act === 'retry-command') {
      const cmd = e.target.closest('[data-command]')?.dataset.command || '';
      if (!cmd) return;
      try {
        ui.streamingText = '';
        await rpc('session.sendMessage', { sessionId: id, content: `上一条命令执行失败，请重新执行：${cmd}\n（如仍失败，请先说明失败原因再调整做法。）` });
        await refreshAll(true);
        toast('已重新发起该命令');
      } catch (err) { toast(err instanceof Error ? err.message : String(err)); }
      return;
    }
    if (act === 'cycle-mode') {
      const order = ['solo', 'auto', 'manual'];
      ui.composeMode = order[(order.indexOf(ui.composeMode) + 1) % order.length];
      render();
      return;
    }
    if (act === 'send-chat') { await submitComposer(); return; }
    if (act === 'draft-continuation') {
      if (ui.draft.trim()) {
        toast('输入框已有草稿，可直接编辑后发送');
      } else {
        ui.draft = '请接着上一轮的任务，先给出已经核实的结论和未完成的部分。需要补充证据时，只读取最相关的文件。';
        render();
      }
      $('#draft')?.focus();
      return;
    }
    if (act === 'accept-desk-result') {
      await rpc('session.acceptDeskResult', { sessionId: ui.activeSessionId, runId: id });
      await refreshAll(true);
      toast('已确认结果，未重新调用模型');
      return;
    }
    if (act === 'continue-session') {
      if (!ui.activeSessionId) return;
      ui.streamingText = '';
      await rpc('session.continue', { sessionId: ui.activeSessionId });
      await refreshAll(true);
      toast('已从阶段断点继续执行');
      return;
    }
    if (act === 'compact-session') {
      if (!ui.activeSessionId || ui.compactingSession) return;
      ui.compactingSession = true;
      render();
      try {
        const res = await rpc('session.compact', { sessionId: ui.activeSessionId });
        await refreshAll(true);
        toast(res?.message || '已完成上下文压缩');
      } finally {
        ui.compactingSession = false;
        render();
      }
      return;
    }
    if (act === 'compact-and-continue') {
      const sessionId = ui.activeSessionId;
      if (!sessionId || ui.compactingSession) return;
      ui.compactingSession = true;
      render();
      try {
        const result = await rpc('session.compact', { sessionId });
        if (ui.activeSessionId === sessionId) ui.streamingText = '';
        await rpc('session.continue', { sessionId });
        await refreshAll(true);
        toast(result?.nativeCompacted ? '已压缩上下文并从断点继续' : '已从阶段快照继续');
      } finally {
        ui.compactingSession = false;
        render();
      }
      return;
    }
    if (act === 'save-phase-summary') {
      if (!ui.activeSessionId) return;
      await rpc('session.savePhaseSummary', { sessionId: ui.activeSessionId });
      await refreshAll(true);
      toast('已保存当前阶段进度快照');
      return;
    }
    if (act === 'quick-prompt') {
      ui.draft = id === 'auto' ? '请分工分析当前项目的现状与待办，由另一位成员核实结论和文件出处。' : '请列出当前工作区的主要文件，概述项目用途，并注明资料来源。';
      ui.composeMode = id === 'auto' ? 'auto' : 'solo';
      render();
      if (!ui.selectedWorkspaceId) openWorkspaceModal();
      else $('#draft')?.focus();
      return;
    }
    if (act === 'open-task') {
      const target = findSessionById(id);
      if (target && !target.archivedAt && !target.deletedAt && (target.origin === 'desk' || target.parentSessionId || stage() === 'office')) {
        await openWorkbenchTask(id); return;
      }
      ui.sessionMenu = null;
      await openAssistant(id);
      return;
    }
    if (act === 'pause-task') { await rpc('session.pause', { sessionId: ui.activeSessionId }); await refreshAll(true); return; }
    if (act === 'resume-task') { await rpc('session.resume', { sessionId: ui.activeSessionId }); await refreshAll(true); return; }
    if (act === 'cancel-task') { await rpc('session.cancel', { sessionId: ui.activeSessionId }); await refreshAll(true); toast('已停止运行并撤销待审提案'); return; }
    if (act === 'accept-handoff') {
      await rpc('handoff.accept', { handoffId: id });
      if (inWorkbench()) { ui.benchStep = null; ui.benchTab = 'result'; }
      else if (ui.activeDetail?.handoffs.some(h=>h.id===id)) return await openWorkbenchTask(ui.activeSessionId);
      await refreshAll(true); return;
    }
    if (act === 'return-handoff') {
      openModal('提出交接问题', `<form class="stack-sm" data-form="handoff-question" data-id="${esc(id)}">
        <label for="handoff-question">接手工位需要核实什么？</label><textarea id="handoff-question" name="question" required></textarea>
        <div class="actions"><button class="btn primary" type="submit">保存问题</button></div></form>`);
      return;
    }
    if (act === 'approve-change') {
      const updated = await rpc('changeset.approve', { changeId: id });
      ui.selectedDiffId = updated.id;
      await refreshAll(true);
      toast(updated.status === 'conflict' ? '检测到外部修改冲突，写入已拦截！' : `已原子写入磁盘 ${updated.relativePath}`);
      return;
    }
    if (act === 'reject-change') {
      const updated = await rpc('changeset.reject', { changeId: id });
      ui.selectedDiffId = updated.id;
      await refreshAll(true);
      toast('已驳回变更提案');
      return;
    }
    if (act === 'rebase-change') {
      const updated = await rpc('changeset.rebase', { changeId: id });
      ui.selectedDiffId = updated.id;
      await refreshAll(true);
      toast('已按磁盘最新基线重建提案，请复核后批准');
      return;
    }
    if (act === 'run-git') {
      const wsId = displayedWorkspaceId();
      if (!wsId) return;
      ui.gitCmd = id;
      ui.gitOutput = await rpc('workspace.git', { workspaceId: wsId, command: id });
      render();
      return;
    }
    if (act === 'read-ws-file') {
      const [wsId, relPath] = id.split(/::(.*)/s);
      const file = await rpc('workspace.read', { workspaceId: wsId, relativePath: relPath });
      openModal(`工作区文件 · ${file.relativePath}`, `<p class="small mono selectable">sha256: ${esc(file.sha256)} · ${file.size} bytes</p><pre class="diff">${esc(file.content)}</pre>`, true);
      return;
    }
    if (act === 'toggle-room-participant') {
      const room = trigger.dataset.room || ui.view;
      const cur = [...activeRoomParticipants(room, ui.roomStates[room])];
      if (cur.includes(id)) {
        if (cur.length <= 1) { toast('至少保留 1 位参会成员'); return; }
        ui.roomParticipants[room] = cur.filter(x => x !== id);
      } else {
        ui.roomParticipants[room] = [...cur, id];
      }
      render();
      return;
    }
    if(act==='meeting-plan'){
      const state=ui.roomStates.meeting;
      const locked=state.planItems[0]?.task_id;
      const row=i=>`<fieldset class="meeting-item stack-sm">
        ${stationPicker(stationChoice(i.owner||state.owners[0],i.serviceId||'',i.modelId||'',true),{allowDefault:true})}
        <label>任务<input required name="title" maxlength="300" value="${esc(i.title)}"></label>
        <label>验收标准<textarea required name="criteria" maxlength="800">${esc(i.criteria)}</textarea></label>
        <button type="button" class="btn" data-remove-item>移除</button></fieldset>`;
      openModal('会议任务单',locked?state.planItems.map(i=>`<section class="stack-sm"><strong>${esc(getCharacter(i.owner,i.modelId).name)} · ${esc(i.state)}</strong>
        <p>${esc(i.title)}</p><p>验收标准 · ${esc(i.criteria)}</p>${btn('查看工位','meeting-task',{id:i.task_id})}</section>`).join(''):
        `<form class="stack-sm" data-form="meeting-plan" data-id="${esc(state.brief.id)}">
        <p>保存草稿不会执行任务。确认后，所有任务将在所选项目中派发。</p>
        <div data-items class="stack-sm">${state.planItems.map(row).join('')}</div>
        <button type="button" class="btn" data-add-item>＋ 添加任务</button>
        <label>派发项目<select name="workspace" required><option value="">请选择项目</option>${ui.workspaces.map(w=>`<option value="${esc(w.id)}">${esc(w.displayName)}</option>`).join('')}</select></label>
        <label class="row"><input type="checkbox" name="isolatedWorktree">独立 Git 工位 · 验收后合并</label>
        <small>仅适用于 Git 仓库根目录。勾选后，允许各成员通过 Broker 写入各自的工作树。合入项目仍需逐文件批准。</small>
        <div class="actions"><button class="btn" type="submit" formnovalidate>保存草稿</button>
        <button class="btn primary" value="dispatch" type="submit">确认并派发全部任务</button></div></form>`);
      const form=dialog.querySelector('[data-form=meeting-plan]');
      if(form)form.onclick=e=>{
        if(e.target.closest('[data-add-item]'))form.querySelector('[data-items]').insertAdjacentHTML('beforeend',row({title:'',criteria:''}));
        if(e.target.closest('[data-remove-item]'))e.target.closest('fieldset').remove();
      };
      return;
    }
    if(act==='meeting-task'){dialog.close();await openWorkbenchTask(id);return;}
    if (act === 'mention-room-role') {
      const room = ui.view;
      const prefix = `@${id} `;
      const cur = ui.roomDrafts[room] || '';
      ui.roomDrafts[room] = cur ? `${cur}${cur.endsWith(' ') ? '' : ' '}${prefix}` : prefix;
      render();
      const input = $('#room-input');
      if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
      return;
    }
    if (act === 'stop-room-run') { await rpc('session.cancel', { sessionId:id }); await refreshAll(true); return; }
    if (act === 'round-reveal') { ui.roomStates.roundtable = await rpc('room.reveal'); render(); return; }
    if (act === 'round-summary' || act === 'room-summary') {
      const targetRoom = id === 'meeting' ? 'meeting' : 'roundtable';
      trigger.disabled = true;
      try { ui.roomStates[targetRoom] = await rpc('room.summarize', { leadRoleId: ui.leadCharId, room: targetRoom }); render(); }
      finally { trigger.disabled = false; }
      return;
    }
    if (act === 'room-to-task' || act === 'room-to-auto-plan') {
      const state = ui.roomStates[id];
      if (!state || !state.sessions.length) return;
      const brief = state.brief?.status === 'done' ? state.brief : null;
      const content = brief?.output || (id === 'lounge' ? state.messages.map(m => (m.role === 'user' ? '你' : getCharacter(m.actor).name) + '：' + m.content).join('\n') :
        state.sessions.map(t => getCharacter(t.roleId).name + '：' + t.output).join('\n'));
      switchSurface('personal');
      ui.draft = `来自${rooms[id].label}：${state.topic}\n\n${content}`;
      ui.draftSource = { room: id, sessionIds: [...state.sessions.map(session => session.id), ...(brief ? [brief.id] : [])] };
      if (act === 'room-to-auto-plan') {
        ui.composeMode = 'auto';
      } else {
        void rememberSelectedWorkspace(null);
        ui.composeMode = 'solo';
      }
      ui.view = 'home';
      ui.activeSessionId = null;
      ui.activeDetail = null;
      render();
      $('#draft')?.focus();
      toast(act === 'room-to-auto-plan' ? '已带入自动分工草稿，确认工作区后点击「生成计划」即可派发' : '已带入主控草稿，选好项目即可发送');
    }
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
});

document.addEventListener('paste', e => {
  if (e.target?.id !== 'draft') return;
  const items = e.clipboardData?.items;
  if (!items) return;
  const images = [];
  for (const it of items) {
    if (it.kind === 'file' && (it.type || '').startsWith('image/')) {
      const file = it.getAsFile();
      if (file) images.push(file);
    }
  }
  if (!images.length) return; // let text paste proceed normally
  e.preventDefault();
  let pending = images.length;
  for (const file of images) {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const base64 = result.slice(result.indexOf(',') + 1);
      ui.draftAttachments = [...(ui.draftAttachments || []), {
        name: file.name || `pasted-${Date.now()}.png`, mimeType: file.type || 'image/png', dataBase64: base64,
      }];
      if (--pending === 0) render();
    };
    reader.readAsDataURL(file);
  }
});

// The 高级 fold is re-rendered on every change; remember its open state so editing does not collapse it.
document.addEventListener('toggle', e => {
  if (e.target.matches?.('details.setting-advanced')) ui.settingsAdvancedOpen = e.target.open;
}, true);

document.addEventListener('input', e => {
  if(e.target.id==='desk-message'){ui.directDrafts.set(e.target.form.dataset.id,e.target.value);return}
  if(e.target.dataset.job){
    const id=e.target.dataset.job;
    ui.jobDrafts.set(id,{...ui.jobDrafts.get(id),[e.target.name]:e.target.value});
    if(e.target.name==='jobTitle'&&inWorkbench())RoomWorkbench.mount($('.side-scroll'),sidebarData(workbenchGroups()),icons);
    return;
  }
  if (e.target.id === 'room-input') { ui.roomDrafts[ui.view] = e.target.value; return; }
  if (e.target.id === 'settings-search') {
    ui.settingsQuery = e.target.value;
    const caret = e.target.selectionStart;
    render();
    const input = $('#settings-search');
    input?.focus();
    input?.setSelectionRange(caret, caret);
    return;
  }
  if (e.target.id === 'model-fan-search') {
    ui.modelFanFilter = e.target.value;
    const panel=e.target.closest('.model-fan-popover');
    const next=document.createElement('template');
    next.innerHTML=renderModelFan();
    panel.querySelector('.model-hand,.hand-empty')?.replaceWith(next.content.querySelector('.model-hand,.hand-empty'));
    return;
  }
  if (e.target.id === 'session-search') {
    ui.sessionQuery = e.target.value;
    const caret = e.target.selectionStart;
    render();
    const search = $('#session-search');
    search?.focus();
    search?.setSelectionRange(caret, caret);
    return;
  }
  if (e.target.id === 'draft') {
    ui.draft = e.target.value;
    ui.draftCaret = e.target.selectionStart ?? e.target.value.length;
    autosizeDraft();
    // @-mention / slash-command completion
    const files = (ui.workspaceFiles || []).map(f => f.relativePath || f.path || f.name).filter(Boolean);
    const menu = computeCompletionMenu(ui.draft, ui.draftCaret, files);
    if (menu && menu.matches && menu.matches.length) {
      const prev = ui.completionMenu;
      menu.index = prev && prev.kind === menu.kind ? Math.min(prev.index || 0, menu.matches.length - 1) : 0;
      ui.completionMenu = menu;
    } else {
      ui.completionMenu = null;
    }
    const startBtn = document.querySelector('.start');
    if (startBtn) startBtn.disabled = startBtn.hasAttribute('data-wait') || !ui.draft.trim() && !(ui.draftAttachments && ui.draftAttachments.length);
    syncCompletionMenuDOM();
  }
});

document.addEventListener('keydown', e => {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && !e.altKey && !e.shiftKey && e.key === ',') {
    e.preventDefault();
    ui.view = 'settings';
    if (!ui.settingsTab) ui.settingsTab = 'general';
    ui.modelFanOpen = false;
    ui.sessionMenu = null;
    render();
    return;
  }
  if(e.target.id==='desk-message'&&e.key==='Enter'&&!e.isComposing){
    const send=ui.appPrefs?.sendKey==='cmd_enter'?mod:!mod&&!e.shiftKey;
    if(send){e.preventDefault();e.target.form.requestSubmit()}
    return;
  }
  if(mod && e.key.toLowerCase()==='n'&&!dialog.open){e.preventDefault();document.querySelector('.solo-new')?.click();return;}
  if (mod && e.shiftKey && e.key.toLowerCase() === 'a' && !dialog.open) {
    e.preventDefault();
    switchSurface(stage() === 'office' ? 'personal' : 'office');
    void refreshAll(true).catch(err => toast(err.message)); return;
  }
  if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
    e.preventDefault();
    ui.sidebarCollapsed = !ui.sidebarCollapsed;
    render();
    return;
  }
  if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    ui.searchOpen = true;
    ui.sidebarCollapsed = false;

    render();
    $('#session-search')?.focus();
    return;
  }
  const typing = e.target.closest?.('input, textarea, select, [contenteditable="true"]');
  if (!typing && !dialog.open && !e.metaKey && !e.ctrlKey && !e.altKey && /^[1-9]$/.test(e.key)) {
    const option = document.querySelector(`[data-approval] [data-key="${e.key}"]`);
    if (option) { e.preventDefault(); option.click(); return; }
  }
  if (e.key === 'Escape' && ui.sessionMenu) {
    ui.sessionMenu = null;
    renderSessionContextMenu();
    return;
  }
  if (e.key === 'Escape' && ui.modelFanOpen) {
    ui.modelFanOpen = false;
    render();
    return;
  }
  if (e.key === 'Escape' && e.target.id === 'session-search') {
    ui.searchOpen = false;
    ui.sessionQuery = '';
    render();
    return;
  }
  // Completion menu navigation (when @ mention or / command popover is open)
  if (e.target.id === 'draft' && ui.completionMenu && !e.isComposing) {
    const menu = ui.completionMenu;
    if (e.key === 'ArrowDown') { e.preventDefault(); menu.index = (menu.index + 1) % menu.matches.length; syncCompletionMenuDOM(); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); menu.index = (menu.index - 1 + menu.matches.length) % menu.matches.length; syncCompletionMenuDOM(); return; }
    if (e.key === 'Escape') { e.preventDefault(); ui.completionMenu = null; syncCompletionMenuDOM(); return; }
    if ((e.key === 'Enter' || e.key === 'Tab') && menu.matches[menu.index]) {
      // For slash on Enter, let it pick; for mention Tab/Enter both pick.
      e.preventDefault();
      applyCompletionPick(menu, menu.matches[menu.index]);
      return;
    }
  }
  // ArrowUp on empty draft (or caret at start) recalls the last sent message.
  if (e.target.id === 'draft' && e.key === 'ArrowUp' && !e.shiftKey && !ui.completionMenu) {
    const el = e.target;
    const atStart = (el.selectionStart === 0 && el.selectionEnd === 0);
    if ((!ui.draft || atStart) && ui.lastSentMessage) {
      e.preventDefault();
      ui.draft = ui.lastSentMessage;
      el.value = ui.draft;
      el.setSelectionRange(ui.draft.length, ui.draft.length);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
  }
  if (e.target.id === 'draft' && e.key === 'Enter' && !e.isComposing && !dialog.open) {
    const wantCmdEnter = ui.appPrefs?.sendKey === 'cmd_enter';
    const shouldSend = wantCmdEnter ? (e.metaKey || e.ctrlKey) : (!e.shiftKey && !e.metaKey && !e.ctrlKey);
    if (shouldSend) {
      e.preventDefault();
      void submitComposer().catch(err => toast(err instanceof Error ? err.message : String(err)));
    }
  }
});

document.addEventListener('submit', async e => {
  const kind = e.target.dataset.form;
  if (!kind) return;
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    if(kind.startsWith('lead-')){await leadSubmit(e.target,kind);return}
    if(kind==='edit-directives'){
      const {sessionId,id,revision}=e.target.dataset;
      const result=await rpc('session.replaceDirectives',{sessionId,stepId:id,revision,content:String(fd.get('content')||'')});
      dialog.close();await refreshAll(true);
      toast(result.empty?'已撤回待发指令':'已保存待发指令');return;
    }
    if(kind==='desk-direct'){
      const {sessionId,id,runId}=e.target.dataset;
      const text=String(fd.get('content')||'').trim();
      if(!text||e.target.dataset.sending)return;
      e.target.dataset.sending='1';
      try{
        await sendDirective(sessionId,id,text,runId||undefined);
        if(ui.directDrafts.get(id)?.trim()===text)ui.directDrafts.delete(id);
        await refreshAll(true);
      }finally{delete e.target.dataset.sending}
      return;
    }
    if (kind === 'custom-acp') {
      const label = String(fd.get('label') || '').trim();
      const command = String(fd.get('command') || '').trim();
      const args = String(fd.get('args') || '').trim().split(/\s+/).filter(Boolean);
      const envAllow = String(fd.get('envAllow') || '').split(/[,，\s]+/).map(s => s.trim()).filter(Boolean);
      ui.customAcp = await rpc('settings.updateCustomAcp', { label, command, args, envAllow });
      for(const key of stationCache.keys())if(JSON.parse(key)[1]==='acp:custom')stationCache.delete(key);
      await refreshAll(true);
      toast('已保存自定义 ACP CLI 配置');
      return;
    }
    if (kind === 'subtask-route') {
      const sessionId = e.target.dataset.sessionId;
      const subtaskId = e.target.dataset.subtaskId;
      const {roleId,serviceId,modelId}=readStation(e.target);
      const svc=stationServices()[serviceId];
      const rerun = e.submitter?.value === 'rerun';
      await rpc('session.subtask.configure', {
        sessionId,
        subtaskId,
        ...readJob(e.target,ui.activeDetail.subtasks.find(t=>t.id===subtaskId)),
        ...(roleId ? { roleId } : {}),
        ...(svc ? { serviceId, engine: svc.engine, provider: svc.provider } : {}),
        modelId,
        rerun,
      });
      dialog.close();
      ui.deskDrafts.delete(subtaskId);
      ui.benchStep = subtaskId;
      await refreshAll(true);
      toast(rerun ? '已更换分工模型并重新执行' : '已更新分工模型配置');
      return;
    }
    if (kind === 'role-binding') {
      const roleId = e.target.dataset.id;
      const {serviceId,modelId}=readStation(e.target);
      await rpc('role.configure',{roleId,routeOnly:true,binding:serviceId?{serviceId,model:modelId}:{}});
      cardSelections.delete(roleId);
      dialog.close();
      await refreshAll(true);
      toast('已保存角色默认引擎与模型');
      return;
    }
    if(kind==='bench-new'){
      const {roleId,serviceId,modelId}=readStation(e.target);
      const svc=stationServices()[serviceId];
      if(!svc)throw new Error('请选择可用工位');
      dialog.close();
      startDesk(roleId,{serviceId,engine:svc.engine,provider:svc.provider,modelId},fd.get('workspace')||null);
      return;
    }
    if (kind === 'rename-session') {
      const sessionId = e.target.dataset.id;
      const title = String(fd.get('title') || '').trim();
      if (!sessionId || !title) return;
      await rpc('session.rename', { sessionId, title });
      dialog.close();
      await refreshAll(true);
      toast('已更新会话标题');
      return;
    }
    if (kind === 'move-session') {
      const sessionId = e.target.dataset.id;
      const wsVal = String(fd.get('workspaceId') || '');
      const leadRoleId = String(fd.get('leadRoleId') || '');
      await rpc('session.move', { sessionId, workspaceId: wsVal || null, leadRoleId: leadRoleId || undefined });
      dialog.close();
      await refreshAll(true);
      toast('已移动会话归属');
      return;
    }
    if (kind === 'register-workspace') {
      const ws = await rpc('workspace.register', { path: String(fd.get('path') || '').trim(), displayName: String(fd.get('name') || '').trim() || undefined });
      await useWorkspace(ws.id);
    } else if (kind === 'new-custom-char') {
      const created = await rpc('character.saveCustom', {
        name: String(fd.get('name') || ''),
        shortLabel: String(fd.get('shortLabel') || ''),
        desc: String(fd.get('desc') || ''),
        modelMatch: String(fd.get('modelMatch') || ''),
      });
      ui.flippedCards.add(created.id); // Flip open back immediately so user can upload art!
      dialog.close();
      await refreshAll(true);
      toast(`已创建角色「${created.name}」，点击卡背上传自定义立绘即可`);
    } else if (kind === 'approve-plan') {
      const budgetCalls = Number(fd.get('budget') || 2);
      if (e.target.dataset.id !== ui.activeSessionId) return;
      const subtasks=(ui.activeDetail?.subtasks||[]).map((step,i)=>{
        const section=e.target.querySelectorAll('.desk-plan-step')[i];
        const {serviceId,modelId,roleId}=readStation(section);
        return {id:step.id,...readJob(section,step),roleId,modelId,serviceId:serviceId||undefined,engine:stationServices()[serviceId]?.engine||step.engine};
      });
      await rpc('session.approvePlan', { sessionId: ui.activeSessionId, budgetCalls, subtasks });
      subtasks.forEach(s=>{ui.deskDrafts.delete(s.id);ui.jobDrafts.delete(s.id)});
      ui.deskDrafts.delete(e.target.dataset.id);
      if (ui.activeSessionId === e.target.dataset.id) {
        await openWorkbenchTask(ui.activeSessionId, null, true);
      } else await refreshAll(true);
      toast('已确认编排计划，开始调度工位');
    } else if (kind === 'handoff-question') {
      const question = String(fd.get('question') || '').trim();
      if (!question) return;
      await rpc('handoff.return', { handoffId: e.target.dataset.id, question });
      dialog.close();
      await refreshAll(true);
    } else if (kind === 'assign-work') {
      const sessionId=ui.activeSessionId;
      const title=String(fd.get('title') || '').trim();
      if (!title) return;
      const button=e.target.querySelector('button[type=submit]');
      if (button.disabled) return;
      button.disabled=true;
      try {
        const {serviceId,modelId,roleId}=readStation(e.target);
        const duty=String(fd.get('jobTitle')||'').trim();
        const job=await rpc('dispatch.create',{sessionId,title:duty?`【${duty}】${title}`:title,roleId,serviceId:serviceId||undefined,modelId,
          dependsOn:String(fd.get('dependsOn')||''),isolatedWorktree:fd.has('isolated')});
        ui.deskDrafts.delete('manual:'+sessionId);ui.jobDrafts.delete(sessionId);
        await refreshAll(true);
        if (ui.activeSessionId === sessionId) await openWorkbenchTask(job.taskId);
      } finally {button.disabled=false;}
    } else if(kind==='meeting-plan'){
      const items=[...e.target.querySelectorAll('fieldset')].map(row=>{
        const {roleId,serviceId,modelId}=readStation(row);
        return {title:row.elements.title.value,criteria:row.elements.criteria.value,owner:roleId,serviceId:serviceId||undefined,modelId};
      });
      const workspaceId=e.submitter?.value==='dispatch'?String(fd.get('workspace')||''):undefined;
      const result=await rpc('room.plan',{briefId:e.target.dataset.id,items,workspaceId,isolatedWorktree:fd.has('isolatedWorktree')});
      dialog.close();
      await refreshAll(true);
      if(result.sessionId){switchSurface('office');ui.view='office';await refreshAll(true);toast('会议任务已派发');}
      else toast('任务单已保存，尚未派发');
    } else if (kind === 'room-run') {
      const room = ui.view;
      const topic = String(fd.get('topic') || '').trim();
      if (!topic) return;
      const button = e.target.querySelector('button[type=submit]');
      if (button.disabled) return;
      button.disabled = true;
      try {
        const participants = activeRoomParticipants(room, ui.roomStates[room]);
        const tokens=topic.split(/\s+/).filter(t=>t.startsWith('@')).map(t=>t.slice(1).replace(/[，。,:：]+$/,'').toLowerCase());
        const mentions=participants.filter(id=>tokens.includes(id.toLowerCase())||tokens.includes(getCharacter(id).name.toLowerCase()));
        ui.roomStates[room] = await rpc('room.start', { room, topic, leadRoleId: ui.leadCharId, participants, mentions });
        ui.roomDrafts[room] = '';
        if (ui.view === room) render();
      } finally { button.disabled = false; }

    }
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
});

document.addEventListener('contextmenu', e => {
  const row = e.target.closest?.('[data-session-ctx]');
  if (!row) return;
  e.preventDefault();
  ui.sessionMenu = { sessionId: row.dataset.sessionCtx, x: e.clientX, y: e.clientY };
  renderSessionContextMenu();
});

connectEvents();
refreshAll(false);
