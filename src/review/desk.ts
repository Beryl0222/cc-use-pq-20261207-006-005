import {digest} from '../fingerprint.js';
import type {Check,Desk,Hold,Review} from '../model.js';
import {extract} from '../nlp/extract.js';
import {work} from '../project.js';
import {distinct,fields,label,ordered,pattern,present,ref,requireValue,selected,vector} from '../value.js';
import {checkIdentity,match} from './match.js';

function reviewTarget(raw:unknown):Review{
  const d=fields(raw,['assertion','role','reviewer','disposition','fingerprint','note']);
  return {
    assertion:ref(d.assertion,'断言'),
    role:selected(d.role,['researcher','advisor'],'审阅角色'),
    reviewer:ref(d.reviewer,'审阅人'),
    disposition:selected(d.disposition,['approve','hold'],'审阅结果'),
    fingerprint:pattern(d.fingerprint,/^[0-9a-f]{64}$/,'证据摘要'),
    note:label(d.note,'审阅意见',700)
  };
}
const key=(r:Review)=>r.assertion+'/'+r.role;

function holdTarget(raw:unknown):Hold{
  const d=fields(raw,['id','claim','reviewer','note'],['disposition','released']);
  requireValue(d.disposition===undefined||d.disposition==='hold'||d.disposition==='release',
    'hold-disposition','暂扣操作只接受 hold 或 release');
  const released=d.disposition===undefined?d.released===true:d.disposition==='release';
  requireValue(d.released===undefined||d.released===released,'hold-flag','暂扣状态与操作不一致');
  return {
    id:ref(d.id,'暂扣记录'),
    claim:ref(d.claim,'史料说明'),
    reviewer:ref(d.reviewer,'登记人'),
    note:label(d.note,'暂扣理由',700),
    released
  };
}

function apply( desk:Desk,raw:unknown,rawHolds:unknown=undefined){
  const result=new Map(desk.reviews.map((r):[string,Review]=>[key(r),r]));
  const list=distinct(vector(raw,0,5000,reviewTarget),key);
  const bank=new Map(desk.checks.map(r=>[r.assertion.id,r]));
  for (const review of list){
    const r=present(bank,review.assertion);
    requireValue(review.fingerprint===checkIdentity(desk.work,r),'stale-evidence','审阅引用的史料已变化');
    const older=result.get(key(review));
    requireValue(!older||digest(older)===digest(review),'review-conflict','同一职责已有不同的结论',409);
    requireValue(r.state==='matched'||review.disposition==='hold','approval-scope','仅有明确史料且无相反记载的断言可以确认');
    result.set(key(review),review);
  }
  const approvals=new Map<string,Review>();
  for (const entry of result.values()){
    const counterpart=approvals.get(entry.assertion);
    requireValue(!counterpart||counterpart.reviewer!==entry.reviewer,'review-separation','两级审阅必须由不同人员作出');
    approvals.set(entry.assertion,entry);
  }
  const holdList=distinct(vector(rawHolds??[],0,1000,holdTarget),row=>row.id);
  for (const hold of holdList){
    requireValue(bank.has(hold.claim),'hold-claim','暂扣引用了台账中不存在的史料说明',404);
    const status=result.get(hold.claim+'/advisor')??result.get(hold.claim+'/researcher');
    requireValue(!status||status.disposition==='approve','hold-claim','被暂扣的说明不能同时保留通过结论');
  }
  const holds=new Map(desk.holds.map((row):[string,Hold]=>[row.id,row]));
  for (const hold of holdList){
    const older=holds.get(hold.id);
    requireValue(!older||digest(older)===digest(hold)||older.claim===hold.claim,
      'hold-conflict','同一暂扣记录的结论已被改写',409);
    holds.set(hold.id,hold);
  }
  return {...desk,reviews:[...result.values()].sort((a,b)=>ordered(key(a),key(b))),
    holds:[...holds.values()].sort((a,b)=>ordered(a.id,b.id))};
}

export function prepare(raw:unknown):Desk{
  const current=work(raw);
  const {assertions,alerts}=extract(current);
  const checks=match(assertions,current);
  const snapshot={schema:1 as const,work:current,checks,alerts};
  return {...snapshot,fingerprint:digest(snapshot),reviews:[],holds:[]};
}

export function readDesk(raw:unknown){
  const data=fields(raw,['schema','work','checks','alerts','fingerprint','reviews'],['holds']);
  requireValue(data.schema===1,'desk-schema','台账文件版本不受支持');
  const desk=prepare(data.work);
  requireValue(desk.fingerprint===data.fingerprint&&digest(desk.checks)===digest(data.checks)&&
    digest(desk.alerts)===digest(data.alerts),'desk-integrity','台账与作品或史料原文计算结果不符');
  return apply(desk,data.reviews,data.holds);
}

export function reviewed(desk:Desk,raw:unknown,holds:unknown=undefined){
  return apply(desk,raw,holds);
}

export function holdQueue(desk:Desk,raw:unknown){
  const input=fields(raw,[],['claim','scene']);
  const claim=input.claim===undefined?null:ref(input.claim,'史料说明');
  const scene=input.scene===undefined?null:ref(input.scene,'场景');
  const active=desk.holds.filter(row=>!row.released&&(!claim||row.claim===claim));
  const entries=desk.checks.filter(check=>active.some(row=>row.claim===check.assertion.id)&&
    (!scene||check.assertion.scene===scene)).map(check=>({
      claim:check.assertion.id,scene:check.assertion.scene,cue:check.assertion.cue,
      caption:check.assertion.span.quote,
      records:active.filter(row=>row.claim===check.assertion.id).map(row=>({id:row.id,
        reviewer:row.reviewer,note:row.note}))
    }));
  return {snapshot:desk.fingerprint,total:entries.length,entries};
}

export function level(check:Check,records:Review[],holds:Hold[]=[]){
  if (check.state==='fiction') return 'dramatic';
  if (check.state==='nonassertion') return 'not-a-claim';
  if (holds.some(row=>row.claim===check.assertion.id&&!row.released)) return 'held';
  if (check.state!=='matched') return 'blocked';
  if (records.some(r=>r.disposition==='hold')) return 'held';
  const researcher=records.find(r=>r.role==='researcher');
  const advisor=records.find(r=>r.role==='advisor');
  if (!researcher) return 'needs-research';
  return advisor?'cleared':'needs-advisor';
}

export function assignments(desk:Desk){
  const reviews=new Map<string,Review[]>();
  for (const r of desk.reviews){
    const current=reviews.get(r.assertion)??[];
    current.push(r);
    reviews.set(r.assertion,current);
  }
  return desk.checks.map(check=>{
    const records=reviews.get(check.assertion.id)??[];
    const holds=desk.holds.filter(row=>row.claim===check.assertion.id&&!row.released);
    return {check,records,holds,stage:level(check,records,desk.holds),evidence:checkIdentity(desk.work,check)};
  });
}

export function reviewQueue(desk:Desk,raw:unknown){
  const input=fields(raw,[],['scene','stage','researcher']);
  const scene=input.scene===undefined?null:ref(input.scene,'场景');
  const stage=input.stage===undefined?null:selected(input.stage,
    ['dramatic','not-a-claim','blocked','held','needs-research','cleared','needs-advisor'],'审阅阶段');
  if (scene) requireValue(desk.work.scenes.some(s=>s.id===scene),'scene','找不到场景',404);
  const researcher=input.researcher===undefined?null:ref(input.researcher,'审阅人');
  const queue=assignments(desk).filter(entry=>{
    return (!scene||entry.check.assertion.scene===scene)&&(!stage||entry.stage===stage)&&
      (!researcher||entry.records.some(r=>r.reviewer===researcher));
  });
  return {
    snapshot:desk.fingerprint,
    alerts:desk.alerts.filter(a=>!scene||a.scene===scene),
    total:queue.length,
    queue
  };
}
