import type { ChangeSetStatus } from '@ai-room/contracts';

export interface FileReceipt {
  id:string;
  path:string;
  status:ChangeSetStatus;
  by:'user'|'lead'|'broker';
  /** Present only when the broker compared the approved bytes with disk. */
  matches?:boolean;
  sourceRunId?:string;
  carried?:boolean;
  hash?:string;
}
export interface ReceiptRow {
  job:string;
  member:string;
  file:FileReceipt;
}

function literal(value:string){
  return value.replace(/[`\n\r]/g,' ').slice(0,300);
}
export function fileOutcome(file:FileReceipt){
  if(file.status==='applied'){
    if(file.matches===false)return '写入后内容有变化，需要复核';
    return (file.by==='user'?'你已批准，':file.by==='lead'?'主控已代批，':'')+(file.carried?(file.matches?'前轮写入，本轮已核对版本':'前轮已写入'):file.matches?'已写入并核对版本':'已写入');
  }
  return file.status==='pending'?'等待你批准，未写入':file.status==='conflict'?'版本冲突，未写入':file.status==='rejected'?'已驳回，未写入':'已取消，未写入';
}

export interface MemberFeedback {member:string;job:string;summary:string}
function feedbackLine({member,job,summary}:MemberFeedback){
  // A reviewer's observation is useful, but execution claims must come from
  // the command ledger or the broker. Keep this separate from signed receipts.
  const text=summary.replace(/[\r\n]+/g,' ').replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,'')
    .split(/(?<=[。！？；])/).map(part=>part.trim()).find(part=>part&&
      !/DSML|[<>{}]|审批|批准|签批|授权|开工|落盘|已(?:修改|写入|删除|执行|提交|合入|合并)|未(?:执行|写入|修改)|待确认|已验收|验收通过|退出码|(?:测试|验证|检查)(?:全(?:部)?|均|已)?(?:通过|失败)|approved|merged|tests? passed|exit code/i.test(part));
  const quote=text?text.replace(/[`*_#\[\]\\]/g,'').slice(0,115)+(text.length>115?'…':''):'已提交意见，详见分工记录。';
  return '- '+literal(member)+' · '+literal(job)+'　'+quote;
}

export function verifiedSummary(rows:ReceiptRow[],analysis:string,commands:{completed:number;failed:number;items?:{member:string;command:string;by:string;exit:number|null;status:string}[]},count:number,feedback:MemberFeedback[]=[]){
  const matched=rows.filter(({file})=>file.status==='applied'&&file.matches).length;
  const heading=matched===rows.length?'**已完成 '+count+' 个岗位的交付，核对了 '+matched+' 项文件改动。**':
    '**'+matched+' / '+rows.length+' 项改动与审批版本一致，其他项目需要复核。**';
  const outcomes=rows.map(({member,file})=>'- '+literal(member)+' · `'+literal(file.path)+'`　'+fileOutcome(file));
  const outcomesOfChecks=commands.items||[];
  const executions=outcomesOfChecks.length&&outcomesOfChecks.length===commands.completed+commands.failed?
    outcomesOfChecks.map(c=>'- '+literal(c.member)+' · `'+literal(c.command)+'`　'+c.by+'，'+(c.status==='completed'&&c.exit===0?'检查通过（退出码 0）':'未通过（退出码 '+(c.exit??'未知')+'）')).join('\n'):
    commands.failed?'有 '+commands.failed+' 条命令未成功，需核对。':
    commands.completed?'有 '+commands.completed+' 条命令执行成功，具体结果见各工位的执行记录。':'本次没有执行验证命令。';
  // The model can contribute findings or advice. It cannot override a file receipt,
  // claim acceptance or ask the user to approve an already settled proposal.
  const suggestions=analysis.split(/\n+/)
    .map(s=>s.trim().replace(/^[-•]\s*|^#{1,5}\s*/,'')).filter(s=>s&&
      !/(?:已(?:经)?(?:提交|改|完成|写|批准|确认|撤销|合并|验收|派发|执行)|未(?:执行|批准|写入|开工|修改)|审批|批准|回执|派发|撤回|开工|未落|提案|待确认|授权|尚未|没(?:有)?(?:写|做|运行)|被拦|权限不足|pending|blocked|DSML|[{}]|^```)/i.test(s))
    .filter(s=>/^(?:建议|可(?:以|考虑|在|用|通过)|请|注意|如需|若需|下一步|推荐|发布前|后续)/.test(s)&&
      !/(?:通过|成功|失败|结束|落实|完成|签批|写回|生效|核验|落盘|运行了|待审|未改|测试结果|校验结果|[<>]|\]\()/i.test(s))
    .slice(0,3).join('\n\n').slice(0,480);
  const reports=feedback.length?'**成员反馈**\n\n'+feedback.map(feedbackLine).join('\n'):'';
  return [heading,outcomes.join('\n'),executions,reports,suggestions?'**复核建议**\n\n'+suggestions:''].filter(Boolean).join('\n\n');
}
