// Regression tests for the FORM OWS Zapp BLE transport and wire protocol.
'use strict';
const fs = require('fs');
const path = require('path');
const DIR = __dirname;
const SVC_LE = [6,12,59,171,168,167,3,152,129,77,137,133,3,0,1,0];

let fails = 0;
function eq(name, got, want){
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w){ console.error('FAIL ' + name + '\n  got  ' + g + '\n  want ' + w); fails++; }
  else console.log('ok   ' + name);
}
function ok(name, value){ eq(name, !!value, true); }
function near(name, got, want){
  if (typeof got !== 'number' || Math.abs(got - want) > 1e-9){
    console.error('FAIL ' + name + '\n  got  ' + got + '\n  want ' + want); fails++;
  } else console.log('ok   ' + name);
}

function makeRuntime(options){
  options = options || {};
  const writes = [], reads = [], regs = [], notifs = [], ops = [], logs = [];
  const handlers = [];
  const faults = {connect:0, reg:0, notify:0, read:0, writeId:-1};
  let handler = null, autoAck = options.autoAck === true, storageReads = 0;
  let serialValue = Object.prototype.hasOwnProperty.call(options, 'serialNumber')
    ? options.serialNumber : 'FORMTEST001';
  const localStorage = {
    getItem(key){
      storageReads++;
      if (options.storageThrows) throw new Error('storage unreadable');
      return key === 'serialNumber' ? serialValue : null;
    },
    setSerial(value){ serialValue = value; },
    readCount(){ return storageReads; },
  };
  const appConn = {
    connect(zappId, h, filter){
      handler = h; handlers.push(h); appConn._filter = filter; ops.push({type:'connect',generation:handlers.length-1});
      if (faults.connect){ faults.connect = 0; throw new Error('connect failed'); }
      return 'CONN';
    },
    regUuid(conn, id, svc, chr){
      ops.push({type:'reg', id});
      if (faults.reg){ faults.reg = 0; throw new Error('register failed'); }
      regs.push({id, svc, chr});
    },
    enaCharNotf(conn, id){
      ops.push({type:'notify', id});
      if (faults.notify){ faults.notify = 0; throw new Error('notify failed'); }
      notifs.push(id);
    },
    writeChar(conn, id, bytes){
      if (bytes.length > 20) throw new Error('writeChar >20 bytes on id ' + id);
      ops.push({type:'write', id});
      if (faults.writeId === id){ faults.writeId = -1; throw new Error('write failed'); }
      writes.push({id, bytes:bytes.slice()});
      if (autoAck && handler) handler(id, 104, null);
    },
    readChar(conn, id){
      ops.push({type:'read', id});
      if (faults.read){ faults.read = 0; throw new Error('read failed'); }
      reads.push(id);
    },
  };
  function systemEvent(message){ logs.push(message); }
  const enabledZappId = 'zzform01';
  function evalFile(p){
    const src = fs.readFileSync(p.replace('{file_path}', DIR), 'utf8').trim();
    return new Function('appConn','enabledZappId','return (' + src + ');')(appConn, enabledZappId);
  }
  const mainSrc = fs.readFileSync(path.join(DIR, 'main.js'), 'utf8');
  const expose = [
    'return {evaluate:evaluate,onLoad:onLoad,onExerciseStart:onExerciseStart,',
    'onExercisePause:onExercisePause,onExerciseContinue:onExerciseContinue,',
    'onExerciseEnd:onExerciseEnd,getUserInterface:getUserInterface,_:{',
    'snapshot:function(){return {state:typeof state==="undefined"?null:state,',
    'failures:typeof failureCount==="undefined"?null:failureCount,',
    'registered:typeof registered==="undefined"?null:registered,regCount:typeof regCount==="undefined"?null:regCount,',
    'keysRaw:typeof requestedKeysRaw==="undefined"?null:requestedKeysRaw.slice(),',
    'keysTx:typeof requestedKeysTx==="undefined"?null:requestedKeysTx.slice(),',
    'keysKnown:typeof keysKnown==="undefined"?null:keysKnown,readPending:typeof readPending==="undefined"?null:readPending,',
    'writing:typeof writing==="undefined"?null:writing,queueLength:typeof wq==="undefined"?null:wq.length,',
    'writePurpose:typeof writePurpose==="undefined"?null:writePurpose,prevUnits:typeof prevUnits==="undefined"?null:prevUnits,',
    'activeWriteId:typeof activeWriteId==="undefined"?null:activeWriteId,',
    'generation:typeof activeGeneration==="undefined"?null:activeGeneration,',
    'connectInFlight:typeof connectInFlight==="undefined"?null:connectInFlight,',
    'evaluationCycle:typeof evaluationCycle==="undefined"?null:evaluationCycle,',
    'waitUntil:typeof waitUntil==="undefined"?null:waitUntil,autoWaitUntil:typeof autoWaitUntil==="undefined"?null:autoWaitUntil,',
    'connectRetryStep:typeof connectRetryStep==="undefined"?null:connectRetryStep,',
    'configRetryCount:typeof configRetryCount==="undefined"?null:configRetryCount,',
    'activeOp:typeof activeOp==="undefined"?null:activeOp,activeOpSlot:typeof activeOpSlot==="undefined"?null:activeOpSlot,',
    'recoveryEpoch:typeof recoveryEpoch==="undefined"?null:recoveryEpoch,',
    'actState:typeof actState==="undefined"?null:actState,latchedMs:typeof latchedMs==="undefined"?null:latchedMs,',
    'priority:typeof priorityFrame==="undefined"||!priorityFrame?null:priorityFrame.slice(),',
    'pace15:typeof pace15Speed==="undefined"?null:pace15Speed,pace60:typeof pace60Speed==="undefined"?null:pace60Speed,',
    'paceCount:typeof paceSampleCount==="undefined"?null:paceSampleCount};},',
    'metricEntry:typeof metricEntry==="function"?metricEntry:function(){return undefined;},',
    'buildMetricPackets:typeof buildMetricPackets==="function"?buildMetricPackets:function(){return undefined;}',
    '}};'
  ].join('\n');
  const api = new Function('appConn','evalFile','systemEvent','enabledZappId','localStorage', mainSrc + '\n' + expose)
    (appConn, evalFile, systemEvent, enabledZappId, localStorage);
  return {
    api, appConn, localStorage, writes, reads, regs, notifs, ops, logs, faults, handlers, out:{},
    emit(ch, ev, data){ if (handler) handler(ch, ev, data); },
    emitFrom(generation, ch, ev, data){ if (handlers[generation]) handlers[generation](ch, ev, data); },
    setAutoAck(value){ autoAck = value; },
    autoAckEnabled(){ return autoAck; },
  };
}

const input = overrides => Object.assign({UnitsMode:0,HR:0,Speed:0,Distance:0,Duration:0}, overrides || {});
const u32val = b => (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
const opView = ops => ops.map(o => o.type + (o.id === undefined ? '' : ':' + o.id));

function bringToSetup(r){
  r.api.onLoad({}, r.out);
  r.api.evaluate(input(), r.out);
  r.emit('-', 100, null);
  for (let i = 0; i < 6; i++){ r.api.evaluate(input(), r.out); r.emit(i, 107, null); }
  r.api.evaluate(input(), r.out);
  r.emit(2, 109, null);
}
function completeSetup(r, response){
  if (r.api._.snapshot().state === 14){
    r.api.evaluate(input(), r.out); r.emit(0, 104, null);
  }
  r.api.evaluate(input(), r.out); r.emit(5, 104, null);
  r.api.evaluate(input(), r.out); r.emit(1, 104, null);
  r.api.evaluate(input(), r.out);
  if (response === 'FAIL') r.emit(2, 103, null);
  else if (response !== undefined) r.emit(2, 102, response);
  r.api.evaluate(input(), r.out);
}
function cycles(r, count, value){
  for (let i = 0; i < count; i++) r.api.evaluate(value || input(), r.out);
}
function ackAll(r, firstEvent, value){
  let guard = 0, eventId = firstEvent || 104;
  while (guard++ < 200){
    const s = r.api._.snapshot();
    if (!s.writing && !s.queueLength && !s.priority) break;
    if (s.writing){
      const last = r.writes[r.writes.length - 1];
      r.emit(last ? last.id : '-', eventId, null);
      eventId = 104;
    } else r.api.evaluate(value || input(), r.out);
  }
  if (guard >= 200){ console.error('FAIL queue drain guard'); fails++; }
}
function startReady(r, keys){
  bringToSetup(r); completeSetup(r, keys);
  r.api.onExerciseStart(); r.api.evaluate(input(), r.out);
  if (r.autoAckEnabled()) ackAll(r);
}

const manifest = JSON.parse(fs.readFileSync(path.join(DIR, 'manifest.json'), 'utf8'));
const data = JSON.parse(fs.readFileSync(path.join(DIR, 'data.json'), 'utf8'));
eq('manifest outputs exactly con and rdy', manifest.out.map(o => o.name), ['con','rdy']);
eq('manifest outputs are unlogged', manifest.out.map(o => o.log === true), [false,false]);
eq('manifest serial setting exact', manifest.settings, [{
  shownName:'FORM goggles serial number', path:'serialNumber', type:'string', maxLength:13,
  mandatory:'Copy the serial number exactly as shown in the FORM app. An incorrect serial number prevents watch-to-goggles pairing.'
}]);
eq('data serial default is empty', data, {serialNumber:''});
eq('template supports settings-capable displays only', manifest.template,
  [{name:'t.html',displays:['n','o','q']}]);
const source = fs.readFileSync(path.join(DIR, 'main.js'), 'utf8');
ok('release DEBUG defaults to zero', /var\s+DEBUG\s*=\s*0\s*;/.test(source));
ok('Watch Metrics comment states little-endian', /Watch Metrics[^\n]*little-endian/i.test(source));
eq('native output object is never retained', /\blastOutput\b/.test(source), false);

{
  const r = makeRuntime(); r.api.onLoad({}, r.out); r.api.evaluate(input(), r.out);
  eq('synthetic serial exact UTF-8 filter', r.appConn._filter,
    [255,125,6,70,79,82,77,84,69,83,84,48,48,49]);
  eq('serial setting read once', r.localStorage.readCount(), 1);
}
{
  const serial = 'aBé😀';
  const r = makeRuntime({serialNumber:serial}); r.api.onLoad({}, r.out); r.api.evaluate(input(), r.out);
  eq('UTF-8 conversion preserves case and characters', r.appConn._filter,
    [255,125,6,97,66,195,169,240,159,152,128]);
}
{
  const r = makeRuntime({serialNumber:'123456789😀'}); r.api.onLoad({}, r.out); r.api.evaluate(input(), r.out);
  eq('13-byte serial creates 16-byte filter', r.appConn._filter.length, 16);
}
for (const invalid of [
  {name:'empty', options:{serialNumber:''}},
  {name:'missing', options:{serialNumber:null}},
  {name:'unreadable', options:{storageThrows:true}},
  {name:'14-byte', options:{serialNumber:'1234567890😀'}},
]){
  const r = makeRuntime(invalid.options); r.api.onLoad({}, r.out);
  eq(invalid.name + ' serial enters ST_CONFIG_FAULT', r.api._.snapshot().state, 8);
  eq(invalid.name + ' serial keeps outputs zero', [r.out.con,r.out.rdy], [0,0]);
  eq(invalid.name + ' serial does not count BLE failure', r.api._.snapshot().failures, 0);
  eq(invalid.name + ' serial logs once', r.logs, ['FORM FAIL configuration serialNumber']);
  r.api.evaluate(input(),r.out); r.api.onExerciseStart(); r.api.evaluate(input(),r.out);
  eq(invalid.name + ' serial performs zero BLE operations', r.ops, []);
}
{
  const r = makeRuntime({serialNumber:'FIRST'}); r.api.onLoad({},r.out); r.api.evaluate(input(),r.out);
  const first = r.appConn._filter.slice();
  r.localStorage.setSerial('SECOND');
  r.emit('-',112,null); r.api.evaluate(input(),r.out);
  eq('reconnect retains original filter', r.appConn._filter, first);
  eq('reconnect does not reread setting', r.localStorage.readCount(), 1);
  r.api.onLoad({},r.out); r.api.evaluate(input(),r.out);
  eq('new onLoad reads changed setting', r.appConn._filter,
    [255,125,6,83,69,67,79,78,68]);
  eq('new onLoad performs one new read', r.localStorage.readCount(), 2);
}
{
  const src = fs.readFileSync(path.join(DIR, 'ext1.js'), 'utf8').trim();
  let supplied, captured;
  const fn = new Function('appConn','enabledZappId','return (' + src + ');')({
    connect(zappId, handler, filter){ captured = filter; return 'CONN'; }
  }, 'zzform01');
  supplied = [255,125,6,1,2,3]; fn(function(){}, supplied);
  ok('ext1 passes supplied filter unchanged', captured === supplied);
}

{
  const r = makeRuntime(); bringToSetup(r);
  let mark = r.ops.length; r.api.evaluate(input(), r.out);
  eq('setup first operation is only units id5', opView(r.ops.slice(mark)), ['write:5']);
  mark = r.ops.length; r.api.evaluate(input(), r.out);
  eq('setup waits for units completion', opView(r.ops.slice(mark)), []);
  r.emit(5,104,null); mark = r.ops.length; r.api.evaluate(input(), r.out);
  eq('GPS starts after units completion', opView(r.ops.slice(mark)), ['write:1']);
  r.emit(1,104,null); mark = r.ops.length; r.api.evaluate(input(), r.out);
  eq('keys read starts after GPS completion', opView(r.ops.slice(mark)), ['read:2']);
  eq('keys read marks readPending', r.api._.snapshot().readPending, 1);
  r.emit(2,103,null);
  eq('read failure clears readPending', r.api._.snapshot().readPending, 0);
}
{
  const r = makeRuntime(); r.api.onLoad({},r.out); r.api.evaluate(input(),r.out);
  r.emit('-',100,null); r.api.evaluate(input(),r.out);
  eq('event 100 publishes connected on next evaluate', r.out.con, 1);
}
{
  const r = makeRuntime(); bringToSetup(r);
  r.api.evaluate(input(), r.out); r.emit(5,105,null);
  eq('failed setup units remain invalid', r.api._.snapshot().prevUnits, -1);
  r.api.evaluate(input(), r.out);
  eq('units failure advances to GPS', r.ops[r.ops.length-1], {type:'write',id:1});
  r.emit(1,105,null); r.api.evaluate(input(), r.out);
  eq('GPS failure advances to keys read', r.ops[r.ops.length-1], {type:'read',id:2});
}
{
  const r = makeRuntime(); r.api.onLoad({}, r.out); r.faults.connect = 1;
  r.api.evaluate(input(), r.out);
  eq('connect exception counts once', r.api._.snapshot().failures, 1);
  eq('connect exception enters two-cycle backoff', r.api._.snapshot().state, 11);
  cycles(r,1);
  eq('connect exception makes no early retry', r.ops.filter(op=>op.type==='connect').length, 1);
  cycles(r,1);
  eq('connect exception retries after two cycles', r.ops.filter(op=>op.type==='connect').length, 2);
}
{
  const r = makeRuntime(); bringToSetup(r); r.faults.writeId = 5;
  r.api.evaluate(input(), r.out);
  eq('setup write exception advances to GPS', r.api._.snapshot().state, 4);
  eq('setup write exception does not commit units', r.api._.snapshot().prevUnits, -1);
}
{
  const r = makeRuntime(); r.api.onLoad({},r.out); r.api.evaluate(input(),r.out); r.emit('-',100,null);
  r.faults.reg = 1; r.api.evaluate(input(),r.out);
  eq('registration exception schedules one config retry', r.api._.snapshot().configRetryCount, 1);
  eq('registration exception clears progress', [r.api._.snapshot().registered,r.api._.snapshot().regCount], [0,0]);
  cycles(r,1);
  eq('registration exception has no early native retry', r.ops.filter(op=>op.type==='reg').length, 1);
  cycles(r,1);
  eq('registration exception retries the same slot', opView(r.ops.slice(-1)), ['reg:0']);
  eq('registration exception makes no connection call', r.ops.filter(op=>op.type==='connect').length, 1);
}
{
  const r = makeRuntime(); r.api.onLoad({},r.out); r.api.evaluate(input(),r.out); r.emit('-',100,null);
  for(let i=0;i<6;i++){ r.api.evaluate(input(),r.out); r.emit(i,107,null); }
  r.faults.notify = 1; r.api.evaluate(input(),r.out);
  eq('notification exception schedules one config retry', r.api._.snapshot().configRetryCount, 1);
  eq('notification exception preserves registrations', r.api._.snapshot().registered, 1);
  cycles(r,2);
  eq('notification exception retries notification only', opView(r.ops.slice(-1)), ['notify:2']);
  eq('notification exception makes no connection call', r.ops.filter(op=>op.type==='connect').length, 1);
}
{
  const r = makeRuntime(); bringToSetup(r);
  r.api.evaluate(input(),r.out); r.emit(5,104,null);
  r.api.evaluate(input(),r.out); r.emit(1,104,null);
  r.faults.read = 1; r.api.evaluate(input(),r.out);
  eq('read exception clears readPending', r.api._.snapshot().readPending, 0);
  r.api.evaluate(input(),r.out);
  eq('read exception leaves initial readiness false', r.out.rdy, 0);
  for(let i=0;i<10;i++) r.api.evaluate(input(),r.out);
  eq('read exception has no timed retry', r.ops.filter(op=>op.type==='read').length, 1);
}

{
  const r = makeRuntime(); bringToSetup(r); completeSetup(r, undefined);
  eq('initial unresolved read signals con=1 rdy=0', [r.out.con,r.out.rdy], [1,0]);
  const mark = r.writes.length;
  r.api.onExerciseStart(); r.api.evaluate(input({UnitsMode:1,HR:140,Distance:10,Duration:1}), r.out); ackAll(r);
  const ids = r.writes.slice(mark).map(w => w.id);
  eq('start while armed writes Activity State first', r.writes[mark], {id:0,bytes:[2,0,0,0,0]});
  ok('not-ready stream sends state timer GPS and units', [0,1,4,5].every(id => ids.includes(id)));
  eq('not-ready stream sends no Watch Metrics', ids.includes(3), false);
}
{
  const r = makeRuntime({autoAck:true}); startReady(r, [0x24,0,0]);
  eq('pace-only request sets rdy=1', r.out.rdy, 1);
  r.api.evaluate(input({Distance:0,Duration:0}), r.out);
  r.api.evaluate(input({Distance:2,Duration:1}), r.out);
  const wm = r.writes.filter(w => w.id === 3);
  ok('pace-only emits Watch Metrics', wm.length > 0);
  eq('pace-only emits only 0x24', wm.every(w => w.bytes[0] === 0x24), true);
}
for (const empty of [[],[0,0,0]]){
  const r = makeRuntime({autoAck:true}); startReady(r, empty);
  const reads = r.reads.length;
  r.api.evaluate(input({Distance:2,Duration:1}), r.out);
  eq('empty success is ready ' + empty.length, r.out.rdy, 1);
  eq('empty success has no tx keys ' + empty.length, r.api._.snapshot().keysTx, []);
  eq('empty success emits no metrics ' + empty.length, r.writes.filter(w => w.id === 3).length, 0);
  for (let i=0;i<10;i++) r.api.evaluate(input({Duration:i+2}), r.out);
  eq('empty success has no timed read ' + empty.length, r.reads.length, reads);
}
{
  const r = makeRuntime({autoAck:true}); bringToSetup(r); completeSetup(r, 'FAIL');
  eq('initial read failure leaves rdy=0', r.out.rdy, 0);
  r.api.onExerciseStart(); r.api.evaluate(input(), r.out);
  for (let i=0;i<20;i++) r.api.evaluate(input({Duration:i+1}), r.out);
  eq('read failure emits no defaults', r.writes.filter(w => w.id === 3).length, 0);
  eq('read failure has no timed retry', r.reads.length, 1);
}
{
  const r = makeRuntime({autoAck:true}); startReady(r, [0x24]);
  r.emit('-',101,null); r.api.evaluate(input(), r.out);
  r.emit('-',100,null); r.api.evaluate(input(), r.out); r.emit(2,109,null);
  completeSetup(r, 'FAIL');
  eq('failed reconnect refresh retains keys', r.api._.snapshot().keysTx, [0x24]);
  eq('failed reconnect refresh restores rdy=1', r.out.rdy, 1);
}
{
  const r = makeRuntime({autoAck:true}); startReady(r, [0x0a]);
  r.emit(2,106,[0x99,0x24,0x24,0,0x04,0x0a]);
  eq('notification preserves raw order and duplicates', r.api._.snapshot().keysRaw, [0x99,0x24,0x24,0x04,0x0a]);
  eq('notification filters supported tx keys', r.api._.snapshot().keysTx, [0x24,0x24,0x0a]);
}
{
  const r = makeRuntime({autoAck:true}); startReady(r, [0x04,0x19,0x1a,0x1d,0x23,0x99,0x0a]);
  const mark = r.writes.length;
  const value=input({Distance:12,Duration:1});
  r.api.evaluate(value, r.out); ackAll(r,undefined,value);
  eq('unsupported keys emit no placeholders', r.writes.slice(mark).filter(w => w.id===3).map(w => w.bytes[0]), [0x0a]);
  eq('unsupported metric entry is undefined', r.api._.metricEntry(0x99,100,1,1000), undefined);
}

{
  const r = makeRuntime(); r.api.onLoad({}, r.out);
  const packets = r.api._.buildMetricPackets([0x0a,0x0b,0x18,0x1a,0x24],142,12,1000);
  eq('mixed 15+3+5 entries produce [18,5]', packets && packets.map(p => p.length), [18,5]);
  eq('synthetic 0x1a entry remains available', r.api._.metricEntry(0x1a,142,0,0), [0x1a,142,0]);
  ok('all metric packets are 1..20 bytes', packets && packets.every(p => p.length>=1 && p.length<=20));
}

{
  const r = makeRuntime(); startReady(r, [0x24]);
  r.api.evaluate(input({Distance:0,Duration:0}), r.out);
  r.api.evaluate(input({Distance:10,Duration:5}), r.out);
  r.api.evaluate(input({Distance:20,Duration:10}), r.out);
  near('busy queue still samples pace', r.api._.snapshot().pace15, 2);
  ackAll(r); const mark = r.writes.length;
  r.api.evaluate(input({Distance:20,Duration:10}), r.out); ackAll(r);
  const pace = r.writes.slice(mark).find(w => w.id===3);
  eq('later 0x24 uses elapsed Duration', pace && u32val(pace.bytes.slice(1)), 50000);
}
{
  const r = makeRuntime({autoAck:true}); startReady(r, [0x24]);
  r.api.evaluate(input({Distance:0,Duration:0}), r.out);
  r.api.evaluate(input({Distance:2,Duration:1}), r.out);
  const count = r.api._.snapshot().paceCount, held = r.api._.snapshot().pace15;
  r.api.onExercisePause(); r.api.evaluate(input({Distance:2,Duration:1}), r.out);
  eq('pause adds no sample', r.api._.snapshot().paceCount, count);
  near('pause holds pace', r.api._.snapshot().pace15, held);
  r.api.onExerciseContinue(); r.api.evaluate(input({Distance:4,Duration:2}), r.out);
  eq('resume adds one active sample', r.api._.snapshot().paceCount, count+1);
  near('resume uses active time', r.api._.snapshot().pace15, 2);
  r.api.evaluate(input({Distance:1,Duration:0.5}), r.out);
  eq('clock or distance reset clears count', r.api._.snapshot().paceCount, 0);
  eq('clock or distance reset clears pace', r.api._.snapshot().pace15, 0);
}
{
  const r = makeRuntime({autoAck:true}); startReady(r, [0x28]);
  r.api.evaluate(input({Distance:0,Duration:0}), r.out);
  let distance=0, expected=0;
  for (let i=1;i<=61;i++){
    const speed=(i%5)+1; distance+=speed;
    r.api.evaluate(input({Distance:distance,Duration:i}), r.out);
    expected += (speed-expected)/Math.min(i,60);
    near('0x28 recursive sample '+i, r.api._.snapshot().pace60, expected);
    eq('0x28 divisor count '+i, r.api._.snapshot().paceCount, Math.min(i,60));
  }
}

{
  const r = makeRuntime(); startReady(r, []);
  ackAll(r);
  const mark = r.writes.length;
  r.api.evaluate(input({UnitsMode:1,Duration:1}), r.out);
  eq('GPS precedes timer and unit change', r.writes[mark].id, 1);
  r.emit(1,104,null); r.api.evaluate(input(),r.out);
  r.emit(4,104,null); r.api.evaluate(input(),r.out);
  eq('unit change follows GPS and timer', r.writes[r.writes.length-1].id, 5);
  r.emit(5,105,null);
  eq('failed unit write does not commit units', r.api._.snapshot().prevUnits, 0);
  const retryMark=r.writes.length; r.api.evaluate(input({UnitsMode:1,Duration:2}), r.out);
  eq('evaluate retries failed units', r.writes[retryMark].id, 5);
}
{
  const r = makeRuntime(); startReady(r, []);
  ackAll(r);
  r.faults.writeId = 5;
  r.api.evaluate(input({UnitsMode:1,Duration:1}), r.out);
  r.emit(1,104,null); r.api.evaluate(input(),r.out);
  r.emit(4,104,null); r.api.evaluate(input(),r.out);
  eq('stream unit exception does not commit units', r.api._.snapshot().prevUnits, 0);
  const mark=r.writes.length; r.api.evaluate(input({UnitsMode:1,Duration:2}), r.out);
  eq('evaluate retries stream unit exception', r.writes[mark].id, 5);
}

{
  const r=makeRuntime(); r.api.onLoad({},r.out); r.api.evaluate(input(),r.out); r.emit('-',100,null);
  r.emit('-',101,null);
  const watchdog = r.api._.snapshot().autoWaitUntil;
  r.emit('-',101,null);
  eq('duplicate 101 does not restart watchdog', r.api._.snapshot().autoWaitUntil, watchdog);
  cycles(r,9);
  eq('101 waits without a second connection call', [r.api._.snapshot().state,r.ops.filter(op=>op.type==='connect').length], [7,1]);
  cycles(r,1);
  eq('101 enters recovery hold after ten cycles', r.api._.snapshot().state, 13);
  r.emit('-',100,null); r.api.evaluate(input(),r.out);
  eq('recovery hold accepts a late 100', [r.out.con,r.api._.snapshot().state], [1,99]);
  eq('late automatic 100 still makes no connection call', r.ops.filter(op=>op.type==='connect').length, 1);
}
{
  const r=makeRuntime(); r.api.onLoad({},r.out); r.api.evaluate(input(),r.out);
  r.emit('-',112,null);
  const before = r.api._.snapshot();
  r.emitFrom(0,'-',101,null);
  eq('112 then stale 101 keeps one failure', r.api._.snapshot().failures, 1);
  eq('112 then stale 101 keeps backoff state', r.api._.snapshot().state, before.state);
  cycles(r,2);
  eq('112 schedules exactly one delayed connection', r.ops.filter(op=>op.type==='connect').length, 2);
}
{
  const r=makeRuntime(); r.api.onLoad({},r.out); r.api.evaluate(input(),r.out); r.emit('-',100,null);
  r.emit('-',101,null); r.emit('-',112,null);
  eq('101 then 112 leaves automatic wait', r.api._.snapshot().state, 11);
  cycles(r,2);
  eq('101 then 112 schedules one explicit retry', r.ops.filter(op=>op.type==='connect').length, 2);
}
{
  const r=makeRuntime(); r.api.onLoad({},r.out); r.api.evaluate(input(),r.out);
  for(let i=0;i<10;i++){
    r.emit('-',112,null);
    if (i<9) cycles(r, i===0?2:i===1?4:i===2?8:16);
  }
  eq('ten 112 failures start a new recovery epoch', [r.api._.snapshot().recoveryEpoch,r.api._.snapshot().failures], [1,0]);
  eq('ten 112 failures never enter terminal fault', r.api._.snapshot().state, 11);
  eq('recovery epoch logs once', r.logs.filter(s=>/recovery epoch=/.test(s)).length, 1);
  cycles(r,2);
  eq('new recovery epoch restarts with two-cycle delay', r.ops.filter(op=>op.type==='connect').length, 11);
}
{
  const r=makeRuntime(); r.api.onLoad({},r.out); r.api.evaluate(input(),r.out); r.emit('-',100,null);
  r.api.evaluate(input(),r.out);
  const before = JSON.stringify(r.api._.snapshot());
  r.emit(1,107,null); r.emit(1,108,null); r.emit(2,109,null); r.emit(2,110,null);
  eq('mismatched registration and notification events change no state', JSON.stringify(r.api._.snapshot()), before);
  r.emit(0,107,null);
  eq('expected registration event advances one slot', r.api._.snapshot().regCount, 1);
}
{
  const r=makeRuntime(); r.api.onLoad({},r.out); r.api.evaluate(input(),r.out); r.emit('-',100,null);
  r.api.evaluate(input(),r.out);
  const counts=[];
  r.emit(0,108,null); cycles(r,2); counts.push(r.ops.filter(op=>op.type==='reg').length); r.emit(0,108,null);
  cycles(r,4); counts.push(r.ops.filter(op=>op.type==='reg').length); r.emit(0,108,null);
  cycles(r,8); counts.push(r.ops.filter(op=>op.type==='reg').length); r.emit(0,108,null);
  eq('108 retries the same slot after 2, 4, and 8 cycles', [counts,r.ops.filter(op=>op.type==='reg').map(op=>op.id)], [[2,3,4],[0,0,0,0]]);
  eq('108 exhausts retries into recovery hold', r.api._.snapshot().state, 13);
  eq('108 makes no new connection call', r.ops.filter(op=>op.type==='connect').length, 1);
}
{
  const r=makeRuntime(); r.api.onLoad({},r.out); r.api.evaluate(input(),r.out); r.emit('-',100,null);
  for(let i=0;i<6;i++){ r.api.evaluate(input(),r.out); r.emit(i,107,null); }
  r.api.evaluate(input(),r.out);
  const counts=[];
  r.emit(2,110,null); cycles(r,2); counts.push(r.ops.filter(op=>op.type==='notify').length); r.emit(2,110,null);
  cycles(r,4); counts.push(r.ops.filter(op=>op.type==='notify').length); r.emit(2,110,null);
  cycles(r,8); counts.push(r.ops.filter(op=>op.type==='notify').length); r.emit(2,110,null);
  eq('110 retries notification after 2, 4, and 8 cycles', counts, [2,3,4]);
  eq('110 preserves registrations and then holds', [r.api._.snapshot().registered,r.api._.snapshot().state], [1,13]);
  eq('110 makes no new connection call', r.ops.filter(op=>op.type==='connect').length, 1);
}
{
  const r=makeRuntime(); r.api.onLoad({},r.out); r.api.evaluate(input(),r.out); r.emit('-',112,null); cycles(r,2);
  const before = JSON.stringify(r.api._.snapshot()), ops = r.ops.length, writes = r.writes.length;
  r.emitFrom(0,'-',100,null); r.emitFrom(0,0,107,null); r.emitFrom(0,0,104,null); r.emitFrom(0,2,109,null);
  eq('obsolete generation changes no state or counters', JSON.stringify(r.api._.snapshot()), before);
  eq('obsolete generation creates no operations or writes', [r.ops.length,r.writes.length], [ops,writes]);
}
{
  const r=makeRuntime(); r.api.onLoad({},r.out); r.api.evaluate(input(),r.out); r.emit('-',100,null);
  r.emit('-',100,null); r.api.evaluate(input(),r.out);
  eq('duplicate 100 does not restart setup', r.ops.filter(op=>op.type==='reg').length, 1);
  r.emit(0,107,null); r.emit('-',100,null);
  eq('later duplicate 100 preserves registration progress', r.api._.snapshot().regCount, 1);
}
{
  const r=makeRuntime(); r.api.onLoad({},r.out); r.api.evaluate(input(),r.out); r.emit('-',112,null); cycles(r,2); r.emit('-',100,null);
  for(let i=0;i<6;i++){ r.api.evaluate(input(),r.out); r.emit(i,107,null); }
  r.api.evaluate(input(),r.out); r.emit(2,110,null); cycles(r,2); r.emit(2,109,null);
  eq('109 resets failure and retry controls', [r.api._.snapshot().failures,r.api._.snapshot().connectRetryStep,r.api._.snapshot().configRetryCount,r.api._.snapshot().autoWaitUntil], [0,0,0,0]);
}

{
  const r=makeRuntime(); r.api.onLoad({},r.out); r.api.evaluate(input(),r.out); r.emit('-',100,null);
  r.api.onExerciseStart();
  for(let i=0;i<6;i++){ r.api.evaluate(input(),r.out); r.emit(i,107,null); }
  r.api.evaluate(input(),r.out); r.emit(2,109,null);
  const mark=r.writes.length; r.api.evaluate(input({Duration:0}),r.out);
  eq('start during setup makes the first post-109 write Activity State', r.writes[mark], {id:0,bytes:[2,0,0,0,0]});
  r.emit(0,105,null);
  eq('failed reconnect Activity State returns to setup retry', [r.api._.snapshot().state,r.api._.snapshot().priority], [14,[2,0,0,0,0]]);
  r.api.evaluate(input({Duration:0}),r.out);
  eq('evaluate retries reconnect Activity State before setup', r.writes[mark+1], {id:0,bytes:[2,0,0,0,0]});
}
{
  const r=makeRuntime({autoAck:true}); startReady(r,[]);
  r.api.evaluate(input({Duration:7.25,Distance:10}),r.out);
  let mark=r.writes.length; r.api.onExercisePause(); r.api.evaluate(input({Duration:7.25,Distance:10}),r.out);
  eq('pause priority frame latches active duration', r.writes[mark], {id:0,bytes:[3,82,28,0,0]});
  mark=r.writes.length; r.api.onExerciseContinue(); r.api.evaluate(input({Duration:7.25,Distance:10}),r.out);
  eq('resume priority frame retains transition duration', r.writes[mark], {id:0,bytes:[2,82,28,0,0]});
}
{
  const r=makeRuntime({autoAck:true}); startReady(r,[]);
  r.api.evaluate(input({Duration:12,Distance:20}),r.out);
  r.api.onExercisePause(); r.api.evaluate(input({Duration:12,Distance:20}),r.out);
  r.api.onExerciseContinue(); r.api.evaluate(input({Duration:12,Distance:20}),r.out);
  r.emit('-',101,null); r.emit('-',100,null); r.api.evaluate(input(),r.out); r.emit(2,109,null);
  const mark=r.writes.length; r.api.evaluate(input({Duration:12,Distance:20}),r.out);
  eq('active reconnect sends current Activity State first', r.writes[mark], {id:0,bytes:[2,224,46,0,0]});
}
{
  const r=makeRuntime(); bringToSetup(r); completeSetup(r,[]);
  const mark=r.writes.length;
  r.api.onExerciseStart(); r.api.evaluate(input(),r.out);
  r.emit(0,105,null);
  eq('failed Start frame remains dirty', r.api._.snapshot().priority, [2,0,0,0,0]);
  eq('failed Start callback starts no replacement write', r.writes.length, mark+1);
  r.api.evaluate(input(),r.out);
  eq('evaluate retries the failed Start frame', r.writes[mark+1], {id:0,bytes:[2,0,0,0,0]});
}
{
  const r=makeRuntime(); bringToSetup(r); completeSetup(r,[]);
  const mark=r.writes.length;
  r.faults.writeId=0; r.api.onExerciseStart(); r.api.evaluate(input(),r.out);
  eq('synchronous Start failure remains dirty', r.api._.snapshot().priority, [2,0,0,0,0]);
  eq('synchronous Start failure records no completed write', r.writes.length, mark);
  r.api.evaluate(input(),r.out);
  eq('evaluate retries a synchronous Start failure', r.writes[mark], {id:0,bytes:[2,0,0,0,0]});
}
{
  const r=makeRuntime({autoAck:true}); startReady(r,[]);
  const value=input({Duration:7.25,Distance:10});
  r.api.evaluate(value,r.out); ackAll(r,undefined,value);
  r.setAutoAck(false);
  r.api.onExercisePause(); r.api.evaluate(input({Duration:7.25,Distance:10}),r.out);
  r.api.onExerciseContinue();
  r.emit(0,105,null);
  eq('newer Resume frame supersedes failed Pause frame', r.api._.snapshot().priority, [2,82,28,0,0]);
  const mark=r.writes.length; r.api.evaluate(input({Duration:7.25,Distance:10}),r.out);
  eq('evaluate sends the latest control frame', r.writes[mark], {id:0,bytes:[2,82,28,0,0]});
}
{
  const r=makeRuntime(); startReady(r,[]); ackAll(r);
  const mark=r.writes.length; r.api.evaluate(input({Duration:1}),r.out);
  r.emit(1,105,null);
  eq('failed stream write starts no callback continuation', r.writes.length, mark+1);
  r.api.evaluate(input({Duration:1}),r.out);
  eq('evaluate retries the failed stream write', r.writes[mark+1], {id:1,bytes:[4]});
}
{
  const r=makeRuntime(); startReady(r,[]);
  const before=r.api._.snapshot();
  r.emit(1,104,null); r.emit(1,105,null);
  eq('mismatched write completions do not finish the active write', [r.api._.snapshot().writing,r.api._.snapshot().activeWriteId], [before.writing,before.activeWriteId]);
  const mark=r.writes.length;
  r.emit(0,104,null);
  eq('matching write completion starts no callback write', [r.api._.snapshot().activeWriteId,r.writes.length], [-1,mark]);
  r.api.evaluate(input(),r.out);
  eq('evaluate advances the pump after completion', r.api._.snapshot().activeWriteId, 1);
}
{
  const r=makeRuntime(); startReady(r,[]);
  const mark=r.writes.length;
  for(let i=0;i<20;i++) r.api.evaluate(input({Duration:i+1,Distance:i}),r.out);
  eq('queue pressure keeps one native write active', r.writes.length, mark);
  ok('queue pressure keeps every write at 20 bytes or less', r.writes.every(w=>w.bytes.length<=20));
  eq('queue pressure retains one active write record', [r.api._.snapshot().writing,r.api._.snapshot().activeOp], [1,3]);
}

{
  const r=makeRuntime(); startReady(r, []); r.api.evaluate(input({Duration:1}),r.out);
  const before=r.writes.length, active=r.api._.snapshot(); r.api.onExerciseEnd();
  eq('active-write stop makes one direct write', r.writes.length, before+1);
  eq('direct stop payload', r.writes[r.writes.length-1], {id:0,bytes:[5,0,0,0,0]});
  eq('direct stop does not await completion', [r.api._.snapshot().writing,r.api._.snapshot().queueLength], [active.writing,active.queueLength]);
}
{
  const r=makeRuntime(); bringToSetup(r); completeSetup(r,[]);
  r.faults.writeId=0; r.api.onExerciseEnd();
  ok('direct stop exception logs with DEBUG=0', r.logs.some(s => /FAIL.*stop/i.test(s)));
}

{
  const r=makeRuntime(); bringToSetup(r);
  eq('getUserInterface', r.api.getUserInterface(), {template:'t'});
  eq('connect serial filter', r.appConn._filter,
    [255,125,6,70,79,82,77,84,69,83,84,48,48,49]);
  eq('registered ids 0..5', r.regs.map(x=>x.id), [0,1,2,3,4,5]);
  eq('service UUID little-endian', r.regs[0].svc, SVC_LE);
  eq('id2 Requested Metrics UUID', r.regs[2].chr, [6,12,59,171,168,167,3,152,129,77,137,133,6,32,1,0]);
  eq('id3 Watch Metrics UUID', r.regs[3].chr, [6,12,59,171,168,167,3,152,129,77,137,133,7,32,1,0]);
}

if (fails){ console.error('\n'+fails+' FAILED'); process.exit(1); }
console.log('\nall passed');
