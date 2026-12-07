import test from 'node:test';
import assert from 'node:assert/strict';
import type {Scene,Work} from '../src/model.js';
import {cue,fixture,texts} from './fixture.js';
import {assignments,prepare,reviewed,holdQueue} from '../src/review/desk.js';
import {tips,tipsDiff,tipsHistory} from '../src/edition/tips.js';
import {broadcast} from '../src/edition/broadcast.js';
import {Fault} from '../src/value.js';

// 只含戏剧字幕的小样：两句台词按叙事先后排列，第二句可被裁成只剩前半句。
function workOf():Work{
  const work=fixture();
  const scenes:Scene[]=[
    {id:'run',title:'夜渡',style:'drama',anchorYear:820,cues:[
      cue('said','青曦元年，阮岑出任校历使，取出青纹筹。',500,'narrator'),
      cue('later','阮岑在榆渡使用青纹筹。',2000,'narrator')
    ]},
    {id:'doc',title:'史料说明',style:'explanation',anchorYear:820,cues:[
      {id:'record',text:texts.office,at:100,ends:1300,form:'note',speaker:null},
      cue('note',texts.object,1500)
    ]}
  ];
  work.scenes=scenes;
  return work;
}
function stage():ReturnType<typeof prepare>{
  return prepare(workOf());
}

function sign(desk:ReturnType<typeof prepare>){
  const records=assignments(desk).filter(row=>row.stage==='needs-research').flatMap(row=>[
    {assertion:row.check.assertion.id,role:'researcher' as const,reviewer:'first',
      disposition:'approve' as const,fingerprint:row.evidence,note:'核对甲叶'},
    {assertion:row.check.assertion.id,role:'advisor' as const,reviewer:'second',
      disposition:'approve' as const,fingerprint:row.evidence,note:'可以引用'}
  ]);
  return reviewed(desk,records);
}
const claimOf=(desk:ReturnType<typeof prepare>,scene:string,cueId:string)=>{
  const row=assignments(desk).find(v=>v.check.assertion.scene===scene&&v.check.assertion.cue===cueId);
  return row!.check.assertion.id;
};
const slot=(id:string,from:number,through:number,start:number)=>({id,scene:'run',from,through,start});

test('说明按原话所指的事实确认范围，裁掉关键字只把这一处列为不完整',()=>{
  const desk=sign(stage());
  const claim=claimOf(desk,'doc','note');
  const plan={id:'one',title:'横屏初版',slots:[slot('whole',100,3200,0)],notes:[
    {id:'rod-tip',claim,scene:'run',cue:'later',term:{start:7,end:10,quote:'青纹筹'}},
    {id:'office-tip',claim:claimOf(desk,'doc','record'),scene:'run',cue:'said',
      term:{start:9,end:12,quote:'校历使'}}]};
  const sheet=tips(desk,plan);
  const note=sheet.notes.find(row=>row.id==='rod-tip')!;
  assert.equal(note.status,'published');
  assert.deepEqual(note.occurrences.map(row=>[row.order,row.slot,row.source]),[[2,'whole',[2000,3200]]]);
  assert.deepEqual(note.citation.map(row=>[row.edition,row.span.quote]),[['copy-one','造历时出青纹筹']]);
  // 导出可回到原字幕时间与准确的文献引文。
  assert.deepEqual(note.explanation,{scene:'doc',cue:'note',time:[1500,2700],text:'青曦元年，阮岑使用青纹筹'});
  assert.deepEqual(note.occurrences[0].captionTime,[2000,3200]);

  // 只裁掉句尾的关键词：提示变为不完整，并给出实际播放的那一次与起止。
  const clipped={...plan,id:'two',notes:plan.notes,slots:[slot('short',500,2300,0)]};
  const second=tips(desk,clipped).notes;
  const cut=second.find(row=>row.id==='rod-tip')!;
  assert.equal(cut.status,'incomplete');
  assert.equal(cut.occurrences[0].cut,true);
  assert.deepEqual(cut.occurrences[0].source,[2000,2300]);
  assert.deepEqual(cut.occurrences[0].captionTime,[2000,3200]);
  // 裁剪没有跨过另一条提示的关键用词，那一处仍可正常使用。
  assert.equal(second.find(row=>row.id==='office-tip')!.status,'published');
});

test('片段调换与同段重用分别记下播放序号和新的起止',()=>{
  const desk=sign(stage());
  const claim=claimOf(desk,'doc','note');
  const plan={id:'two',title:'竖屏重排',slots:[
    slot('late',2000,3200,0),slot('early',100,1900,2000),slot('again',100,1900,4000)
  ],notes:[{id:'rod-tip',claim,scene:'run',cue:'later',term:{start:7,end:10,quote:'青纹筹'}}]};
  const before=tips(desk,{...plan,id:'one',slots:[slot('whole',100,3200,0)]});
  const after=tips(desk,plan);
  assert.deepEqual(after.notes[0].occurrences.map(row=>[row.order,row.slot,row.time]),
    [[1,'late',[0,1200]]]);
  const delta=tipsDiff(desk,{...plan,id:'one',slots:[slot('whole',100,3200,0)]},desk,plan);
  assert.equal(delta.notes[0].state,'moved');
  assert.equal(delta.notes[0].moved,true);

  const doubled=tips(desk,{...plan,id:'three',slots:[plan.slots[0],slot('copy',2000,3200,2000)]});
  assert.deepEqual(doubled.notes[0]?.occurrences.map(row=>[row.order,row.slot,row.time]),
    [[1,'late',[0,1200]],[2,'copy',[2000,3200]]]);
  const grown=tipsDiff(desk,plan,desk,{...plan,id:'four',slots:[plan.slots[0],slot('copy',2000,3200,2000)]});
  const entry=grown.notes[0];
  assert.ok(entry);
  const changes:Array<Record<string,unknown>>=Array.isArray(entry.changes)?entry.changes:[];
  assert.equal(changes[0]?.kind,'occurrence-added');
});

test('说明被暂扣后其提示一并暂扣，剧中表演字幕照常播出',()=>{
  const desk=sign(stage());
  const claim=claimOf(desk,'doc','note');
  const plan={id:'five',title:'重核',slots:[slot('whole',100,3200,0)],notes:[
    {id:'rod-tip',claim,scene:'run',cue:'later',term:{start:7,end:10,quote:'青纹筹'}}]};
  assert.equal(tips(desk,plan).notes[0].status,'published');
  const held=reviewed(desk,[],[{id:'suspend',claim,reviewer:'third',disposition:'hold',note:'图版待重核'}]);
  const queue=holdQueue(held,{});
  assert.deepEqual(queue.entries.map(row=>[row.scene,row.cue,row.records[0].reviewer]),[['doc','note','third']]);
  const sheet=tips(held,plan);
  assert.equal(sheet.notes[0].status,'withheld');
  assert.deepEqual(sheet.withheld.map(row=>[row.id,row.reason]),[['rod-tip','claim-held']]);
  assert.deepEqual(sheet.notes[0].occurrences,[]);
  assert.equal(broadcast(held,{id:'drama-only',title:'表演',slots:[slot('whole',100,3200,0)]}).sections[0].rows.length,2);
  const released=reviewed(held,[],[{id:'suspend',claim,reviewer:'third',disposition:'release',note:'图版已换'}]);
  assert.equal(tips(released,plan).notes[0].status,'published');
});

test('同一句台词说成未到访或换成别处字幕名都不能沿用旧提示',()=>{
  const desk=sign(stage());
  const claim=claimOf(desk,'doc','note');
  const plan={id:'six',title:'同句',slots:[slot('whole',100,3200,0)],notes:[
    {id:'rod-tip',claim,scene:'run',cue:'later',term:{start:7,end:10,quote:'青纹筹'}}]};
  const changed=workOf();
  changed.scenes[0].cues[1].text='阮岑在榆渡未使用青纹筹。';
  const odd=prepare(changed);
  const negation={...plan,notes:[{...plan.notes[0],term:{start:8,end:11,quote:'青纹筹'}}]};
  const denied=tips(odd,negation);
  assert.equal(denied.notes[0]?.status,'invalid');
  assert.deepEqual(denied.invalid.map(row=>[row.id,row.reason,row.difference]),[['rod-tip','fact-mismatch','肯定与否定']]);
  // 仅字幕名相同并不构成证据：同一事实放在另一个场景下也不得搬用。
  const officeNote={id:'office-tip',claim:claimOf(desk,'doc','record'),scene:'run',cue:'said',
    term:{start:9,end:12,quote:'校历使'}};
  const other={...plan,notes:[{...plan.notes[0],cue:'said',term:{start:9,end:12,quote:'校历使'}}]};
  const misplaced=tips(desk,other);
  assert.equal(misplaced.notes[0]?.status,'invalid');
  assert.equal(misplaced.invalid.length,1);
  const absent={...plan,notes:[{...officeNote,cue:'missing'}]};
  assert.throws(()=>tips(desk,absent),(e:Fault)=>e.code==='tip-cue');
});

test('只重录后半句时，用同一场景内唯一主语的接续关系确认提示范围',()=>{
  const work=workOf();
  work.scenes[0].cues=[cue('head','阮岑抵达榆渡。',500,'narrator'),
    cue('tail','随后携带青纹筹。',2000,'narrator')];
  const desk=sign(prepare(work));
  const claim=claimOf(desk,'doc','note');
  const plan={id:'recut',title:'只重录后句',slots:[slot('whole',100,3200,0)],notes:[
    {id:'rod-tip',claim,scene:'run',cue:'tail',term:{start:4,end:7,quote:'青纹筹'}}]};
  assert.equal(tips(desk,plan).notes[0]?.status,'published');
  // 场景里出现两个人名时无法确定接续者，应当拒绝而不是挑一个。
  const crowded=workOf();
  crowded.scenes[0].cues=[
    {id:'head',text:'阮岑与阮峤抵达榆渡。',at:500,ends:1700,form:'narrator',speaker:null},
    cue('tail','随后携带青纹筹。',2000,'narrator')];
  assert.throws(()=>tips(sign(prepare(crowded)),{...plan,id:'crowded'}),(e:Fault)=>e.code==='tip-anchor');
});

test('两个片段同时出现调换、重用、剪掉关键字和暂扣时逐项标注',()=>{
  const desk=sign(stage());
  const rodClaim=claimOf(desk,'doc','note');
  const officeClaim=claimOf(desk,'doc','record');
  // 两个片段：后句先播且被剪掉关键词，前句完整并重播一次。
  const plan={id:'mixed',title:'组合版',slots:[
    slot('tail',2000,2300,0),slot('head',100,1900,1400),slot('head-again',100,1900,3400)
  ],notes:[
    {id:'rod-tip',claim:rodClaim,scene:'run',cue:'later',term:{start:7,end:10,quote:'青纹筹'}},
    {id:'office-tip',claim:officeClaim,scene:'run',cue:'said',term:{start:9,end:12,quote:'校历使'}}
  ]};
  const heldDesk=reviewed(desk,[],[{id:'suspend-office',claim:officeClaim,reviewer:'archivist',
    disposition:'hold',note:'任职表待校'}]);
  const sheet=tips(heldDesk,plan);
  const rod=sheet.notes.find(row=>row.id==='rod-tip')!;
  const office=sheet.notes.find(row=>row.id==='office-tip')!;
  assert.equal(rod.status,'incomplete');
  assert.deepEqual(rod.occurrences.map(row=>[row.order,row.slot,row.source]),[[1,'tail',[2000,2300]]]);
  assert.equal(office.status,'withheld');
  assert.deepEqual(sheet.withheld.map(row=>[row.id,row.reason]),[['office-tip','claim-held']]);
  // 暂扣只影响引用该说明的提示，另一条不完整的提示仍按播放位置列出。
  assert.deepEqual(sheet.withheld.map(row=>row.id),['office-tip']);
  const before=tips(desk,{...plan,id:'mixed-before',slots:[slot('head',100,3200,0)],notes:plan.notes});
  const compare=tipsDiff(desk,{...plan,id:'mixed-before',slots:[slot('head',100,3200,0)],notes:plan.notes},heldDesk,plan);
  const entry=compare.notes.find(row=>row.id==='office-tip')!;
  assert.equal(entry.state,'withheld');
  assert.equal(before.notes.find(row=>row.id==='office-tip')!.status,'published');
});

test('一份多版计划逐项比较旧版与两个新版提示的移动、取消与史料变化',()=>{
  const desk=sign(stage());
  const claim=claimOf(desk,'doc','note');
  const base={id:'old',title:'旧版',slots:[slot('whole',100,3200,0)],notes:[
    {id:'rod-tip',claim,scene:'run',cue:'later',term:{start:7,end:10,quote:'青纹筹'}}]};
  const reordered={id:'new-one',title:'新版一',slots:[slot('late',2000,3200,0),slot('early',100,1900,2000)],
    notes:base.notes};
  const clipped={id:'new-two',title:'新版二',slots:[slot('cut',2000,2600,0)],notes:base.notes};
  const history=tipsHistory({editions:[{desk,plan:base},{desk,plan:reordered},{desk,plan:clipped}]});
  assert.deepEqual(history.editions.map(row=>row.edition),['old','new-one','new-two']);
  const note=history.notes[0];
  assert.deepEqual(note.states.map(row=>row.status),['published','published','incomplete']);
  assert.deepEqual(note.changes.map(row=>row.state),['moved','incomplete']);
  assert.deepEqual(note.changes.map(row=>row.reason),['timing-shift','term-cut']);
  // 史料版本变动在同一份计划里体现为引文摘要变化。
  const revised=workOf();
  revised.sources[0].text=revised.sources[0].text+'。';
  revised.sources[0].edition='copy-two';
  const newer=sign(prepare(revised));
  const moved=tipsDiff(desk,base,newer,clipped);
  const changed=moved.notes[0];
  assert.ok(changed);
  const list:Array<Record<string,unknown>>=Array.isArray(changed.changes)?changed.changes:[];
  assert.equal(list.some(row=>row.kind==='citation-changed'),true);
});

test('重新断句后的同一原话仍按原事实核对，陌生主语不借用旧提示',()=>{
  const desk=sign(stage());
  const claim=claimOf(desk,'doc','record');
  const plan={id:'split',title:'重新断句',slots:[slot('whole',100,3200,0)],notes:[
    {id:'office-tip',claim,scene:'run',cue:'said',term:{start:9,end:12,quote:'校历使'}}]};
  // 重新断句只改动停顿符号；主语与关键用词不变，提示仍按同一条事实生效。
  const resegmented=workOf();
  resegmented.scenes[0].cues[0].text='青曦元年，阮岑出任校历使。取出青纹筹。';
  const other=sign(prepare(resegmented));
  const shifted={...plan,notes:[{...plan.notes[0],term:{start:9,end:12,quote:'校历使'}}]};
  assert.equal(tips(other,shifted).notes[0]?.status,'published');
  // 另一个人名占用同一段文字时，不能沿用原人物的核对结果。
  const replaced=workOf();
  replaced.scenes[0].cues[0].text='青曦元年，阮峤出任校历使，取出青纹筹。';
  const odd=sign(prepare(replaced));
  const denied=tips(odd,{...plan,notes:[{...plan.notes[0],term:{start:9,end:12,quote:'校历使'}}]});
  assert.equal(denied.notes[0]?.status,'invalid');
});

test('裁剪后的播出片段仍可导出回到原字幕时间',()=>{
  const desk=sign(stage());
  const plan={id:'seven',title:'裁剪',slots:[slot('split',500,2400,0)]};
  const cut=broadcast(desk,plan);
  const row=cut.sections[0].rows[1];
  assert.deepEqual([row.played,row.at,row.sourceAt],[ [2000,2400] ,1500,2000]);
  assert.equal(row.partial,true);
});
