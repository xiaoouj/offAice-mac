export type FollowUp = 'queue'|'steer';

/** A shortcut affects just one send. Attachments and clients without native
 * steering always use the session queue, never stop or replace the active turn. */
export function nextDelivery(preference:FollowUp, reverse:boolean, canSteer:boolean):FollowUp {
  return canSteer && ((preference==='steer')!==reverse)?'steer':'queue';
}
