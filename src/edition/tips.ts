import {digest} from '../fingerprint.js';
import type {Candidate,Cue,Desk,Scene,Span} from '../model.js';
import {span} from '../project.js';
import {fields,integer,label,ordered,ref,requireValue,distinct,vector} from '../value.js';
import {assignments,readDesk} from '../review/desk.js';
import {dates,lexicon,names} from '../nlp/lexicon.js';
import {mask,predicates,segment} from '../nlp/discourse.js';
import {broadcast,readSlot,type Place} from './broadcast.js';

const objects={appointment:'office',presence:'place',use:'object'} as const;
const negation=/(?:未|不曾|从未|没有|并未)(?:到访|抵达|迁入|驻在|使用|携带|佩用|手持|列|出任|担任|升任|至)/;
type Assignment=ReturnType<typeof assignments>[number];
interface Term {start:number;end:number;quote:string}
interface TipSpec {id:string;claim:string;scene:string;cue:string;term:Term}
interface Plan {id:string;title:string;slots:Place[];notes:TipSpec[]}
interface Fact {kind:'appointment'|'presence'|'use';subject:string;object:string;year:number|null;
  yearBasis:'explicit'|'anchor'|'unknown';polarity:'affirmed'|'negated';clause:Span;verb:Span}

function readTerm(raw:unknown,cueText:string):Term{
  const d=fields(raw,['start','end','quote']);
  const range=span(cueText,integer(d.start,0,cueText.length,'关键用词起点'),
    integer(d.end,0,cueText.length,'关键用词终点'));
  requireValue(range.quote===d.quote,'tip-term','关键用词必须与原字幕逐字相符');
  return range;
}
function readNote(raw:unknown):TipSpec{
  const d=fields(raw,['id','claim','scene','cue','term']);
  const t=fields(d.term,['start','end','quote']);
  return {
    id:ref(d.id,'提示'),
    claim:ref(d.claim,'史料说明'),
    scene:ref(d.scene,'场景'),
    cue:ref(d.cue,'字幕'),
    term:{start:integer(t.start,0,Number.MAX_SAFE_INTEGER,'关键用词起点'),
      end:integer(t.end,0,Number.MAX_SAFE_INTEGER,'关键用词终点'),
      quote:label(t.quote,'关键用词',4000)}
  };
}
function readPlan(raw:unknown):Plan{
  const d=fields(raw,['id','title','slots','notes']);
  const slots=distinct(vector(d.slots,1,150,readSlot),v=>v.slot).sort((a,b)=>a.start-b.start);
  const notes=distinct(vector(d.notes,0,400,readNote),v=>v.id).sort((a,b)=>ordered(a.id,b.id));
  return {id:ref(d.id,'播出版'),title:label(d.title,'播出版名称'),slots,notes};
}

function locate(desk:Desk,spec:TipSpec){
  const scene=desk.work.scenes.find(row=>row.id===spec.scene);
  requireValue(scene,'tip-scene','找不到提示所在的场景',404);
  requireValue(scene.style==='drama','tip-view','科普提示只能落在戏剧表演字幕');
  const cue=scene.cues.find(row=>row.id===spec.cue);
  requireValue(cue,'tip-cue','找不到提示对应的字幕',404);
  const term=readTerm(spec.term,cue.text);
  return {scene,cue,term};
}

function resolve(values:ReturnType<typeof names>,year:number|null){
  const ids=new Set(values.flatMap(hit=>hit.names.filter(({alias})=>year===null||
    ((alias.from===null||alias.from<=year)&&(alias.through===null||year<=alias.through))
  ).map(name=>name.id)));
  return ids.size===1?[...ids][0]:null;
}


function anchor(desk:Desk,scene:Scene,cue:Cue,term:Span):Fact{
  const index=lexicon(desk.work.entities);
  const clauses=segment(cue.text);
  const within=(row:Span)=>term.start>=row.start&&term.end<=row.end;
  const clause=clauses.find(row=>within(row.span))??clauses.find(row=>row.span.start<=term.start&&term.start<row.span.end);
  requireValue(clause,'tip-anchor','关键用词不落在任何分句，无法确定对应事实');
  requireValue(!clause.malformed,'tip-anchor','关键用词所在分句引号或括号不完整');
  const visible=mask(cue.text,clause);
  const hits=predicates(cue,clause,visible);
  requireValue(hits.length===1,'tip-anchor',hits.length?'关键分句含有多个动作，无法唯一确定提示对应的事实':
    '关键用词所在分句没有可核对的关系动作');
  const action=hits[0];
  const after=visible.slice(action.end);
  const seen=dates(cue,visible,clause.span.start,desk.work.years);
  requireValue(seen.length<=1,'tip-anchor','关键分句含多个年份，无法唯一确定提示范围');
  const explicitYear=seen.length===1&&seen[0].value!==null;
  const year=explicitYear?seen[0].value:scene.anchorYear;
  const yearBasis=explicitYear?'explicit':year===null?'unknown':'anchor';
  // 主语通常在谓语前；重新断句后也可能落在关键词所在的分句之外，
  // 所以先在整句可见文字里找，再考虑同一场景内的接续。
  const subject=resolve(names(index,cue,clause.span.start,visible,'person'),year)??inherit(desk,scene,cue,index,term,year);
  requireValue(subject,'tip-anchor','关键分句的发出者缺失或有多个可行人物');
  const kind=action.kind;
  const object=resolve(names(index,cue,clause.span.start+action.end,after,objects[kind]),year);
  requireValue(object,'tip-anchor','关键分句对应的官职、物品或地点无法唯一判定');
  const negated=negation.test(visible);
  return {kind,subject,object,year,yearBasis,polarity:negated?'negated':'affirmed',
    clause:clause.span,verb:action.span};
}

// 重新断句或只重录后半句后本句可能没有主语；只在同一场景前面存在唯一发出者时接续，
// 并且用那个主语的指代原词核对提示范围，避免把别处的核对结果搬来。
function inherit(desk:Desk,scene:Scene,cue:Cue,index:ReturnType<typeof lexicon>,term:Span,year:number|null){
  const earlier=scene.cues.filter(row=>row.ends<=cue.at).flatMap(row=>names(index,row,0,row.text,'person'));
  const ids=new Set(earlier.flatMap(hit=>hit.names.filter(({alias})=>year===null||
    ((alias.from===null||alias.from<=year)&&(alias.through===null||year<=alias.through))
  ).map(name=>name.id)));
  if (ids.size!==1) return null;
  const subject=[...ids][0];
  const linked=cue.text.slice(Math.max(0,term.start-8),term.start);
  const relative=/^(?:接着|后来|随后|同年|此后|其后)/.test(linked.trim());
  const stated=desk.checks.some(check=>{
    const a=check.assertion;
    return a.scene===scene.id&&a.cue===cue.id&&a.subject===subject&&
      a.subjectEvidence.span.start<term.start&&a.subjectEvidence.span.end<=term.start;
  });
  return relative&&(stated||earlier.length)?subject:null;
}

function mismatch(claim:Candidate,fact:Fact){
  if (claim.kind!==fact.kind) return '关系类别';
  if (claim.subject!==fact.subject) return '人物';
  if (claim.object!==fact.object) return '官职、地点或器物';
  if (fact.polarity==='negated') return '肯定与否定';
  if (fact.yearBasis==='explicit'&&claim.year!==fact.year) return '纪年';
  return null;
}

function explanation(desk:Desk,claim:Assignment,fact:Fact){
  const a=claim.check.assertion;
  requireValue(desk.work.scenes.find(row=>row.id===a.scene)?.style==='explanation',
    'tip-explanation','所引史料说明不是独立的历史说明字幕');
  return mismatch(a,fact);
}

function citations(desk:Desk,claim:Assignment){
  const bank=new Map(desk.work.sources.map(row=>[row.id,row]));
  return claim.check.support.map(note=>{
    const source=bank.get(note.document)!;
    return {
      document:note.document,edition:source.edition,credit:source.credit,kind:source.kind,
      span:span(source.text,note.span.start,note.span.end)
    };
  });
}

function termTime(cue:Cue,term:Span){
  const duration=cue.ends-cue.at;
  const length=cue.text.length;
  return [Math.round(cue.at+term.start*duration/length),Math.round(cue.at+term.end*duration/length)] as const;
}
function covers(cue:Cue,term:Span,played:[number,number]){
  const duration=cue.ends-cue.at;
  const length=cue.text.length;
  const [from,to]=played;
  return (from-cue.at)*length<=term.start*duration&&(to-cue.at)*length>=term.end*duration;
}

export function tips(desk:Desk,raw:unknown){
  const plan=readPlan(raw);
  const cast=publicationCast(desk,plan);
  const castRows=cast.sections.flatMap(section=>section.rows.map((row,ordinal)=>({slot:section.slot,row,ordinal})))
    .sort((a,b)=>a.row.at-b.row.at||ordered(a.slot,b.slot))
    .map((item,index)=>({...item,order:index+1}));
  const all=assignments(desk);
  const found=plan.notes.map(spec=>{
    const {scene,cue,term}=locate(desk,spec);
    const claim=all.find(row=>row.check.assertion.id===spec.claim);
    requireValue(claim,'tip-claim','所引史料说明在台账中不存在',404);
    const fact=anchor(desk,scene,cue,term);
    const difference=explanation(desk,claim,fact);
    const target=desk.work.scenes.find(row=>row.id===claim.check.assertion.scene)!;
    const targetCue=target.cues.find(row=>row.id===claim.check.assertion.cue)!;
    const note={
      id:spec.id,claim:spec.claim,scene:spec.scene,cue:spec.cue,term,
      caption:{time:[cue.at,cue.ends],text:cue.text},
      explanation:{scene:target.id,cue:targetCue.id,time:[targetCue.at,targetCue.ends],text:targetCue.text},
      fact:{kind:fact.kind,subject:fact.subject,object:fact.object,year:fact.year,
        yearBasis:fact.yearBasis,polarity:fact.polarity}
    };
    if (difference){
      return {...note,status:'invalid' as const,invalidReason:'fact-mismatch',difference,
        occurrences:[],citation:[]};
    }
    if (claim.stage!=='cleared'){
      return {...note,status:'withheld' as const,withheldReason:'claim-'+claim.stage,occurrences:[],
        citation:[]};
    }
    const citation=citations(desk,claim);
    const occurrences=castRows.filter(item=>item.row.scene===spec.scene&&item.row.cue===spec.cue).map(item=>{
      const cut=!covers(cue,term,item.row.played as [number,number]);
      return {order:item.order,slot:item.slot,time:[item.row.at,item.row.ends],
        source:[item.row.played[0],item.row.played[1]],captionTime:[cue.at,cue.ends],
        termTime:termTime(cue,term),complete:!cut,cut};
    });
    const status=!occurrences.length?'unplaced':occurrences.some(row=>!row.complete)?'incomplete':'published';
    return {...note,status,citation,evidence:claim.evidence,occurrences};
  });
  const withheld=found.filter(row=>row.status==='withheld').map(row=>({
    id:row.id,claim:row.claim,reason:'withheldReason' in row?row.withheldReason:'claim-'+row.status
  }));
  const invalid=found.filter(row=>row.status==='invalid').map(row=>({
    id:row.id,claim:row.claim,reason:'invalidReason' in row?row.invalidReason:'fact-mismatch',
    difference:'difference' in row?row.difference:null
  }));
  const body={
    work:desk.work.id,edition:plan.id,title:plan.title,duration:cast.duration,cast:cast.fingerprint,
    notes:found,withheld,invalid
  };
  return {...body,digest:digest(body)};
}
type Sheet=ReturnType<typeof tips>;

function publicationCast(desk:Desk,plan:Plan){
  return broadcast(desk,{id:plan.id,title:plan.title,
    slots:plan.slots.map(row=>({id:row.slot,scene:row.scene,from:row.from,through:row.through,start:row.start}))});
}

function spot(note:Sheet['notes'][number]){
  return {status:note.status,occurrences:note.occurrences.map(row=>({slot:row.slot,order:row.order,
    time:row.time,source:row.source,complete:row.complete,cut:row.cut}))};
}
function place(note:Sheet['notes'][number]|undefined){
  if (!note) return 'absent';
  if (note.status==='unplaced') return 'not-scheduled';
  if (note.status==='incomplete') return 'incomplete';
  if (note.status==='invalid') return 'invalid';
  if (note.status==='withheld') return 'withheld';
  return 'published';
}
function reason(note:Sheet['notes'][number]|undefined,state:string){
  if (state==='not-scheduled') return 'not-scheduled';
  if (state==='incomplete') return note!.occurrences.some(row=>row.cut)?'term-cut':'not-played';
  if (state==='withheld') return note?.status==='withheld'&&'withheldReason' in note?note.withheldReason:'claim-held';
  if (state==='invalid') return note?.status==='invalid'&&'invalidReason' in note?note.invalidReason:'fact-mismatch';
  return null;
}

export function tipsDiff(before:Desk,beforePlan:unknown,after:Desk,afterPlan:unknown){
  requireValue(before.work.id===after.work.id,'tip-work','提示对照需来自同一作品');
  return diffSheets(tips(before,beforePlan),tips(after,afterPlan));
}

function diffSheets(oldSheet:Sheet,newSheet:Sheet){
  const orderedRows=(values:Array<[number,number]>)=>[...values].sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  const sameTiming=(left:Sheet['notes'][number],right:Sheet['notes'][number])=>digest(orderedRows(left.occurrences.map(row=>[row.time[0],row.time[1]])))===
    digest(orderedRows(right.occurrences.map(row=>[row.time[0],row.time[1]])));
  const sameSources=(left:Sheet['notes'][number],right:Sheet['notes'][number])=>digest(orderedRows(left.occurrences.map(row=>[row.source[0],row.source[1]])))===
    digest(orderedRows(right.occurrences.map(row=>[row.source[0],row.source[1]])));
  const before=new Map(oldSheet.notes.map(row=>[row.id,row]));
  const after=new Map(newSheet.notes.map(row=>[row.id,row]));
  const keys=[...new Set([...before.keys(),...after.keys()])].sort(ordered);
  const notes=keys.map(id=>{
    const left=before.get(id);
    const right=after.get(id);
    const where={before:left?spot(left):null,after:right?spot(right):null};
    if (!left) return {id,state:'added',reason:'new-tip',claim:right!.claim,where};
    if (!right) return {id,state:'removed',reason:'plan-dropped',claim:left.claim,where};
    const was=place(left);
    const now=place(right);
    const changes:Array<Record<string,unknown>>=[];
    if (now!==was){
      if (now==='incomplete'&&was!=='incomplete') changes.push({kind:'incomplete',reason:reason(right,now)});
      else if (now==='published'&&was==='incomplete') changes.push({kind:'restored'});
      else if (now==='published'&&was==='published'){
        if (right.occurrences.length<left.occurrences.length) changes.push({kind:'occurrence-removed'});
        if (right.occurrences.length>left.occurrences.length) changes.push({kind:'occurrence-added'});
      } else changes.push({kind:now,reason:reason(right,now)});
    } else if (right.occurrences.length>left.occurrences.length){
      changes.push({kind:'occurrence-added',before:left.occurrences.length,after:right.occurrences.length});
    } else if (right.occurrences.length<left.occurrences.length&&now==='published'){
      changes.push({kind:'occurrence-removed',before:left.occurrences.length,after:right.occurrences.length});
    }
    if (left.claim!==right.claim) changes.push({kind:'claim-changed',before:left.claim,after:right.claim});
    else if (digest(left.citation??[])!==digest(right.citation??[])){
      changes.push({kind:'citation-changed',before:digest(left.citation??[]),after:digest(right.citation??[])});
    }
    if (left.caption.text!==right.caption.text||left.term.quote!==right.term.quote){
      changes.push({kind:'caption-changed',before:{text:left.caption.text,term:left.term.quote},
        after:{text:right.caption.text,term:right.term.quote}});
    }
    const moved=now===was&&was==='published'&&left.occurrences.length===right.occurrences.length&&
      sameSources(left,right)&&!sameTiming(left,right);
    if (moved) changes.push({kind:'moved',reason:'timing-shift'});
    const state=changes.length?changes[0].kind:'same';
    return {id,state,reason:changes[0]?.reason??null,claim:right.claim,changes,where,moved};
  });
  const body={work:oldSheet.work,before:{edition:oldSheet.edition,digest:oldSheet.digest,cast:oldSheet.cast},
    after:{edition:newSheet.edition,digest:newSheet.digest,cast:newSheet.cast},notes};
  return {...body,digest:digest(body)};
}

export function tipsHistory(raw:unknown){
  const data=fields(raw,['editions']);
  const entries=vector(data.editions,2,60,rawRow=>{
    const d=fields(rawRow,['desk','plan']);
    return {desk:readDesk(d.desk),plan:d.plan};
  });
  requireValue(entries.every(row=>row.desk.work.id===entries[0].desk.work.id),'tip-work','提示对照需来自同一作品');
  const sheets=entries.map(row=>tips(row.desk,row.plan));
  requireValue(new Set(sheets.map(row=>row.edition)).size===sheets.length,'tip-editions','播出版编号必须唯一');
  const comparisons=sheets.slice(1).map((sheet,i)=>{
    const diff=diffSheets(sheets[i],sheet);
    return {from:sheets[i].edition,to:sheet.edition,notes:diff.notes,
      before:{edition:sheets[i].edition,digest:sheets[i].digest},after:{edition:sheet.edition,digest:sheet.digest}};
  });
  const ids=[...new Set(sheets.flatMap(row=>row.notes.map(note=>note.id)))].sort(ordered);
  const notes=ids.map(id=>({
    id,
    states:sheets.flatMap(sheet=>{
      const note=sheet.notes.find(row=>row.id===id);
      return [{edition:sheet.edition,status:note?.status??'absent',
        claim:note?.claim??null,where:note?spot(note):null}];
    }),
    changes:comparisons.map(row=>{
      const change=row.notes.find(note=>note.id===id);
      return {from:row.from,to:row.to,state:change?.state??'absent',reason:change?.reason??null};
    })
  }));
  return {work:sheets[0].work,editions:sheets.map(sheet=>({edition:sheet.edition,title:sheet.title,
    digest:sheet.digest,cast:sheet.cast,duration:sheet.duration})),comparisons,notes};
}
