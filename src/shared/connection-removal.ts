import {isAcpId} from './defaults';
import type {PermissionMember,Settings,Snapshot} from './types';

export type ConnectionChoice={memberId:string;executor:PermissionMember|null};
export const memberPrograms=(snapshot:Pick<Snapshot,'removedProviders'|'executors'>):PermissionMember[]=>[
  ...(['claude','codex','dsh'] as const).filter(id=>!snapshot.removedProviders?.includes(id)),
  ...(snapshot.executors??[]).map(executor=>executor.id)
];

// Drop the same fields from the persisted settings and from the open settings
// draft. A later "save" must not reintroduce a connection's old model or path.
export function withoutConnection(settings:Settings,id:PermissionMember):Settings{
  if(!isAcpId(id)){
    const paths={...settings.paths};
    delete paths[id];
    return {...settings,paths};
  }
  const permissions={...settings.permissions},models={...settings.models},efforts={...settings.efforts};
  delete permissions[id];delete models[id];delete efforts[id];
  return {...settings,permissions,models,efforts};
}
