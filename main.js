// zzform01 — FORM Smart Swim goggles HUD bridge (SuuntoPlus "device" app).
// Source project for the SuuntoPlus Editor (it compiles + deploys to the watch).
//
// The watch is BLE central: it connects to the FORM open-water-swim goggles,
// registers the FORM GPS Watch Custom Service + 6 characteristics, then streams
// distance / pace / timer / HR / activity-state to the HUD once per second.
// Mirrors the Garmin "FORM Data Field" downstream protocol (static-RE spec) and
// follows the proven lifecycle of templates/New-SuuntoPlus-BLE-Sport-App.
//
// Characteristic ids (registered in ext2..ext7, little-endian UUID arrays):
//   0 = 00012004 Activity State        write  UINT8 state + UINT32
//   1 = 00012005 GPS State             write  UINT8
//   2 = 00012006 Requested Metrics     read + notify (goggles -> watch)
//   3 = 00012007 Watch Metrics         write  TLV stream, <=20 B per write
//   4 = 00012008 Activity Timer Time   write  UINT32 ms
//   5 = 00012009 Measurement System    write  UINT8
//
// Only the lifecycle entrypoints (evaluate/onLoad/onExerciseStart/
// getUserInterface) may be global function declarations; every helper is a
// var-assigned function expression (the builder rejects other global functions).

var conn, ext, state, started, regCount, registered, setupDone,
    prevUnits, prevState, reqKeys, distRing, reachedReady, wq, writing, actState,
    movingMs, lastDur, latchedMs;

// state machine
var ST_CONNECT = 0, ST_REG = 1, ST_NOTIFY = 2, ST_SETUP = 3, ST_ARMED = 4,
    ST_RECONNECT = 5, ST_READY = 10, WAIT = 99;

var DEBUG = 0;                                        // 1 = systemEvent log to the device log (dev only)
var DEFAULT_KEYS = [0x0a, 0x24, 0x0b, 0x18, 0x19];   // dist, pace, time, HR, HR-zone
var GPS_STATE = 4;                                   // wire value 4 = GOOD (the watch has no GPS-accuracy
                                                     // channel to source). Streamed every tick.

var dbg = function(s){ if (DEBUG) systemEvent('FORM ' + s); };

// --- byte packers (JS bitwise is 32-bit -> fits UINT32 exactly) ---
// The FORM goggle reads every UINT32 LITTLE-endian (confirmed on-wire: movingMs=5000 ->
// goggle 634:09:06 = byteswap32(5000)/1000). The state byte is a single leading byte and
// parses correctly regardless. The Suunto BLE path to the goggle is little-endian throughout.
var u8 = function(v){ return v & 0xff; };
var u32 = function(v){ v = v >>> 0; return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]; };
var rnd = function(x){ return (x + 0.5) | 0; };   // round, positive values only (no Math dependency)
var hex = function(arr){ var H = '0123456789abcdef', s = '', i, b; for (i = 0; i < arr.length; i++){ b = arr[i] & 0xff; s += H.charAt(b >> 4) + H.charAt(b & 15); } return s; };

var loadExt = function(ix){ ext = undefined; ext = evalFile('{file_path}/ext' + ix + '.js'); };
// register the next characteristic (slot baked into the ext), then wait for event 107
var registerChar = function(ix){ loadExt(ix); ext(conn); state = WAIT; };

// --- write pump: at most ONE writeChar in flight. The firmware BLE queue is small
//     (a burst of writes in one tick throws "Duktape BLE API 9" and kills the run),
//     so writes are queued and drained one per write-done event (104). ---
var enq = function(id, bytes){ wq.push(id); wq.push(bytes); };
var pump = function(){
  if (writing || !conn || wq.length === 0) return;
  var id = wq.shift(), bytes = wq.shift();
  writing = 1;
  appConn.writeChar(conn, id, bytes);
};

// --- pace: speed over the last 15 s of distance, m/s ---
var windowSpeed = function(distM){
  distRing.push(distM);
  if (distRing.length > 16) distRing.shift();   // 15 s window + current sample at 1 Hz
  var span = distRing.length - 1;
  if (span < 1) return 0;
  var d = distM - distRing[0];
  return d > 0 ? d / span : 0;
};

// --- Requested-Metrics parse (00012006). On the wire (observed) it is a list of metric
//     key bytes zero-padded to a fixed buffer, e.g. `24 00 00 ... 00` = pace only. 0x00 is
//     an EMPTY SLOT, not a key — skip it (emitting 0x00 entries corrupts the goggle parse).
//     Empty / absent -> store-advertised default set. ---
var parseKeys = function(data){
  if (!data || data.length === 0) return DEFAULT_KEYS;
  var out = [], i, b;
  for (i = 0; i < data.length; i++){ b = data[i] & 0xff; if (b !== 0) out.push(b); }
  return out.length ? out : DEFAULT_KEYS;
};

// --- metric value for a Watch-Metrics key (packed little-endian by u32). Pace = 100000/speed_mps
//     = MILLISECONDS per 100 m (speed in m/s). 0x28 is a 60-s-avg pace in Garmin; we approximate
//     it with the 15-s window for now. ---
var metricValue = function(key, hr, distM, tMs, speedMs){
  switch (key){
    case 0x0a: return rnd(distM) * 100;                                       // distance -> cm
    case 0x0b: return tMs;                                                    // moving timer ms
    case 0x18: return hr | 0;                                                 // HR bpm
    case 0x24:                                                                // pace ms/100m (15 s window)
    case 0x28: return speedMs > 0 ? rnd(100000 / speedMs) : 0;               // pace = 100000/speed_mps
    case 0x2b: { var s = tMs / 1000; return (s > 0 && distM > 0) ? rnd(100000 / (distM / s)) : 0; } // avg pace ms/100m
    default:   return 0;   // 0x04 cal, 0x19 zone, 0x1d avgHR, 0x23 avgDist: unsourceable -> 0
  }
};

// --- per-tick metric writer (ST_READY, ~1 Hz). Enqueues a full update only when the
//     previous batch has drained; the pump sends one write at a time (event 104). ---
var runTick = function(input){
  if (writing || wq.length > 0) return;    // previous batch still draining -> drop this frame

  var units = input.UnitsMode | 0;
  var hr    = input.HR | 0;
  var distM = +input.Distance || 0;
  var durS  = +input.Duration || 0;
  var speedMs = windowSpeed(distM);

  // Moving timer = the watch's activity Duration (moving time). The Suunto Duration channel
  // already EXCLUDES paused time (verified on-wire: dur=11.154 s after 46 s of pause), so
  // track it directly while active and HOLD it across a pause. No delta/paused accounting ->
  // no sub-second over-count at the pause edges, and it matches the watch face. (An earlier
  // pausedMs subtraction lost ~0.5 s per pause.)
  if (actState === 2) movingMs = rnd(durS * 1000);
  lastDur = durS;

  if (units !== prevUnits){ enq(5, [u8(units)]); prevUnits = units; }   // Measurement System

  enq(1, [u8(GPS_STATE)]);                                              // GPS State — every tick, unconditional

  var t4 = u32(movingMs);
  enq(4, t4);                                                           // Activity Timer Time (moving ms)

  // Activity State (id 0) — UINT8 state + UINT32 = timerTime LATCHED at the last state
  // transition: a snapshot, NOT a live value — re-sent verbatim every tick, frozen during
  // pause, 0 on the explicit stop. The live timer rides on 0x2008/0x0b. (Sending a live
  // value here instead produced garbage timer renders.)
  if (actState !== prevState){ latchedMs = (actState === 5) ? 0 : movingMs; prevState = actState; }
  var t0 = null;
  if (actState !== 0xff){ t0 = [u8(actState)].concat(u32(latchedMs)); enq(0, t0); }

  // wire-truth log, paused/stopped only (the garbage window): the exact bytes on the timer chars
  if (DEBUG && actState !== 2){ dbg('w t4=' + hex(t4) + (t0 ? ' t0=' + hex(t0) : '')); }

  // Watch Metrics (id 3) — TLV stream; writeChar caps at 20 B, so flush per 20.
  var keys = reqKeys || DEFAULT_KEYS;
  var buf = [], i, k, b;
  for (i = 0; i < keys.length; i++){
    k = keys[i] & 0xff;
    if (k === 0x1a){ buf.push(0x1a, u8(hr), u8(0)); }       // [HR, zone]; zone unsourceable -> 0
    else { b = u32(metricValue(k, hr, distM, movingMs, speedMs)); buf.push(u8(k), b[0], b[1], b[2], b[3]); }
    while (buf.length >= 20){ enq(3, buf.slice(0, 20)); buf = buf.slice(20); }
  }
  if (buf.length > 0) enq(3, buf);

  pump();
};

// --- single BLE device: the goggles ---
var bleEventHandler = function(characteristicId, eventId, data){
  dbg('ev ' + eventId + ' ch ' + characteristicId);
  switch (eventId){
    case 100:                                              // connected
      state = registered ? ST_NOTIFY : ST_REG;             // reconnect: re-enable notify; fresh: register
      break;
    case 107:                                              // a characteristic UUID registered
      regCount++;
      if (regCount >= 6){ registered = 1; state = ST_NOTIFY; } else { state = ST_REG; }
      break;
    case 109:                                              // notify config done
      state = ST_SETUP;
      break;
    case 102:                                              // read done -> Requested Metrics
    case 106:                                              // notification -> Requested Metrics
      if (characteristicId === 2){ reqKeys = parseKeys(data); dbg('keys ' + reqKeys.length + ' ' + hex(reqKeys)); }
      break;
    case 104:                                              // write done -> send the next queued write
      writing = 0;
      pump();
      break;
    case 105:                                              // write failed -> keep the pump moving
      writing = 0;
      dbg('FAIL ev 105 ch ' + characteristicId);
      pump();
      break;
    case 101:                                              // disconnected (system auto-reconnects)
      state = ST_RECONNECT;
      break;
    case 103: case 108: case 110: case 112:                // read/reg/config/connect failed
      dbg('FAIL ev ' + eventId + ' ch ' + characteristicId);
      break;
  }
};

// System calls this ~1 Hz once the app is selected (even before exercise start).
function evaluate(input, output){
  switch (state){
    case ST_CONNECT:                          // connect to the goggles
      loadExt(1);
      conn = ext(bleEventHandler);
      state = WAIT;
      break;
    case ST_REG:                              // register the next characteristic (id = regCount)
      registerChar(2 + regCount);             // ext2..ext7 -> ids 0..5
      break;
    case ST_NOTIFY:                           // enable notifications on Requested Metrics (id 2)
      appConn.enaCharNotf(conn, 2);
      state = WAIT;
      break;
    case ST_SETUP:                            // profile up: close Searching, send units + GPS, read keys
      output.con = 1;
      if (!setupDone){
        var u = input.UnitsMode | 0;
        appConn.writeChar(conn, 5, [u8(u)]);  // Measurement System
        prevUnits = u;
        appConn.writeChar(conn, 1, [u8(GPS_STATE)]);  // GPS State: pre-start seed; runTick re-sends every tick
        appConn.readChar(conn, 2);            // -> handler event 102 with the goggles' keys
        setupDone = 1;
      }
      state = ST_ARMED;
      break;
    case ST_ARMED:                            // connected, waiting for the swim to start
      output.con = 1;
      if (started){ state = ST_READY; }       // never blocks on the read; DEFAULT_KEYS until 102/106 lands
      break;
    case ST_RECONNECT:                        // disconnected
      output.con = 0;
      setupDone = 0;
      wq = []; writing = 0;                    // stale writes are invalid after a disconnect
      state = WAIT;                            // wait for auto-reconnect (-> event 100)
      break;
    case ST_READY:
      if (!reachedReady){ dbg('ready'); reachedReady = 1; }
      output.con = 1;
      runTick(input);
      break;
    default:                                  // WAIT / idle
      break;
  }
}

function onLoad(_input, output){
  dbg('onLoad');
  state = started = regCount = registered = setupDone = reachedReady = 0;
  prevUnits = -1; prevState = 0xff; actState = 0xff;
  reqKeys = undefined; distRing = [];
  wq = []; writing = 0;
  movingMs = 0; lastDur = -1; latchedMs = 0;
  output.con = 0;
}

// Activity State remap (Garmin FORM): active=2, paused=3, stopped=5.
function onExerciseStart(){ dbg('exStart'); started = 1; actState = 2; movingMs = 0; lastDur = -1; latchedMs = 0; }
function onExercisePause(){ dbg('exPause m=' + movingMs); actState = 3; }
function onExerciseContinue(){ dbg('exContinue m=' + movingMs); actState = 2; }
function onExerciseEnd(){
  dbg('exEnd m=' + movingMs + ' dur=' + lastDur);
  actState = 5; latchedMs = 0;   // 0 on the explicit stop (RE-decoded)
  // The framework disconnects right after the zapp is disabled, so the 1 Hz pump
  // won't get another tick — send the stopped(5) state directly (best-effort) so the
  // goggles exit the HUD cleanly instead of seeing an abrupt link loss.
  if (conn){ try { appConn.writeChar(conn, 0, [u8(5)].concat(u32(0))); prevState = 5; } catch (e){} }
}

function getUserInterface(){ return { template: 't' }; }
