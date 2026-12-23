import hunyuanArt from './assets/members/hunyuan.webp';
import minimaxArt from './assets/members/minimax.webp';
import llamaArt from './assets/members/llama.webp';
import mistralArt from './assets/members/mistral.webp';
import seedArt from './assets/members/seed.webp';
import qwenArt from './assets/members/qwen.webp';
import glmArt from './assets/members/glm.webp';
import kimiArt from './assets/members/kimi.webp';
import grokArt from './assets/members/grok.webp';
import { createContext, useContext, useState, type CSSProperties, type SyntheticEvent } from 'react';
import type { MemberProfile, PermissionMember, ProviderInfo, RunSummary, Session } from '../shared/types';
import { PORTRAITS, type PortraitId } from '../shared/portraits';
import { BUILTIN_MEMBERS, PORTRAIT_SCALE, PROVIDER_NAMES } from '../shared/defaults';
import claudiaArt from './assets/members/claudia.webp';
import gptiaArt from './assets/members/gptia.webp';
import dsArt from './assets/members/ds.webp';
import geminiArt from './assets/members/gemini.webp';

/** Built-in artwork and where the face sits in it (fractions of the artwork). */
const BUILTIN_ART: Record<string, { art: string; face: { x: number; y: number; zoom: number }; aspect: number }> = {
  claude: { art: claudiaArt, face: { x: 0.508, y: 0.103, zoom: 3.45 }, aspect: 1720 / 960 },
  codex: { art: gptiaArt, face: { x: 0.485, y: 0.149, zoom: 3.45 }, aspect: 1720 / 960 },
  dsh: { art: dsArt, face: { x: 0.494, y: 0.151, zoom: 3.45 }, aspect: 1344 / 750 },
  grok: { art: grokArt, face: { x: 0.63, y: 0.229, zoom: 3.45 }, aspect: 5504 / 3072 },
  kimi: { art: kimiArt, face: { x: 0.507, y: 0.15, zoom: 3.45 }, aspect: 2048 / 1152 },
  glm: { art: glmArt, face: { x: 0.495, y: 0.161, zoom: 3.45 }, aspect: 2048 / 1152 },
  qwen: { art: qwenArt, face: { x: 0.51, y: 0.147, zoom: 3.45 }, aspect: 5504 / 3072 },
  seed: { art: seedArt, face: { x: 0.466, y: 0.13, zoom: 3.45 }, aspect: 5504 / 3072 },
  mistral: { art: mistralArt, face: { x: 0.55, y: 0.156, zoom: 3.45 }, aspect: 1672 / 941 },
  llama: { art: llamaArt, face: { x: 0.498, y: 0.145, zoom: 3.45 }, aspect: 5504 / 3072 },
  minimax: { art: minimaxArt, face: { x: 0.494, y: 0.139, zoom: 3.45 }, aspect: 5504 / 3072 },
  hunyuan: { art: hunyuanArt, face: { x: 0.487, y: 0.184, zoom: 3.45 }, aspect: 2048 / 1152 },
  gemini: { art: geminiArt, face: { x: 0.495, y: 0.17, zoom: 3.45 }, aspect: 1720 / 960 },
};
export const assetUrl = (file: string) => `airoom-asset://local/${encodeURIComponent(file)}`;

/** A teammate as the interface shows them: their card merged with built-in art and defaults. */
export interface TeamMember {
  id: string; executor: PermissionMember; name: string; product: string; motto: string; color: string;
  /** Full portrait (built-in art or an uploaded image); absent means an initial is shown. */
  art?: string; aspect?: number;
  /** A separate avatar image: fills the circle, or follows avatarFace when the user framed it. */
  avatarImage?: string; avatarFace?: { x: number; y: number; zoom: number };
  face: { x: number; y: number; zoom: number };
  userTitle?: string; persona?: string; memory?: string; model?: string; effort?: string;
  builtIn: boolean; card: MemberProfile;
}

export function buildTeam(profiles: MemberProfile[]): TeamMember[] {
  return profiles.map(card => {
    const builtIn = BUILTIN_ART[card.templateId ?? card.id];
    const art = card.portrait ? assetUrl(card.portrait) : card.builtIn || card.templateId ? builtIn?.art : undefined;
    return {
      id: card.id, executor: card.executor, name: card.name, product: card.unlinked?'待关联':PROVIDER_NAMES[card.executor], motto: card.motto ?? '',
      color: card.color ?? BUILTIN_MEMBERS.find(member => member.id === card.id)?.color ?? '#8a6a52',
      art, aspect: card.portrait ? undefined : builtIn?.aspect, avatarImage: card.avatar ? assetUrl(card.avatar) : undefined, avatarFace: card.avatar ? card.avatarFace : undefined,
      face: card.face ?? (card.portrait ? { x: 0.5, y: 0.15, zoom: 3 } : builtIn?.face ?? { x: 0.5, y: 0.15, zoom: 3 }),
      userTitle: card.userTitle, persona: card.persona, memory: card.memory, model: card.model, effort: card.effort,
      builtIn: Boolean(card.builtIn), card,
    };
  });
}

export function linkedCards(team:Team,snapshot:Pick<import('../shared/types').Snapshot,'removedProviders'|'executors'>){
  return team.members.filter(({card,executor})=>!card.cardHidden && !!executor &&
    !snapshot.removedProviders?.includes(executor) &&
    (!executor.startsWith('acp-')||snapshot.executors?.some(entry=>entry.id===executor)));
}

export interface Team {
  members: TeamMember[];
  /** Full card library, including disconnected profiles. Never dispatch from this list. */
  cards: TeamMember[];
  get(id: string | undefined): TeamMember | undefined;
  /** The original identity of a session, including retained history of deleted cards. */
  ofSession(session: Pick<Session, 'provider' | 'memberId'> | undefined): TeamMember;
  /** The member who ran a turn (through its session). */
  ofRun(run: Pick<RunSummary, 'provider' | 'sessionId'>, sessions: Session[]): TeamMember;
}
const defaultArtwork = buildTeam(BUILTIN_MEMBERS);
function displayFallback(id?:string):TeamMember {
  return defaultArtwork.find(member=>member.id===id)??buildTeam([{id:id??'unknown',executor:'claude',name:id??'成员'}])[0];
}
export function makeTeam(profiles: MemberProfile[], removedProfiles: MemberProfile[] = [],unlinked:MemberProfile[]=[]): Team {
  const members = buildTeam(profiles);
  const cards = [...members,...buildTeam(unlinked)];
  const historical = buildTeam(removedProfiles);
  const get = (id: string | undefined) => cards.find(member => member.id === id)??historical.find(member=>member.id===id);
  const ofSession: Team['ofSession'] = session => {
    if(!session)return members[0]??displayFallback();
    const member=get(session.memberId??session.provider)??displayFallback(session.memberId??session.provider);
    return member.executor===session.provider?member:{...member,executor:session.provider as PermissionMember,product:PROVIDER_NAMES[session.provider],card:{...member.card,executor:session.provider as PermissionMember}};
  };
  return { members, cards, get, ofSession, ofRun: (run, sessions) => ofSession(sessions.find(session => session.id === run.sessionId) ?? { provider: run.provider }) };
}
const TeamContext = createContext<Team>(makeTeam([]));
export const TeamProvider = TeamContext.Provider;
export const useTeam = () => useContext(TeamContext);
export const memberIdOf = (session: Pick<Session, 'provider' | 'memberId'>) => session.memberId ?? session.provider;

/** Per-member colour classes, generated so uploaded members get the same treatment as the built-ins. */
export function TeamColors({ team }: { team: Team }) {
  const css = team.cards.map(member => `.member-${CSS.escape(member.id)}{--m:${member.color}}`).join('\n');
  return <style>{css}</style>;
}

export type Mood = 'working' | 'waiting' | 'resting' | 'offline' | 'away';

/** The member's state in the room, derived only from real runs, approvals and probe results. */
export function moodOf(info: ProviderInfo | undefined, runs: RunSummary[], waitingOnUser: boolean, ready: boolean): Mood {
  if (waitingOnUser) return 'waiting';
  if (runs.some(run => ['running', 'stopping', 'queued'].includes(run.status) && !run.completedAt)) return 'working';
  if (!info) return 'away';
  return ready ? 'resting' : 'offline';
}
export const MOOD_TEXT: Record<Mood, string> = { working: '正在工作', waiting: '在等你回应', resting: '空闲中', offline: '还没准备好', away: '尚未检查' };

function Initial({ member }: { member: TeamMember }) {
  return <span className="avatar-initial">{[...member.name.trim()][0] ?? '?'}</span>;
}

/** Uploaded images can change shape; never reuse a previous image's measured aspect (height / width). */
function useImageAspect(src: string | undefined, known?: number, fallback = 1.6) {
  const [loaded, setLoaded] = useState<{ src?: string; aspect: number }>();
  const aspect = known ?? (loaded?.src === src ? loaded?.aspect : undefined) ?? fallback;
  function onLoad(event: SyntheticEvent<HTMLImageElement>) {
    const image = event.currentTarget;
    if (!known && image.naturalWidth) setLoaded({ src, aspect: image.naturalHeight / image.naturalWidth });
  }
  return { aspect, onLoad };
}

/** Face avatar: an uploaded avatar as-is, else a crop of the portrait, else the member's initial. */
export function Avatar({ id, member: given, size = 36, mood, ring = true, className = '' }: { id?: string; member?: TeamMember; size?: number; mood?: Mood; ring?: boolean; className?: string }) {
  const team = useTeam();
  const member = given ?? team.get(id) ?? displayFallback(id);
  const framed = member.avatarImage ? member.avatarFace : member.face;
  const { aspect, onLoad } = useImageAspect(member.avatarImage ?? member.art, member.avatarImage ? undefined : member.aspect, member.avatarImage ? 1 : 1.6);
  const style = { '--size': `${size}px`, ...(framed ? { '--fx': framed.x, '--fy': framed.y, '--zoom': framed.zoom } : {}), '--aspect': aspect } as CSSProperties;
  return <span className={`avatar member-${member.id} ${ring ? 'ringed' : ''} ${mood ? `mood-${mood}` : ''} ${className}`} style={style} aria-hidden="true">
    <span className="avatar-face">
      {member.avatarImage ? <img className={framed ? 'uploaded' : 'avatar-cover'} src={member.avatarImage} alt="" draggable={false} onLoad={onLoad} />
        : member.art ? <img className={member.card.portrait ? 'uploaded' : undefined} src={member.art} alt="" draggable={false} onLoad={onLoad} />
        : <Initial member={member} />}
    </span>
    {mood && <span className="avatar-status" />}
  </span>;
}

// The collectible catalogue has no account, executor, private prompt or desk.
export type PortraitSource=Pick<TeamMember,'id'|'name'|'art'|'aspect'|'color'> & {
  card:Pick<MemberProfile,'portrait'|'templateId'|'portraitScale'|'portraitOffset'>;
};
export const presetPortraits:PortraitSource[]=(Object.keys(PORTRAITS) as PortraitId[]).map(id=>({
  id,name:PORTRAITS[id].name,color:PORTRAITS[id].color,art:BUILTIN_ART[id].art,aspect:BUILTIN_ART[id].aspect,card:{templateId:id}
}));

export function Portrait({ id, member: given, className = '',children }: { id?: string; member?: PortraitSource; className?: string; children?:React.ReactNode }) {
  const team = useTeam();
  const member = given ?? team.get(id) ?? displayFallback(id);
  const { aspect, onLoad } = useImageAspect(member.art, member.aspect);
  const offset = member.card.portraitOffset;
  const adjusted = member.card.portraitScale !== undefined || offset !== undefined;
  const style = { '--portrait-scale': member.card.portraitScale ?? PORTRAIT_SCALE.default, '--portrait-aspect': aspect, '--px': offset?.x ?? 0, '--py': offset?.y ?? 0 } as CSSProperties;
  return <span className={`portrait member-${member.id} ${member.art ? '' : 'empty'} ${member.card.portrait ? 'uploaded' : ''} ${adjusted ? 'adjusted' : ''} ${className}`} style={style} aria-hidden="true">
    {children}
    {member.art ? <img src={member.art} alt="" draggable={false} onLoad={onLoad} /> : <span className="portrait-initial">{[...member.name.trim()][0] ?? '?'}</span>}
  </span>;
}

/** The user's own avatar: an uploaded picture, else the first character of their name. */
export function UserAvatar({ name, avatar, size = 30 }: { name: string; avatar?: string; size?: number }) {
  return <span className="avatar user-avatar" style={{ '--size': `${size}px` } as CSSProperties} aria-hidden="true">
    <span className="avatar-face">{avatar ? <img className="avatar-cover" src={assetUrl(avatar)} alt="" draggable={false} /> : <span className="avatar-initial">{[...name.trim()][0] ?? '我'}</span>}</span>
  </span>;
}
