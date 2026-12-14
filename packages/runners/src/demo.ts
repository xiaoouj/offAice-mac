import { setTimeout as wait } from 'node:timers/promises';
import type { AgentRunner, ModelConfig, RunnerEvent, RunStartParams, StartOptions } from '@ai-room/contracts';
import { adapterCapabilities, createSessionHandle } from './session-adapter.ts';

/**
 * Deterministic local runner that exercises the EXACT same Harness -> ToolBroker -> WorkspaceBroker
 * -> SQLite WAL pipeline without requiring paid external LLM credentials.
 */
export class DemoRunner implements AgentRunner {
  readonly kind = 'readonly';
  readonly #stepDelayMs: number;

  constructor(options: { stepDelayMs?: number } = {}) {
    this.#stepDelayMs = options.stepDelayMs ?? 120;
  }

  capabilities() { return { ...adapterCapabilities }; }

  async start(opts: StartOptions) { return createSessionHandle(opts, this.#runTurn.bind(this)); }

  async preflight(_config: ModelConfig) {
    return { ok: true };
  }

  async *#runTurn(params: RunStartParams): AsyncIterable<RunnerEvent> {
    params.signal.throwIfAborted();
    params.beginModelStep();

    const lastUser = params.messages.findLast(m => m.role === 'user')?.content ?? '';
    const hasList = params.tools.some(t => t.name === 'list_workspace_files');
    const hasRead = params.tools.some(t => t.name === 'read_workspace_file');
    const hasPropose = params.tools.some(t => t.name === 'propose_file_change');

    const wantsWorkspaceWork =
      /整理|目录|产品卡|规格|文件|提案|核对|审校|提取|catalog|spec|read|file|diff/i.test(lastUser);

    const readNotes: Array<{ path: string; body: string }> = [];

    if (hasList && hasRead && wantsWorkspaceWork) {
      const listRes = await params.callTool({
        callId: `demo-list-${Date.now()}`,
        name: 'list_workspace_files',
        args: {},
      });
      if (listRes.ok) {
        let entries: Array<{ path: string }> = [];
        try {
          entries = JSON.parse(listRes.content) as Array<{ path: string }>;
        } catch {
          entries = [];
        }
        const mdFiles = entries
          .map(e => e.path)
          .filter(p => p.endsWith('.md') && !p.startsWith('catalog') && !p.startsWith('spec-notes'))
          .slice(0, 6);
        for (const [idx, relPath] of mdFiles.entries()) {
          if (this.#stepDelayMs > 0) await wait(this.#stepDelayMs, undefined, { signal: params.signal });
          const readRes = await params.callTool({
            callId: `demo-read-${idx}-${Date.now()}`,
            name: 'read_workspace_file',
            args: { path: relPath },
          });
          if (readRes.ok) {
            readNotes.push({ path: relPath, body: readRes.content });
          }
        }
      }
    }

    let proposedPaths: string[] = [];
    if (hasPropose && readNotes.length > 0) {
      params.beginModelStep();
      if (this.#stepDelayMs > 0) await wait(this.#stepDelayMs, undefined, { signal: params.signal });

      const catalogLines = [
        '# 重载输送机目录（AI ROOM 真实工作区提案）',
        '',
        '> 以下内容由当前授权工作区的真实文件提取，所有缺失参数均显式标记为「待确认」，不编造数值。',
        '',
        ...readNotes.map(item => {
          const title = item.body.split('\n').find(l => l.startsWith('# '))?.replace(/^#\s+/, '') || item.path;
          const bullets = item.body
            .split('\n')
            .filter(l => l.trim().startsWith('- '))
            .map(l => `  ${l.trim()}`);
          return [`## ${title}（来源：\`${item.path}\`）`, ...bullets, ''].join('\n');
        }),
      ].join('\n');

      const specLines = [
        '# 规格缺口与待核对清单',
        '',
        ...readNotes.map(item => {
          const missing = item.body
            .split('\n')
            .filter(l => l.includes('暂无数据') || l.includes('待确认'))
            .map(l => l.replace(/^-\s*/, '').trim());
          return `- \`${item.path}\`：${missing.length ? missing.join('；') : '未发现缺失标记'}`;
        }),
      ].join('\n');

      const p1 = await params.callTool({
        callId: `demo-propose-catalog-${Date.now()}`,
        name: 'propose_file_change',
        args: { path: 'catalog.md', content: catalogLines },
      });
      if (p1.ok) proposedPaths.push('catalog.md');

      const p2 = await params.callTool({
        callId: `demo-propose-spec-${Date.now()}`,
        name: 'propose_file_change',
        args: { path: 'spec-notes.md', content: specLines },
      });
      if (p2.ok) proposedPaths.push('spec-notes.md');
    }

    const summary =
      readNotes.length > 0
        ? [
            `已通过 AI ROOM 受控工具网关读取工作区 ${readNotes.length} 份真实文件：${readNotes.map(n => n.path).join('、')}。`,
            proposedPaths.length
              ? `已生成 ${proposedPaths.length} 份只提案不直写的文件变更（${proposedPaths.join('、')}），磁盘原文件尚未修改，你可以在输入框上方的审批卡，或右侧工具栏的「文件变更」中审阅 Diff 后落盘。`
              : '本次仅执行了只读资料提取与核对，未生成文件写入提案。',
          ].join('\n\n')
        : hasRead
          ? `收到你的消息「${lastUser.slice(0, 120)}」。\n\n我是 Luma，当前连接的是本地零密钥演示引擎（DemoRunner），已挂载当前授权工作区的只读/提案工具。\n• 你可以直接让我「整理工作区目录生成产品卡」，我会真实读取磁盘文件并生成可审阅的 Diff 提案；\n• 也可以在左下角「模型与引擎」配置 OpenAI 或 Anthropic API Key，切换为真实大模型（PiRunner / VercelAIRunner）进行自由多轮对话与编码。`
          : `收到你的消息「${lastUser.slice(0, 120)}」。\n\n当前未选择项目目录，处于纯文本对话模式；如需让我读取本地文件或生成 Diff 提案，请在下方输入框选择工作区，或在左下角配置真实模型 API Key。`;

    const chunks = summary.match(/.{1,18}/gs) ?? [summary];
    for (const chunk of chunks) {
      if (this.#stepDelayMs > 0) await wait(Math.min(this.#stepDelayMs, 35), undefined, { signal: params.signal });
      params.signal.throwIfAborted();
      yield { type: 'text_delta', delta: chunk };
    }

    yield { type: 'usage', inputTokens: 180 + readNotes.length * 90 + params.messages.slice(0, -1)
      .reduce((estimate, message) => estimate + Math.ceil(message.content.length / 3), 0), outputTokens: summary.length * 2 };
    yield { type: 'model_finished', reason: 'stop' };
  }
}
