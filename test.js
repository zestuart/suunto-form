// Unit test for zzform01 (source form): loads the real main.js + ext*.js under a
// mocked appConn runtime, drives onLoad/evaluate + the BLE event handler through
// the connect->register->notify->setup->ready lifecycle, and asserts wire bytes.
// Run: node test.js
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

// ---- mock runtime ----
const writes = [], reads = [], regs = [], notifs = [];
let handler = null;
let autoAck = true;   // when true, writeChar emulates the write-done (104) event
const appConn = {
  connect(zappId, h, filter){ handler = h; appConn._filter = filter; return 'CONN'; },
  regUuid(conn, id, svc, chr){ regs.push({id, svc, chr}); },
  enaCharNotf(conn, id){ notifs.push(id); },
  writeChar(conn, id, bytes){
    if (bytes.length > 20) throw new Error('writeChar >20 bytes on id ' + id);
    writes.push({id, bytes: bytes.slice()});
    // emulate the firmware write-done event (104) so the one-in-flight pump drains
    if (autoAck && handler) handler(id, 104, null);
  },
  readChar(conn, id){ reads.push(id); },
};
function systemEvent(){}
const enabledZappId = 'zzform01';
function evalFile(p){
  const src = fs.readFileSync(p.replace('{file_path}', DIR), 'utf8').trim();
  return new Function('appConn','enabledZappId','return (' + src + ');')(appConn, enabledZappId);
}

const mainSrc = fs.readFileSync(path.join(DIR, 'main.js'), 'utf8');
const api = new Function('appConn','evalFile','systemEvent','enabledZappId',
  mainSrc + '\nreturn {evaluate, onLoad, onExerciseStart, onExercisePause, onExerciseContinue, onExerciseEnd, getUserInterface};')
  (appConn, evalFile, systemEvent, enabledZappId);

const clear = () => { writes.length = 0; };
const out = {};
const inp = () => ({ UnitsMode: 0, HR: 0, Speed: 0, Distance: 0, Duration: 0 });
const u32val = b => (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;   // little-endian (goggle reads LE)

// ---- bring-up: connect -> register 6 -> notify -> setup -> armed ----
api.onLoad({}, out);
eq('onLoad sets con=0', out.con, 0);
eq('getUserInterface', api.getUserInterface(), { template: 't' });

api.evaluate(inp(), out);                  // ST_CONNECT
eq('connect mfr filter [255,125,6]', appConn._filter, [255,125,6]);
handler('-', 100, null);                   // connected -> ST_REG

for (let s = 0; s < 6; s++){ api.evaluate(inp(), out); handler(s, 107, null); }
eq('registered ids 0..5', regs.map(r => r.id), [0,1,2,3,4,5]);
eq('service UUID little-endian', regs[0].svc, SVC_LE);
eq('id2 = Requested Metrics char 00012006 (LE)', regs[2].chr, [6,12,59,171,168,167,3,152,129,77,137,133,6,32,1,0]);
eq('id3 = Watch Metrics char 00012007 (LE)', regs[3].chr, [6,12,59,171,168,167,3,152,129,77,137,133,7,32,1,0]);

api.evaluate(inp(), out);                  // ST_NOTIFY -> enaCharNotf(2)
eq('enaCharNotf id 2', notifs, [2]);
handler(2, 109, null);                     // config done -> ST_SETUP

clear();
api.evaluate(inp(), out);                  // ST_SETUP -> con=1, units, gps, readChar(2) -> ST_ARMED
eq('setup sets con=1', out.con, 1);
eq('measurement system id5 = metric(0)', writes.find(w=>w.id===5).bytes, [0]);
eq('gps state id1 = 4 (GOOD) seed at setup', writes.find(w=>w.id===1).bytes, [4]);
eq('readChar requested metrics id 2', reads, [2]);

// goggles answer the read via event 102 (READ_DONE): distance, pace, time, HR, HR-zone
handler(2, 102, [0x0a, 0x24, 0x0b, 0x18, 0x19]);

// armed but not started -> no streaming yet
clear();
api.evaluate(inp(), out);                  // ST_ARMED, con stays 1
eq('armed: con stays 1', out.con, 1);
eq('armed: no writes before exercise start', writes.length, 0);

// ---- exercise start -> ST_READY ----
api.onExerciseStart();
api.evaluate({ UnitsMode:0, HR:142, Speed:0, Distance:120, Duration:0 }, out);  // ST_ARMED -> ST_READY (no runTick)

// RUN tick 1 (baseline): moving timer starts at 0; Activity State active(2) emitted here
clear();
api.evaluate({ UnitsMode:0, HR:142, Speed:0, Distance:120, Duration:0 }, out);
eq('activity state id0 = active(2) + timer 0', writes.find(w=>w.id===0).bytes, [2,0,0,0,0]);
eq('moving timer id4 = 0 at start', writes.find(w=>w.id===4).bytes, [0,0,0,0]);
eq('gps state streamed per tick id1 = 4', writes.find(w=>w.id===1).bytes, [4]);

// RUN tick 2: distance +2 m (122), duration 0->1 s while active -> moving timer = 1000 ms
clear();
api.evaluate({ UnitsMode:0, HR:142, Speed:0, Distance:122, Duration:1 }, out);
eq('moving timer id4 = 1000 ms (LE)', writes.find(w=>w.id===4).bytes, [0xe8,0x03,0,0]);
const wm = writes.filter(w => w.id === 3);
eq('watch metrics: 20-byte packet + 5-byte remainder', wm.map(w => w.bytes.length), [20, 5]);
eq('distance entry (12200 cm, LE)', wm[0].bytes.slice(0,5), [0x0a,0xa8,0x2f,0x00,0x00]);
eq('timer entry (moving 1000 ms, LE)', wm[0].bytes.slice(10,15), [0x0b,0xe8,0x03,0x00,0x00]);
eq('HR entry (142, LE)', wm[0].bytes.slice(15,20), [0x18,0x8e,0x00,0x00,0x00]);
eq('zone entry (remainder, unsourceable 0)', wm[1].bytes, [0x19,0x00,0x00,0x00,0x00]);

// ---- pace via 15 s window: steady +2 m/s -> 100/2 = 50 s/100m ----
let d = 122, dur = 1, lastWm = null;
for (let i = 0; i < 8; i++){
  clear(); d += 2; dur += 1;
  api.evaluate({ UnitsMode:0, HR:142, Speed:0, Distance:d, Duration:dur }, out);
  lastWm = writes.filter(w => w.id === 3);
}
eq('pace = 50000 ms/100m at 2 m/s (LE)', lastWm[0].bytes.slice(5,10), [0x24,0x50,0xc3,0x00,0x00]);

// ---- units change re-sends measurement system ----
clear();
api.evaluate({ UnitsMode:1, HR:142, Speed:0, Distance:d+2, Duration:dur+1 }, out);
eq('units change -> id5 = statute(1)', writes.find(w=>w.id===5).bytes, [1]);

// ---- lifecycle: Activity State (id 0) latched timer + moving timer FREEZE on pause ----
// Activity State is re-sent EVERY tick; its UINT32 = timerTime LATCHED at the last transition.
api.onExercisePause();
clear();
api.evaluate({ UnitsMode:1, HR:142, Speed:0, Distance:d+2, Duration:20 }, out);  // pause; Duration jumps
eq('pause -> activity state byte 3', writes.find(w=>w.id===0).bytes[0], 3);
const tFrozen = u32val(writes.find(w=>w.id===4).bytes);
eq('pause: Activity State UINT32 = latched timer', u32val(writes.find(w=>w.id===0).bytes.slice(1)), tFrozen);
clear();
api.evaluate({ UnitsMode:1, HR:142, Speed:0, Distance:d+2, Duration:30 }, out);  // Duration climbs +10 s while paused
eq('moving timer frozen during pause', u32val(writes.find(w=>w.id===4).bytes), tFrozen);
eq('pause: Activity State re-sent verbatim (latched frozen)', writes.find(w=>w.id===0).bytes[0], 3);
eq('pause: latched UINT32 stays frozen', u32val(writes.find(w=>w.id===0).bytes.slice(1)), tFrozen);
api.onExerciseContinue();
clear();
api.evaluate({ UnitsMode:1, HR:142, Speed:0, Distance:d+2, Duration:11 }, out);  // moving-time Duration: 10 s at pause + 1 s after resume
eq('continue -> activity state byte 2', writes.find(w=>w.id===0).bytes[0], 2);
eq('moving timer = Duration*1000 on resume (pause excluded)', u32val(writes.find(w=>w.id===4).bytes), tFrozen + 1000);
clear();
api.onExerciseEnd();   // direct best-effort write before teardown (no evaluate tick)
eq('end -> direct stopped(5) + UINT32 0', writes.find(w=>w.id===0).bytes, [5,0,0,0,0]);

// ---- 0x1a variable-length entry ----
handler(2, 106, [0x1a, 0x0a]);             // notification updates the key list
clear();
api.evaluate({ UnitsMode:1, HR:142, Speed:0, Distance:d+4, Duration:10 }, out);
const wm2 = writes.filter(w => w.id === 3);
eq('0x1a entry = [1a, hr, zone]', wm2[0].bytes.slice(0,3), [0x1a,142,0]);
eq('mixed 1a+0a single short flush (8 B)', wm2.map(w=>w.bytes.length), [8]);

// ---- Requested-Metrics zero-padding: 0x00 = empty slot, must be skipped ----
// (real on-wire layout observed: `24 00 00 ... 00` = pace only, padded to 20 bytes)
handler(2, 106, [0x24, 0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]);
clear();
api.evaluate({ UnitsMode:1, HR:142, Speed:0, Distance:d+4, Duration:11 }, out);
const wmPad = writes.filter(w => w.id === 3);
eq('padding skipped: one 5-byte packet, no bogus 0x00 entries', wmPad.map(w=>w.bytes.length), [5]);
eq('padding: sole emitted key is pace 0x24', wmPad[0].bytes[0], 0x24);

// ---- disconnect -> con 0, then auto-reconnect resumes ----
handler('-', 101, null);
clear();
api.evaluate(inp(), out);
eq('disconnect -> con 0', out.con, 0);
handler('-', 100, null);                   // auto-reconnect: registered -> ST_NOTIFY
eq('reconnect goes to notify (registered)', notifs.length >= 1, true);

// ---- burst safety: 20 requested keys must NOT burst; one write in flight at a time ----
// (regression for the on-watch "Duktape BLE API 9" crash — 7 writeChar in one tick.)
autoAck = false;
api.onLoad({}, out);
api.evaluate(inp(), out); handler('-', 100, null);
for (let s = 0; s < 6; s++){ api.evaluate(inp(), out); handler(s, 107, null); }
api.evaluate(inp(), out);                  // ST_NOTIFY
handler(2, 109, null);                     // -> ST_SETUP
api.evaluate(inp(), out);                  // ST_SETUP (direct writes, no ack) -> ST_ARMED
const KEYS20 = [0x0a,0x18,0x0b,0x24,0x0a,0x18,0x0b,0x24,0x0a,0x18,0x0b,0x24,0x0a,0x18,0x0b,0x24,0x0a,0x18,0x0b,0x24];
handler(2, 102, KEYS20);                   // goggles request 20 keys (100 B -> 5 packets)
api.onExerciseStart();
api.evaluate(inp(), out);                  // ST_ARMED -> ST_READY
clear();
api.evaluate({ UnitsMode:0, HR:60, Speed:0, Distance:50, Duration:5 }, out);  // runTick: enqueue, pump 1
eq('burst safety: exactly ONE write in flight (not 7)', writes.length, 1);
let drained = 1;
for (let i = 0; i < 8 && writes.length > drained - 1; i++){
  const last = writes[writes.length - 1];
  const before = writes.length;
  handler(last.id, 104, null);             // ack -> pump next
  if (writes.length === before) break;     // queue drained
  drained++;
}
eq('burst safety: full 20-key update drains to 8 writes', writes.length, 8);
const extra = writes.length;
handler(writes[writes.length - 1].id, 104, null);   // ack with empty queue
eq('burst safety: no write after queue empty', writes.length, extra);
autoAck = true;

if (fails){ console.error('\n' + fails + ' FAILED'); process.exit(1); }
console.log('\nall passed');
