import fs from 'node:fs';
import path from 'node:path';
import type { RegisteredTool } from '@ai-room/broker';
import type { SkillSummary } from '@ai-room/contracts';

export const SKILL_MEMORY_TOOL_NAMES = {
  readSkill: 'read_skill',
  saveMemory: 'save_memory',
} as const;

export interface DiscoverSkillsOptions {
  readonly globalDirs?: readonly string[];
  readonly workspaceDir?: string | null;
  readonly extraDirs?: readonly string[];
  readonly disabledIds?: readonly string[];
}

function parseSkillFrontmatter(raw: string, fallbackName: string): { name: string; description: string } {
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
  let name = fallbackName;
  let description = '';
  if (fmMatch) {
    for (const line of fmMatch[1].split(/\r?\n/)) {
      const m = /^([a-zA-Z0-9_-]+)\s*:\s*(.+)$/.exec(line.trim());
      if (!m) continue;
      const key = m[1].toLowerCase();
      const val = m[2].trim().replace(/^['"]|['"]$/g, '');
      if (key === 'name' && val) name = val;
      if (key === 'description' && val) description = val;
    }
  }
  if (!description) {
    const body = fmMatch ? raw.slice(fmMatch[0].length) : raw;
    const firstLine = body
      .split(/\r?\n/)
      .map(l => l.trim().replace(/^#+\s*/, ''))
      .find(l => l.length > 0);
    description = firstLine ? firstLine.slice(0, 140) : '自定义技能指令';
  }
  return { name: name.slice(0, 80), description: description.slice(0, 240) };
}

function scanSkillRoot(
  dirPath: string,
  source: SkillSummary['source'],
  disabled: ReadonlySet<string>,
  seenIds: Set<string>,
  out: SkillSummary[],
) {
  const resolvedRoot = path.resolve(dirPath);
  if (!fs.existsSync(resolvedRoot)) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(resolvedRoot, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const skillFile = path.join(resolvedRoot, entry.name, 'SKILL.md');
    if (!fs.existsSync(skillFile)) continue;
    let st: fs.Stats;
    try {
      st = fs.statSync(skillFile);
      if (!st.isFile() || st.size > 256 * 1024) continue;
    } catch {
      continue;
    }
    const id = entry.name.trim();
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    const raw = fs.readFileSync(skillFile, 'utf8');
    const { name, description } = parseSkillFrontmatter(raw, id);
    out.push({
      id,
      name,
      description,
      source,
      path: skillFile,
      enabled: !disabled.has(id),
    });
  }
}

export function discoverSkills(options: DiscoverSkillsOptions): SkillSummary[] {
  const disabled = new Set(options.disabledIds ?? []);
  const seenIds = new Set<string>();
  const out: SkillSummary[] = [];

  // Precedence: workspace -> global -> extra
  if (options.workspaceDir) {
    scanSkillRoot(path.join(options.workspaceDir, '.ai-room', 'skills'), 'workspace', disabled, seenIds, out);
    scanSkillRoot(path.join(options.workspaceDir, '.agents', 'skills'), 'workspace', disabled, seenIds, out);
  }
  for (const dir of options.globalDirs ?? []) {
    if (dir.trim()) scanSkillRoot(dir.trim(), 'global', disabled, seenIds, out);
  }
  for (const dir of options.extraDirs ?? []) {
    if (dir.trim()) scanSkillRoot(dir.trim(), 'extra', disabled, seenIds, out);
  }
  return out;
}

export function readSkillContent(skills: readonly SkillSummary[], idOrName: string): string {
  const key = idOrName.trim().toLowerCase();
  const match = skills.find(s => s.enabled && (s.id.toLowerCase() === key || s.name.toLowerCase() === key));
  if (!match) {
    throw new Error(`未找到已启用的技能：${idOrName}`);
  }
  const content = fs.readFileSync(match.path, 'utf8');
  return `[SKILL ${match.name} (${match.id}) | ${match.source}]\n${content.slice(0, 32_000)}`;
}

export function createSkillAndMemoryTools(options: {
  readonly enabledSkills: readonly SkillSummary[];
  readonly onSaveMemory?: (input: { entry: string; mode: 'append' | 'replace' }) => string;
}): RegisteredTool[] {
  const tools: RegisteredTool[] = [];

  if (options.enabledSkills.length > 0) {
    tools.push({
      name: SKILL_MEMORY_TOOL_NAMES.readSkill,
      description: 'Load full SKILL.md instructions for one of the available personal/workspace skills before executing specialized tasks.',
      inputSchema: {
        type: 'object',
        properties: {
          skill: { type: 'string', description: 'Skill ID or exact name from the available skills list' },
        },
        required: ['skill'],
        additionalProperties: false,
      },
      resourceFor(args) {
        if (!args || typeof args !== 'object') return undefined;
        const val = (args as { skill?: unknown }).skill;
        return typeof val === 'string' && val.trim() ? val.trim() : undefined;
      },
      async execute(resource, signal) {
        signal.throwIfAborted();
        return readSkillContent(options.enabledSkills, resource);
      },
    });
  }

  if (options.onSaveMemory) {
    const saveFn = options.onSaveMemory;
    tools.push({
      name: SKILL_MEMORY_TOOL_NAMES.saveMemory,
      description: 'Persist durable user preferences, conventions, or working instructions to Personal Memory across future sessions.',
      inputSchema: {
        type: 'object',
        properties: {
          entry: { type: 'string', description: 'Concise preference or instruction to remember (plain text or bullet)' },
          mode: { type: 'string', enum: ['append', 'replace'], description: 'append adds a note; replace rewrites the full memory' },
        },
        required: ['entry'],
        additionalProperties: false,
      },
      resourceFor(args) {
        if (!args || typeof args !== 'object') return undefined;
        const val = (args as { entry?: unknown }).entry;
        return typeof val === 'string' && val.trim() ? '*' : undefined;
      },
      async execute(_resource, signal, rawArgs) {
        signal.throwIfAborted();
        const args = rawArgs as { entry: string; mode?: 'append' | 'replace' };
        const mode = args.mode === 'replace' ? 'replace' : 'append';
        const saved = saveFn({ entry: args.entry.trim(), mode });
        return JSON.stringify({ saved: true, length: saved.length });
      },
    });
  }

  return tools;
}
