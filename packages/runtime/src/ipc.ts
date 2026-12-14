import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { DaemonStatus, EngineSelection, GenerationOptions, IpcRequest, IpcResponse, RoleBinding, SessionExecutionSelection } from '@ai-room/contracts';
import type { LeadRequest, TeamChoice, TeamJob } from './lead-team.ts';
import type { AiRoomService } from './service.ts';

export function defaultDataDir(): string {
  return process.env.AI_ROOM_DATA_DIR || path.join(os.homedir(), '.ai-room');
}

export function ipcEndpointFor(dataDir: string): string {
  if (process.platform === 'win32') {
    const hash = crypto.createHash('sha256').update(path.resolve(dataDir)).digest('hex').slice(0, 16);
    return `\\\\.\\pipe\\ai-room-runtime-${hash}`;
  }
  return path.join(dataDir, 'runtime.sock');
}

function executionSelection(params: Record<string, unknown>): SessionExecutionSelection {
  for (const field of ['engine', 'provider', 'modelId', 'serviceId']) {
    if (params[field] !== undefined && typeof params[field] !== 'string') throw new Error(`${field} must be a string`);
  }
  return {
    serviceId: params.serviceId as string | undefined,
    engine: params.engine as EngineSelection | undefined,
    provider: params.provider as SessionExecutionSelection['provider'],
    modelId: params.modelId as string | undefined,
  };
}

export async function dispatchRpc(
  service: AiRoomService,
  method: string,
  params: Record<string, unknown> = {},
  meta: {
    socketPath: string;
    httpUrl: string | null;
    startedAt: number;
    requestShutdown?: () => void;
  },
): Promise<unknown> {
  switch (method) {
    case 'daemon.status': {
      const status: DaemonStatus = {
        pid: process.pid,
        platform: `${process.platform}-${process.arch}`,
        nodeVersion: process.version,
        socketPath: meta.socketPath,
        httpUrl: meta.httpUrl,
        dataDir: service.dataDir,
        defaultEngine: service.getDefaultEngine(),
        activeRuns: service.activeRunCount,
        uptimeSec: Math.round((Date.now() - meta.startedAt) / 1000),
      };
      return status;
    }
    case 'daemon.shutdown': {
      setTimeout(() => meta.requestShutdown?.(), 25);
      return { shuttingDown: true };
    }
    case 'workspace.register':
      return service.registerWorkspace(String(params.path || ''), {
        displayName: params.displayName ? String(params.displayName) : undefined,
        isSample: Boolean(params.isSample),
      });
    case 'workspace.permissionInfo':
      return service.previewPermission(String(params.workspaceId||''),String(params.roleId||''));
    case 'workspace.list':
      return service.listWorkspaces();
    case 'workspace.remove':
      return service.removeWorkspace(String(params.workspaceId || ''));
    case 'workspace.files':
      return service.listWorkspaceFiles(String(params.workspaceId || ''));
    case 'workspace.read':
      return service.readWorkspaceFile(String(params.workspaceId || ''), String(params.relativePath || ''));
    case 'workspace.git':
      return service.gitReadOnly(
        String(params.workspaceId || ''),
        (String(params.command || 'status') as 'status' | 'diff' | 'log'),
      );
    case 'provider.list':
      return service.listProviderProfiles();
    case 'provider.configure':
      return service.configureProvider({
        copyFromService: typeof params.copyFromService === 'string' ? params.copyFromService : undefined,
        provider: String(params.provider || 'demo') as 'openai' | 'anthropic' | 'demo',
        modelId: String(params.modelId || ''),
        serviceId: typeof params.serviceId === 'string' ? params.serviceId : undefined,
        activate: params.activate !== false,
        serviceName: typeof params.serviceName === 'string' ? params.serviceName : undefined,
        models: params.models as Record<string, GenerationOptions> | undefined,
        generation: params.generation as GenerationOptions | undefined,
        apiKey: params.apiKey !== undefined ? String(params.apiKey) : undefined,
        baseUrl: params.baseUrl !== undefined ? String(params.baseUrl) : undefined,
        defaultEngine: params.defaultEngine
          ? String(params.defaultEngine) as EngineSelection
          : undefined,
        engine: typeof params.engine === 'string' ? params.engine as EngineSelection : undefined,
      });
    case 'provider.test':
      return service.testProviderConnection({
        provider: String(params.provider || 'demo') as 'openai' | 'anthropic' | 'demo',
        modelId: String(params.modelId || ''),
        engine: params.engine as EngineSelection | undefined,
      });
    case 'station.models':
      return service.listStationModels(String(params.serviceId||''));
    case 'provider.models':
      return service.listProviderModels(String(params.provider || 'demo') as 'openai' | 'anthropic' | 'demo', {
        serviceId: typeof params.serviceId === 'string' ? params.serviceId : undefined,
        baseUrl: typeof params.baseUrl === 'string' ? params.baseUrl : undefined,
        apiKey: typeof params.apiKey === 'string' ? params.apiKey : undefined,
      });
    case 'provider.setEngine':
      return { defaultEngine: service.setDefaultEngine(String(params.engine) as EngineSelection) };
    case 'provider.removeService':
      return service.removeModelService(String(params.serviceId || ''));
    case 'role.list':
      return service.listRoles();
    case 'role.get':
      return service.getRole(String(params.roleId || ''));
    case 'role.configure': {
      const binding = params.binding;
      if (!binding || typeof binding !== 'object' || Array.isArray(binding)) throw new Error('Role binding must be an object');
      if (params.routeOnly === true) {
        const { serviceId, model } = binding as RoleBinding;
        return service.configureRoleRoute(String(params.roleId || ''), serviceId, model);
      }
      return service.configureRole(String(params.roleId || ''), binding as RoleBinding);
    }
    case 'session.configure':
      return service.configureSession(String(params.sessionId || ''), {...executionSelection(params),
        leadRoleId:typeof params.leadRoleId==='string'?params.leadRoleId:undefined});
    case 'session.list':
      return service.listSessions(params.limit ? Number(params.limit) : 100);
    case 'session.projectBoard':
      return service.getProjectBoard();
    case 'session.sync': return service.syncSession(String(params.sessionId || ''),Number(params.cursor||0));
    case 'session.get':
      return service.getSessionDetail(String(params.sessionId || ''));
    case 'team.start':
      return service.startLeadTeam({...executionSelection(params),prompt:String(params.prompt||''),team:params.team as LeadRequest,
        sessionId:params.sessionId?String(params.sessionId):undefined,workspaceId:params.workspaceId?String(params.workspaceId):null,
        leadRoleId:params.leadRoleId?String(params.leadRoleId):undefined,
        initialPermission:params.initialPermission==='ask'||params.initialPermission==='auto-edit'||params.initialPermission==='full-auto'?params.initialPermission:undefined});
    case 'team.reply':
      return service.replyLeadTeam(String(params.sessionId||''),String(params.round||''),Number(params.revision),{
        content:String(params.content||''),action:params.action as 'chat'|'plan'|'check'|'send'|'interpret'|undefined,
        choices:params.choices as TeamChoice[]|undefined,pins:params.pins as LeadRequest['pins'],routingIssue:typeof params.routingIssue==='string'?params.routingIssue:undefined,
      });
    case 'team.approve':
      return service.approveLeadTeam(String(params.sessionId||''),String(params.round||''),Number(params.revision),
        params.jobs as TeamJob[]|undefined,params.choices as TeamChoice[]|undefined);
    case 'team.retry':
      return service.retryLeadTeam(String(params.sessionId||''),String(params.round||''),Number(params.revision),
        typeof params.adjustment==='string'?params.adjustment:undefined);
    case 'session.create':
      return service.createSession({
        prompt: String(params.prompt || ''),
        usePersonalWorkspace: params.usePersonalWorkspace===true,
        planningChoices:Array.isArray(params.planningChoices)?params.planningChoices as TeamChoice[]:undefined,
        initialPermission: params.initialPermission==='ask'||params.initialPermission==='auto-edit'||params.initialPermission==='full-auto'?params.initialPermission:undefined,
        title: params.title ? String(params.title) : undefined,
        workspaceId: params.workspaceId ? String(params.workspaceId) : null,
        mode: (params.mode as 'solo' | 'manual' | 'auto' | undefined) ?? 'solo',
        source: (params.source as 'desktop' | 'cli' | 'alma' | 'meeting' | 'roundtable' | 'lounge' | 'desk' | undefined) ?? 'desktop',
        roomSessionIds: Array.isArray(params.roomSessionIds) ? params.roomSessionIds.map(String) : undefined,
        origin: params.origin ? (params.origin as 'personal' | 'office' | 'desk' | 'cli' | 'alma') : undefined,
        authority: params.authority === 'personal' || params.authority === 'worker' ? params.authority : undefined,
        leadRoleId: params.leadRoleId === undefined ? undefined : String(params.leadRoleId),
        ...executionSelection(params),
        idempotencyKey: params.idempotencyKey ? String(params.idempotencyKey) : undefined,
      });
    case 'session.acceptDeskResult':
      return service.acceptDeskResult(String(params.sessionId || ''), String(params.runId || ''));
    case 'session.approvePlan':
      return service.approveAutoPlan({
        sessionId: String(params.sessionId || ''),
        budgetCalls: Number(params.budgetCalls ?? 2),
        subtasks: Array.isArray(params.subtasks)
          ? (params.subtasks as Array<SessionExecutionSelection & {
              id: string;
              roleId?: string;
              readScope?: string[];
            }>)
          : undefined,
      });
    case 'session.subtask.create':
      return service.createSubtask({
        jobTitle: typeof params.jobTitle==='string'?params.jobTitle:undefined,
        sessionId: String(params.sessionId || ''),
        title: String(params.title || ''),
        roleId: String(params.roleId || 'iris') as 'luma' | 'iris' | 'vela',
        readScope: Array.isArray(params.readScope) ? params.readScope.map(String) : undefined,
        dependsOnSubtaskId: params.dependsOnSubtaskId ? String(params.dependsOnSubtaskId) : null,
        engine: params.engine as EngineSelection | undefined,
      });
    case 'session.subtask.configure':
      return service.configureSubtask({
        title: typeof params.title==='string'?params.title:undefined,
        jobTitle: typeof params.jobTitle==='string'?params.jobTitle:undefined,
        sessionId: String(params.sessionId || ''),
        subtaskId: String(params.subtaskId || ''),
        roleId: params.roleId !== undefined ? String(params.roleId) : undefined,
        ...executionSelection(params),
        rerun: params.rerun === true,
      });
    case 'session.subtask.run':
      return service.runSubtasks(String(params.sessionId || ''));
    case 'session.pause':
      return service.pauseSession(String(params.sessionId || ''));
    case 'session.resume':
      return service.resumeSession(String(params.sessionId || ''));
    case 'session.cancel':
      return service.cancelSession(String(params.sessionId || ''));
    case 'session.compact':
      return service.compactSession(
        String(params.sessionId || ''),
        typeof params.instructions === 'string' ? params.instructions : undefined,
      );
    case 'session.savePhaseSummary':
      return service.savePhaseSummary(
        String(params.sessionId || ''),
        typeof params.reason === 'string' && params.reason.trim() ? params.reason.trim() : undefined,
      );
    case 'session.continue':
      return service.continueSession(
        String(params.sessionId || ''),
        typeof params.note === 'string' ? params.note : undefined,
      );
    case 'session.rename':
      return service.renameSession(String(params.sessionId || ''), String(params.title || ''));
    case 'session.pin':
      return service.pinSession(String(params.sessionId || ''), Boolean(params.pinned));
    case 'session.permissionInfo':
      return service.getPermissionInfo(String(params.sessionId || ''));
    case 'session.setPermission':
      return service.setSessionPermission(
        String(params.sessionId || ''),
        params.permission === 'auto-edit' || params.permission === 'full-auto' ? params.permission : 'ask',
      );
    case 'session.move':
      return service.moveSession(String(params.sessionId || ''), {
        workspaceId: params.workspaceId === undefined ? undefined : (params.workspaceId ? String(params.workspaceId) : null),
        leadRoleId: params.leadRoleId ? (String(params.leadRoleId) as 'luma' | 'iris' | 'vela') : undefined,
      });
    case 'session.archive':
      return service.archiveSession(String(params.sessionId || ''), Boolean(params.archived));
    case 'session.delete':
      return service.deleteSession(String(params.sessionId || ''));
    case 'session.restore':
      return service.restoreSession(String(params.sessionId || ''));
    case 'session.purge':
      return service.purgeSession(String(params.sessionId || ''));
    case 'trash.list':
      return service.getTrashState(params.limit ? Number(params.limit) : 100);
    case 'trash.clear':
      return service.clearTrash();
    case 'session.note':
      return service.appendSessionNote(String(params.sessionId || ''), String(params.note || ''), Boolean(params.rerun));
    case 'room.plan':
      return service.meetingPlan(String(params.briefId||''),params.items as {owner:string;title:string;criteria:string}[],
        typeof params.workspaceId==='string'?params.workspaceId:undefined, params.isolatedWorktree===true);
    case 'room.state':
      return service.getRoomState(String(params.room));
    case 'room.start':
      return service.startRoom(
        String(params.room),
        String(params.topic || ''),
        String(params.leadRoleId || 'opus'),
        Array.isArray(params.participants) ? params.participants.map(String) : undefined,
        Array.isArray(params.mentions)?params.mentions.map(String):[],
      );
    case 'room.reveal':
      return service.revealRound();
    case 'room.summarize':
      return service.summarizeRound(
        String(params.leadRoleId || 'opus'),
        params.room === 'meeting' ? 'meeting' : 'roundtable',
      );
    case 'session.attachWorkspace':
      return service.attachWorkspace(String(params.sessionId || ''), String(params.workspaceId || ''));
    case 'session.pendingDirectives':
      return service.pendingDirectives(String(params.sessionId||''),String(params.stepId||''));
    case 'session.replaceDirectives':
      if (typeof params.content!=='string') throw new Error('缺少待发内容');
      return service.replacePendingDirectives(String(params.sessionId||''),String(params.stepId||''),
        String(params.revision||''),params.content);
    case 'session.direct':
      return service.directMessage(String(params.sessionId||''),params.stepId?String(params.stepId):undefined,
        String(params.content||''),params.runId?String(params.runId):undefined);
    case 'session.sendMessage':
      return service.sendChatMessage({
        planningChoices:Array.isArray(params.planningChoices)?params.planningChoices as TeamChoice[]:undefined,
        sessionId: String(params.sessionId || ''),
        content: String(params.content || ''),
        ...(Array.isArray(params.attachments) ? { attachments: params.attachments as never[] } : {}),
        ...executionSelection(params),
      });
    case 'handoff.accept':
      return service.acceptHandoff(String(params.handoffId || ''));
    case 'handoff.return':
      return service.returnHandoff(
        String(params.handoffId || ''),
        params.question ? String(params.question) : undefined,
      );
    case 'dispatch.create':
      return service.dispatchManual({ sessionId: String(params.sessionId || ''), roleId: String(params.roleId || ''),
        title: String(params.title || ''), dependsOn:typeof params.dependsOn==='string'?params.dependsOn:undefined, isolatedWorktree: params.isolatedWorktree === true,
        serviceId: typeof params.serviceId === 'string' ? params.serviceId : undefined,
        modelId: typeof params.modelId === 'string' ? params.modelId : undefined });
    case 'dispatch.recheck':
      return service.recheckDispatch(String(params.sessionId||''),String(params.taskId||''));
    case 'dispatch.list':
      return service.listDispatchBoard(String(params.sessionId || ''));
    case 'dispatch.cancel':
      return service.cancelDispatchFromBoard(String(params.sessionId || ''), String(params.taskId || ''));
    case 'dispatch.rework':
      return service.reworkDispatch(String(params.sessionId || ''), String(params.taskId || ''), String(params.note || ''));
    case 'dispatch.accept':
      return service.acceptDispatchFromBoard(String(params.sessionId || ''), String(params.taskId || ''), {
        expectedRunId: typeof params.expectedRunId === 'string' ? params.expectedRunId : undefined,
        note: typeof params.note === 'string' ? params.note : undefined,
        cleanupWorktree: params.cleanupWorktree === true,
      });
    case 'dispatch.plan':
      return service.planDispatchLanding(String(params.sessionId || ''), String(params.taskId || ''));
    case 'dispatch.land':
      return service.executeDispatchLanding(String(params.sessionId || ''), String(params.taskId || ''), {
        verifyCommand: typeof params.verifyCommand === 'string' ? params.verifyCommand : undefined,
        expectedBranch: String(params.expectedBranch || ''), expectedHead: String(params.expectedHead || ''),
        expectedMerge: String(params.expectedMerge || ''),
        approvedFiles: Array.isArray(params.approvedFiles) ? params.approvedFiles.map(String) : [],
        expectedTreeOid: typeof params.expectedTreeOid === 'string' ? params.expectedTreeOid : undefined,
        cleanupWorktree: params.cleanupWorktree !== false,
        note: typeof params.note === 'string' ? params.note : undefined,
      });
    case 'worker.tool':
      return service.callWorkerTool(String(params.token||''),String(params.name||''),(params.args||{}) as Record<string,unknown>);
    case 'session.reportProgress': {
      service.reportSessionProgress(
        String(params.sessionId || ''),
        String(params.text || ''),
        typeof params.percent === 'number' && Number.isFinite(params.percent) ? params.percent : undefined,
      );
      return { ok: true };
    }
    case 'session.completeTask': {
      service.completeSessionTask(
        String(params.sessionId || ''),
        String(params.summary || ''),
        Array.isArray(params.artifacts) ? params.artifacts.map(String) : [],
        params.status === 'blocked' ? 'blocked' : 'done',
      );
      return { ok: true };
    }
    case 'settings.getCustomAcp':
      return service.getCustomAcpConfig();
    case 'settings.updateCustomAcp':
      return service.updateCustomAcpConfig({
        label: typeof params.label === 'string' ? params.label : undefined,
        command: typeof params.command === 'string' ? params.command : undefined,
        args: Array.isArray(params.args) ? params.args.map(String) : undefined,
        envAllow: Array.isArray(params.envAllow) ? params.envAllow.map(String) : undefined,
      });
    case 'settings.getNetwork':
      return service.getNetworkSettings();
    case 'settings.updateNetwork':
      return service.updateNetworkSettings(params as Record<string, unknown>);
    case 'mcp.list':
      return service.listMcpServers();
    case 'mcp.save':
      return service.saveMcpServer(params as Parameters<typeof service.saveMcpServer>[0]);
    case 'mcp.toggle':
      return service.toggleMcpServer(String(params.id || ''), Boolean(params.enabled));
    case 'mcp.remove':
      return service.removeMcpServer(String(params.id || ''));
    case 'skills.list':
      return service.listSkills(typeof params.workspaceId === 'string' ? params.workspaceId : null);
    case 'skills.toggle':
      return service.toggleSkill(
        String(params.skillId || ''),
        Boolean(params.enabled),
        typeof params.workspaceId === 'string' ? params.workspaceId : null,
      );
    case 'skills.setDirs':
      return service.updateExtraSkillDirs(Array.isArray(params.dirs) ? params.dirs.map(String) : []);
    case 'memory.get':
      return service.getPersonalMemory();
    case 'memory.update':
      return service.updatePersonalMemory(String(params.content ?? ''));
    case 'environment.cliStatus':
      return service.detectLocalClis();
    case 'checkpoint.list':
      return service.listCheckpoints(String(params.sessionId || ''));
    case 'checkpoint.undo':
      return service.undoCheckpoint(String(params.sessionId || ''), String(params.checkpointId || ''));
    case 'changeset.list':
      return service.listChangeSets(params.sessionId ? String(params.sessionId) : undefined);
    case 'changeset.approve':
      return service.approveChangeSet(String(params.changeId || ''));
    case 'changeset.reject':
      return service.rejectChangeSet(String(params.changeId || ''), params.reason ? String(params.reason) : undefined);
    case 'changeset.rebase':
      return service.rebaseChangeSet(String(params.changeId || ''));
    case 'command.list':
      return service.listCommandApprovals(params.sessionId ? String(params.sessionId) : undefined);
    case 'command.approve':
      return service.approveCommand(
        String(params.approvalId || ''),
        params.scope === 'session' ? 'session' : 'once',
      );
    case 'command.reject':
      return service.rejectCommand(
        String(params.approvalId || ''),
        params.reason ? String(params.reason) : undefined,
      );
    case 'settings.getHarness':
      return service.getHarnessSettings();
    case 'settings.updateHarness':
      return service.updateHarnessSettings({
        maxStepsPerRun: params.maxStepsPerRun !== undefined ? Number(params.maxStepsPerRun) : undefined,
        commandTimeoutMs: params.commandTimeoutMs !== undefined ? Number(params.commandTimeoutMs) : undefined,
        commandApprovalPolicy:
          params.commandApprovalPolicy === 'always_ask' || params.commandApprovalPolicy === 'session_allowlist'
            ? params.commandApprovalPolicy
            : undefined,
        defaultPermission:
          params.defaultPermission === 'ask' || params.defaultPermission === 'auto-edit' || params.defaultPermission === 'full-auto'
            ? params.defaultPermission
            : undefined,
        defaultSoloBudget: params.defaultSoloBudget !== undefined ? Number(params.defaultSoloBudget) : undefined,
        maxTokensPerRun: params.maxTokensPerRun !== undefined ? Number(params.maxTokensPerRun) : undefined,
        maxMinutesPerRun: params.maxMinutesPerRun !== undefined ? Number(params.maxMinutesPerRun) : undefined,
        maxTokensPerDay: params.maxTokensPerDay !== undefined ? Number(params.maxTokensPerDay) : undefined,
      });
    case 'settings.getApp':
      return service.getAppPreferences();
    case 'settings.updateApp':
      return service.updateAppPreferences({
        layoutMode: params.layoutMode === 'knowledge' || params.layoutMode === 'engineering' ? params.layoutMode : undefined,
        sendKey: params.sendKey === 'enter' || params.sendKey === 'cmd_enter' ? params.sendKey : undefined,
        queueMode: params.queueMode === 'queue' || params.queueMode === 'immediate' ? params.queueMode : undefined,
        showTelemetry: typeof params.showTelemetry === 'boolean' ? params.showTelemetry : undefined,
        modelDisplay: params.modelDisplay as Parameters<typeof service.updateAppPreferences>[0]['modelDisplay'],
        autoMatchCharacter: typeof params.autoMatchCharacter === 'boolean' ? params.autoMatchCharacter : undefined,
        cardFinish: params.cardFinish === 'satin' || params.cardFinish === 'prism' || params.cardFinish === 'stars' ? params.cardFinish : undefined,
        cardMode: params.cardMode === '3d' || params.cardMode === 'lenticular' ? params.cardMode : undefined,
        officeLayout: params.officeLayout === 'map' || params.officeLayout === 'list' ? params.officeLayout : undefined,
        notifyOnComplete: typeof params.notifyOnComplete === 'boolean' ? params.notifyOnComplete : undefined,
        notifyOnApproval: typeof params.notifyOnApproval === 'boolean' ? params.notifyOnApproval : undefined,
        soundEffects: typeof params.soundEffects === 'boolean' ? params.soundEffects : undefined,
        leadCharId: params.leadCharId === null || typeof params.leadCharId === 'string' ? params.leadCharId : undefined,
        selectedWorkspaceId: params.selectedWorkspaceId === null || typeof params.selectedWorkspaceId === 'string' ? params.selectedWorkspaceId : undefined,
      });
    case 'character.config':
      return service.getCharacterConfig();
    case 'character.setReasoningEffort':
      return service.setReasoningEffort(String(params.characterId ?? ''), String(params.effort ?? ''));
    case 'character.setRoster':
      return service.setOfficeRoster(Array.isArray(params.roster) ? params.roster.map(String) : []);
    case 'character.uploadArt':
      return service.uploadCharacterArt({
        characterId: String(params.characterId || ''),
        slot: String(params.slot || 'portrait') as 'portrait' | 'avatar',
        mimeType: String(params.mimeType || 'image/png'),
        base64: String(params.base64 || ''),
      });
    case 'character.resetArt':
      return service.resetCharacterArt(String(params.characterId || ''));
    case 'character.saveCustom':
      return service.saveCustomCharacter({
        id: params.id ? String(params.id) : undefined,
        name: String(params.name || ''),
        shortLabel: String(params.shortLabel || ''),
        desc: String(params.desc || ''),
        modelMatch: params.modelMatch ? String(params.modelMatch) : undefined,
      });
    case 'character.deleteCustom':
      return service.deleteCustomCharacter(String(params.id || ''));
    default:
      throw new Error(`Unknown IPC method: ${method}`);
  }
}

export class LocalIpcServer {
  readonly #server: net.Server;
  readonly #socketPath: string;
  readonly #service: AiRoomService;
  readonly #startedAt = Date.now();
  readonly #subscribers = new Set<net.Socket>();
  #httpUrl: string | null = null;
  #onShutdown?: () => void;

  constructor(service: AiRoomService, options: { socketPath?: string; onShutdown?: () => void } = {}) {
    this.#service = service;
    this.#socketPath = options.socketPath ?? ipcEndpointFor(service.dataDir);
    this.#onShutdown = options.onShutdown;
    this.#server = net.createServer(socket => this.#handleConnection(socket));
  }

  get socketPath(): string {
    return this.#socketPath;
  }

  setHttpUrl(url: string | null): void {
    this.#httpUrl = url;
  }

  async start(): Promise<void> {
    if (process.platform !== 'win32') {
      fs.mkdirSync(path.dirname(this.#socketPath), { recursive: true, mode: 0o700 });
      if (fs.existsSync(this.#socketPath)) {
        fs.unlinkSync(this.#socketPath);
      }
    }
    await new Promise<void>((resolve, reject) => {
      this.#server.once('error', reject);
      this.#server.listen(this.#socketPath, () => {
        this.#server.off('error', reject);
        if (process.platform !== 'win32') {
          try {
            fs.chmodSync(this.#socketPath, 0o600);
          } catch {
            // Best-effort owner-only permissions
          }
        }
        this.#service.setMcpBridgeSocket(this.#socketPath);
        resolve();
      });
    });
  }

  async close(): Promise<void> {
    this.#service.setMcpBridgeSocket(null);
    for (const socket of this.#subscribers) socket.destroy();
    await new Promise<void>(resolve => this.#server.close(() => resolve()));
    if (process.platform !== 'win32' && fs.existsSync(this.#socketPath)) {
      try {
        fs.unlinkSync(this.#socketPath);
      } catch {
        // Ignore
      }
    }
  }

  #handleConnection(socket: net.Socket): void {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('error', () => socket.destroy());
    socket.on('data', chunk => {
      buffer += chunk;
      let idx = buffer.indexOf('\n');
      while (idx >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) void this.#processLine(socket, line);
        idx = buffer.indexOf('\n');
      }
    });
  }

  async #processLine(socket: net.Socket, line: string): Promise<void> {
    let reqId = 'unknown';
    try {
      const req = JSON.parse(line) as IpcRequest;
      reqId = req.id || 'unknown';
      if (req.method === 'daemon.subscribe') {
        if (this.#subscribers.has(socket)) throw new Error('Already subscribed');
        this.#subscribers.add(socket);
        const unsubscribe = this.#service.subscribe(update => {
          if (!socket.destroyed && !socket.write(JSON.stringify({ update }) + '\n')) socket.destroy();
        });
        socket.once('close', () => {
          this.#subscribers.delete(socket);
          unsubscribe();
        });
        socket.write(JSON.stringify({ id: reqId, ok: true, result: { subscribed: true } }) + '\n');
        return;
      }
      const result = await dispatchRpc(this.#service, req.method, req.params ?? {}, {
        socketPath: this.#socketPath,
        httpUrl: this.#httpUrl,
        startedAt: this.#startedAt,
        requestShutdown: this.#onShutdown,
      });
      const res: IpcResponse = { id: reqId, ok: true, result };
      socket.write(JSON.stringify(res) + '\n');
    } catch (err) {
      const res: IpcResponse = {
        id: reqId,
        ok: false,
        error: { code: 'rpc_error', message: err instanceof Error ? err.message : String(err) },
      };
      socket.write(JSON.stringify(res) + '\n');
    }
  }
}

export class LocalIpcClient {
  readonly #socketPath: string;

  constructor(socketPath: string) {
    this.#socketPath = socketPath;
  }

  async call<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<T> {
    const id = crypto.randomUUID();
    const payload: IpcRequest = { id, method, params };
    return new Promise<T>((resolve, reject) => {
      const socket = net.createConnection(this.#socketPath);
      let buffer = '';
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`IPC request timed out (${method})`));
      }, timeoutMs);

      const cleanup = () => clearTimeout(timer);

      socket.setEncoding('utf8');
      socket.on('connect', () => {
        socket.write(JSON.stringify(payload) + '\n');
      });
      socket.on('data', chunk => {
        buffer += chunk;
        const idx = buffer.indexOf('\n');
        if (idx < 0) return;
        const line = buffer.slice(0, idx).trim();
        cleanup();
        socket.end();
        try {
          const res = JSON.parse(line) as IpcResponse;
          if (!res.ok) reject(new Error(res.error?.message || 'IPC call failed'));
          else resolve(res.result as T);
        } catch (err) {
          reject(err);
        }
      });
      socket.on('error', err => {
        cleanup();
        reject(err);
      });
    });
  }
}
