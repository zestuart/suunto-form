// FORM OWS goggles bridge for SuuntoPlus.
// The BLE protocol uses little-endian UUID arrays and little-endian metric values.

var conn, ext, state, regCount, registered, started, reachedReady;
var wq, priorityFrame, writing, writePurpose, activeWriteUnits, activeWriteId, activeWriteBytes, pendingUnits;
var prevUnits, prevState, actState, movingMs, lastDur, latchedMs;
var requestedKeysRaw, requestedKeysTx, keysKnown, readPending;
var failureCount, conSignal, readySignal, connectionFilter;
var connectionGeneration, activeGeneration, connectInFlight, connected;
var evaluationCycle, waitUntil, autoWaitUntil, connectRetryStep, recoveryEpoch;
var activeOp, activeOpSlot, configRetryKind, configRetrySlot, configRetryCount;
var pacePoints, paceLastDur, paceLastDist, pace15Speed, pace60Speed, paceSampleCount;

var ST_CONNECT = 0, ST_REG = 1, ST_NOTIFY = 2, ST_SETUP_UNITS = 3;
var ST_SETUP_GPS = 4, ST_KEYS_READ = 5, ST_ARMED = 6, ST_AUTO_WAIT = 7;
var ST_CONFIG_FAULT = 8, ST_READY = 10, ST_CONNECT_BACKOFF = 11;
var ST_CONFIG_BACKOFF = 12, ST_RECOVERY_HOLD = 13, ST_SETUP_ACTIVITY = 14;
var WAIT = 99;

var WRITE_NONE = 0, WRITE_SETUP_UNITS = 1, WRITE_SETUP_GPS = 2;
var WRITE_STREAM = 3, WRITE_STREAM_UNITS = 4, WRITE_SETUP_ACTIVITY = 5;
var WRITE_PRIORITY = 6;

var OP_NONE = 0, OP_REG = 1, OP_NOTIFY = 2, OP_WRITE = 3;
var CONFIG_REG = 1, CONFIG_NOTIFY = 2;

var DEBUG = 0;
var GPS_STATE = 4;

var dbg = function(s){ if (DEBUG) systemEvent('FORM ' + s); };
var failLog = function(s){ systemEvent('FORM FAIL ' + s); };
var u8 = function(v){ return v & 0xff; };
var u32 = function(v){
  v = v >>> 0;
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
};
var rnd = function(x){ return (x + 0.5) | 0; };
var hex = function(arr){
  var H = '0123456789abcdef', s = '', i, b;
  for (i = 0; i < arr.length; i++){
    b = arr[i] & 0xff;
    s += H.charAt(b >> 4) + H.charAt(b & 15);
  }
  return s;
};
var toUtf8 = function(value){
  var bytes = [], i, c, next, code;
  for (i = 0; i < value.length; i++){
    c = value.charCodeAt(i);
    if (c < 0x80){
      bytes.push(c);
    } else if (c < 0x800){
      bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    } else if (c >= 0xd800 && c <= 0xdbff){
      next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff){
        code = 0x10000 + ((c - 0xd800) << 10) + (next - 0xdc00);
        bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
        i++;
      } else {
        bytes.push(0xef, 0xbf, 0xbd);
      }
    } else if (c >= 0xdc00 && c <= 0xdfff){
      bytes.push(0xef, 0xbf, 0xbd);
    } else {
      bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
  }
  return bytes;
};

var publish = function(output){
  if (!output) return;
  output.con = conSignal;
  output.rdy = readySignal;
};

var loadExt = function(ix){
  ext = undefined;
  ext = evalFile('{file_path}/ext' + ix + '.js');
};

var clearTransport = function(){
  wq = [];
  writing = 0;
  writePurpose = WRITE_NONE;
  activeWriteUnits = -1;
  activeWriteId = -1;
  activeWriteBytes = null;
  activeOp = OP_NONE;
  activeOpSlot = -1;
  readPending = 0;
};

var enterFault = function(){
  clearTransport();
  conSignal = 0;
  readySignal = 0;
  state = ST_CONFIG_FAULT;
};

var clearProfileProgress = function(){
  clearTransport();
  registered = 0;
  regCount = 0;
  prevUnits = -1;
  pendingUnits = -1;
  connectInFlight = 0;
  connected = 0;
  conn = undefined;
};

var enterRecoveryHold = function(){
  clearTransport();
  conSignal = 0;
  readySignal = 0;
  state = ST_RECOVERY_HOLD;
};

var scheduleConnectRetry = function(label){
  var delay;
  failureCount++;
  failLog(label + ' count=' + failureCount);
  activeGeneration = 0;
  clearProfileProgress();

  if (failureCount >= 10){
    recoveryEpoch++;
    failLog('recovery epoch=' + recoveryEpoch);
    failureCount = 0;
    connectRetryStep = 0;
  }

  delay = 2 << connectRetryStep;
  if (delay > 16) delay = 16;
  if (connectRetryStep < 3) connectRetryStep++;
  waitUntil = evaluationCycle + delay;
  state = ST_CONNECT_BACKOFF;
};

var scheduleConfigRetry = function(kind, slot, label){
  var delay;
  failLog(label + ' retry=' + configRetryCount);
  activeOp = OP_NONE;
  activeOpSlot = -1;
  if (configRetryCount >= 3){
    enterRecoveryHold();
    return;
  }
  delay = 2 << configRetryCount;
  configRetryCount++;
  configRetryKind = kind;
  configRetrySlot = slot;
  waitUntil = evaluationCycle + delay;
  state = ST_CONFIG_BACKOFF;
};

var enq = function(id, bytes, purpose, units){
  wq.push({id:id, bytes:bytes, purpose:purpose || WRITE_STREAM, units:units});
};

var finishWrite = function(success, characteristicId){
  var purpose = writePurpose;
  var units = activeWriteUnits;
  var bytes = activeWriteBytes;
  writing = 0;
  writePurpose = WRITE_NONE;
  activeWriteUnits = -1;
  activeWriteId = -1;
  activeWriteBytes = null;
  activeOp = OP_NONE;
  activeOpSlot = -1;

  if (!success) failLog('write event ch=' + characteristicId + ' purpose=' + purpose);

  if (purpose === WRITE_SETUP_ACTIVITY){
    if (success) state = ST_SETUP_UNITS;
    else {
      if (!priorityFrame) priorityFrame = bytes;
      state = ST_SETUP_ACTIVITY;
    }
    return;
  }
  if (purpose === WRITE_SETUP_UNITS){
    if (success) prevUnits = units;
    state = ST_SETUP_GPS;
    return;
  }
  if (purpose === WRITE_SETUP_GPS){
    state = ST_KEYS_READ;
    return;
  }
  if (!success && purpose === WRITE_PRIORITY && !priorityFrame) priorityFrame = bytes;
  if (!success && (purpose === WRITE_STREAM || purpose === WRITE_STREAM_UNITS)){
    wq.unshift({id:characteristicId, bytes:bytes, purpose:purpose, units:units});
  }
  if (purpose === WRITE_STREAM_UNITS && success) prevUnits = units;
};

var startWrite = function(id, bytes, purpose, units){
  writing = 1;
  writePurpose = purpose;
  activeWriteUnits = units === undefined ? -1 : units;
  activeWriteId = id;
  activeWriteBytes = bytes;
  activeOp = OP_WRITE;
  activeOpSlot = id;
  try {
    appConn.writeChar(conn, id, bytes);
  } catch (e){
    finishWrite(0, id);
  }
};

var pump = function(){
  var item;
  if (writing || !conn) return;
  if (priorityFrame){
    item = priorityFrame;
    priorityFrame = null;
    startWrite(0, item, WRITE_PRIORITY, -1);
    return;
  }
  if (wq.length === 0) return;
  item = wq.shift();
  startWrite(item.id, item.bytes, item.purpose, item.units);
};

var isSupportedKey = function(key){
  return key === 0x0a || key === 0x0b || key === 0x18 ||
    key === 0x24 || key === 0x28 || key === 0x2b;
};

var parseKeys = function(data){
  var raw = [], tx = [], i, key;
  if (data){
    for (i = 0; i < data.length; i++){
      key = data[i] & 0xff;
      if (key !== 0){
        raw.push(key);
        if (isSupportedKey(key)) tx.push(key);
      }
    }
  }
  return {raw:raw, tx:tx};
};

var acceptKeys = function(data){
  var parsed = parseKeys(data);
  requestedKeysRaw = parsed.raw;
  requestedKeysTx = parsed.tx;
  keysKnown = 1;
  readPending = 0;
  readySignal = 1;
  dbg('keys raw=' + requestedKeysRaw.length + ' tx=' + requestedKeysTx.length + ' ' + hex(requestedKeysRaw));
};

var readFailed = function(){
  readPending = 0;
  readySignal = keysKnown ? 1 : 0;
  failLog('Requested Metrics read');
};

var resetPace = function(){
  pacePoints = [];
  paceLastDur = -1;
  paceLastDist = 0;
  pace15Speed = 0;
  pace60Speed = 0;
  paceSampleCount = 0;
};

var setPaceBaseline = function(duration, distance){
  pacePoints = [{t:duration, d:distance}];
  paceLastDur = duration;
  paceLastDist = distance;
  pace15Speed = 0;
  pace60Speed = 0;
  paceSampleCount = 0;
};

var samplePace = function(distance, duration){
  if (actState !== 2) return;

  if (paceLastDur < 0){
    setPaceBaseline(duration, distance);
    return;
  }
  if (duration < paceLastDur || distance < paceLastDist){
    setPaceBaseline(duration, distance);
    return;
  }
  if (duration === paceLastDur) return;

  var deltaTime = duration - paceLastDur;
  var deltaDistance = distance - paceLastDist;
  var sampleSpeed = deltaTime > 0 ? deltaDistance / deltaTime : 0;
  var divisor;
  var cutoff;
  var first;
  var span;

  pacePoints.push({t:duration, d:distance});
  cutoff = duration - 15;
  while (pacePoints.length > 1 && pacePoints[0].t < cutoff) pacePoints.shift();
  first = pacePoints[0];
  span = duration - first.t;
  pace15Speed = span > 0 ? (distance - first.d) / span : sampleSpeed;

  if (paceSampleCount < 60) paceSampleCount++;
  divisor = paceSampleCount < 60 ? paceSampleCount : 60;
  pace60Speed += (sampleSpeed - pace60Speed) / divisor;

  paceLastDur = duration;
  paceLastDist = distance;
};

var metricValue = function(key, hr, distM, tMs){
  switch (key){
    case 0x0a: return rnd(distM) * 100;
    case 0x0b: return tMs;
    case 0x18: return hr | 0;
    case 0x24: return pace15Speed > 0 ? rnd(100000 / pace15Speed) : 0;
    case 0x28: return pace60Speed > 0 ? rnd(100000 / pace60Speed) : 0;
    case 0x2b: {
      var seconds = tMs / 1000;
      return seconds > 0 && distM > 0 ? rnd(100000 / (distM / seconds)) : 0;
    }
  }
  return undefined;
};

var metricEntry = function(key, hr, distM, tMs){
  if (key === 0x1a) return [0x1a, u8(hr), 0];
  var value = metricValue(key, hr, distM, tMs);
  if (value === undefined) return undefined;
  var bytes = u32(value);
  return [u8(key), bytes[0], bytes[1], bytes[2], bytes[3]];
};

var buildMetricPackets = function(keys, hr, distM, tMs){
  var packets = [], buffer = [], i, entry;
  for (i = 0; i < keys.length; i++){
    entry = metricEntry(keys[i] & 0xff, hr, distM, tMs);
    if (!entry) continue;
    if (buffer.length > 0 && buffer.length + entry.length > 20){
      packets.push(buffer);
      buffer = [];
    }
    buffer = buffer.concat(entry);
    if (buffer.length === 20){
      packets.push(buffer);
      buffer = [];
    }
  }
  if (buffer.length > 0) packets.push(buffer);
  return packets;
};

var runTick = function(input){
  var units = input.UnitsMode | 0;
  var hr = input.HR | 0;
  var distM = +input.Distance || 0;
  var durS = +input.Duration || 0;
  var timerBytes;
  var stateBytes;
  var packets;
  var i;

  // Pace uses active Duration and must sample before a busy transport drops the frame.
  samplePace(distM, durS);
  if (actState === 2) movingMs = rnd(durS * 1000);
  lastDur = durS;
  if (writing || wq.length > 0){
    pump();
    return;
  }

  enq(1, [u8(GPS_STATE)], WRITE_STREAM);

  timerBytes = u32(movingMs);
  enq(4, timerBytes, WRITE_STREAM);

  if (actState !== prevState){
    latchedMs = actState === 5 ? 0 : movingMs;
    prevState = actState;
    stateBytes = [u8(actState)].concat(u32(latchedMs));
    enq(0, stateBytes, WRITE_STREAM);
  }

  if (units !== prevUnits) enq(5, [u8(units)], WRITE_STREAM_UNITS, units);

  if (DEBUG && actState !== 2) dbg('w t4=' + hex(timerBytes) + (stateBytes ? ' t0=' + hex(stateBytes) : ''));

  // Watch Metrics entries use little-endian values and never cross a 20-byte packet boundary.
  if (keysKnown && requestedKeysTx.length > 0){
    packets = buildMetricPackets(requestedKeysTx, hr, distM, movingMs);
    for (i = 0; i < packets.length; i++) enq(3, packets[i], WRITE_STREAM);
  }
  pump();
};

var registerChar = function(ix){
  activeOp = OP_REG;
  activeOpSlot = ix;
  state = WAIT;
  try {
    loadExt(2 + ix);
    ext(conn);
  } catch (e){
    scheduleConfigRetry(CONFIG_REG, ix, 'registration exception');
  }
};

var enableNotifications = function(){
  activeOp = OP_NOTIFY;
  activeOpSlot = 2;
  state = WAIT;
  try {
    appConn.enaCharNotf(conn, 2);
  } catch (e){
    scheduleConfigRetry(CONFIG_NOTIFY, 2, 'notification exception');
  }
};

var startConnect = function(){
  var generation;
  if (connectInFlight) return;
  connectionGeneration++;
  generation = connectionGeneration;
  activeGeneration = generation;
  connectInFlight = 1;
  state = WAIT;
  try {
    loadExt(1);
    conn = ext(function(characteristicId, eventId, data){
      bleEventHandler(generation, characteristicId, eventId, data);
    }, connectionFilter);
  } catch (e){
    scheduleConnectRetry('connect exception');
  }
};

var bleEventHandler = function(generation, characteristicId, eventId, data){
  var wasHold;
  if (state === ST_CONFIG_FAULT || generation !== activeGeneration) return;
  dbg('ev ' + eventId + ' ch ' + characteristicId);

  switch (eventId){
    case 100:
      wasHold = state === ST_RECOVERY_HOLD;
      if (connected && !wasHold) return;
      clearTransport();
      connected = 1;
      connectInFlight = 0;
      conSignal = 1;
      autoWaitUntil = 0;
      waitUntil = 0;
      if (wasHold) configRetryCount = 0;
      state = registered ? ST_NOTIFY : ST_REG;
      break;
    case 101:
      if (!connected && (state === ST_AUTO_WAIT || state === ST_RECOVERY_HOLD)) return;
      wasHold = state === ST_RECOVERY_HOLD;
      clearTransport();
      connected = 0;
      connectInFlight = 0;
      conSignal = 0;
      readySignal = 0;
      if (wasHold) state = ST_RECOVERY_HOLD;
      else {
        autoWaitUntil = evaluationCycle + 10;
        state = ST_AUTO_WAIT;
      }
      break;
    case 102:
      if (characteristicId === 2 && readPending) acceptKeys(data);
      break;
    case 106:
      if (characteristicId === 2) acceptKeys(data);
      break;
    case 103:
      if (characteristicId === 2 && readPending) readFailed();
      break;
    case 104:
      if (activeOp === OP_WRITE && characteristicId === activeWriteId) finishWrite(1, characteristicId);
      break;
    case 105:
      if (activeOp === OP_WRITE && characteristicId === activeWriteId) finishWrite(0, characteristicId);
      break;
    case 107:
      if (activeOp !== OP_REG || characteristicId !== activeOpSlot) return;
      activeOp = OP_NONE;
      activeOpSlot = -1;
      regCount++;
      configRetryCount = 0;
      if (regCount >= 6){
        registered = 1;
        state = ST_NOTIFY;
      } else state = ST_REG;
      break;
    case 108:
      if (activeOp !== OP_REG || characteristicId !== activeOpSlot) return;
      scheduleConfigRetry(CONFIG_REG, characteristicId, 'registration event');
      break;
    case 109:
      if (activeOp !== OP_NOTIFY || characteristicId !== activeOpSlot) return;
      activeOp = OP_NONE;
      activeOpSlot = -1;
      failureCount = 0;
      connectRetryStep = 0;
      configRetryCount = 0;
      autoWaitUntil = 0;
      waitUntil = 0;
      state = started && (actState === 2 || actState === 3) ? ST_SETUP_ACTIVITY : ST_SETUP_UNITS;
      break;
    case 110:
      if (activeOp !== OP_NOTIFY || characteristicId !== activeOpSlot) return;
      scheduleConfigRetry(CONFIG_NOTIFY, characteristicId, 'notification event');
      break;
    case 112:
      scheduleConnectRetry('connect event');
      break;
  }
};

function evaluate(input, output){
  evaluationCycle++;
  publish(output);

  switch (state){
    case ST_CONNECT:
      startConnect();
      break;
    case ST_REG:
      registerChar(regCount);
      break;
    case ST_NOTIFY:
      enableNotifications();
      break;
    case ST_SETUP_ACTIVITY:
      priorityFrame = null;
      state = WAIT;
      startWrite(0, [u8(actState)].concat(u32(latchedMs)), WRITE_SETUP_ACTIVITY, -1);
      break;
    case ST_SETUP_UNITS:
      pendingUnits = input.UnitsMode | 0;
      state = WAIT;
      startWrite(5, [u8(pendingUnits)], WRITE_SETUP_UNITS, pendingUnits);
      break;
    case ST_SETUP_GPS:
      state = WAIT;
      startWrite(1, [u8(GPS_STATE)], WRITE_SETUP_GPS, -1);
      break;
    case ST_KEYS_READ:
      readPending = 1;
      state = ST_ARMED;
      try {
        appConn.readChar(conn, 2);
      } catch (e){
        readFailed();
      }
      break;
    case ST_ARMED:
      conSignal = 1;
      readySignal = keysKnown ? 1 : 0;
      if (started){
        state = ST_READY;
        if (!reachedReady){
          dbg('ready');
          reachedReady = 1;
        }
        runTick(input);
      }
      break;
    case ST_AUTO_WAIT:
      if (autoWaitUntil && evaluationCycle >= autoWaitUntil) enterRecoveryHold();
      break;
    case ST_CONNECT_BACKOFF:
      if (evaluationCycle >= waitUntil) startConnect();
      break;
    case ST_CONFIG_BACKOFF:
      if (evaluationCycle >= waitUntil){
        if (configRetryKind === CONFIG_REG) registerChar(configRetrySlot);
        else enableNotifications();
      }
      break;
    case ST_RECOVERY_HOLD:
      conSignal = 0;
      readySignal = 0;
      break;
    case ST_CONFIG_FAULT:
      conSignal = 0;
      readySignal = 0;
      clearTransport();
      break;
    case ST_READY:
      if (!reachedReady){
        dbg('ready');
        reachedReady = 1;
      }
      conSignal = 1;
      readySignal = keysKnown ? 1 : 0;
      runTick(input);
      break;
  }
  publish(output);
}

function onLoad(_input, output){
  state = ST_CONNECT;
  regCount = 0;
  registered = 0;
  started = 0;
  reachedReady = 0;
  prevUnits = -1;
  pendingUnits = -1;
  prevState = 0xff;
  actState = 0xff;
  requestedKeysRaw = [];
  requestedKeysTx = [];
  keysKnown = 0;
  readPending = 0;
  failureCount = 0;
  conSignal = 0;
  readySignal = 0;
  conn = undefined;
  connectionFilter = undefined;
  priorityFrame = null;
  connectionGeneration = 0;
  activeGeneration = 0;
  connectInFlight = 0;
  connected = 0;
  evaluationCycle = 0;
  waitUntil = 0;
  autoWaitUntil = 0;
  connectRetryStep = 0;
  recoveryEpoch = 0;
  activeOp = OP_NONE;
  activeOpSlot = -1;
  configRetryKind = 0;
  configRetrySlot = -1;
  configRetryCount = 0;
  clearTransport();
  movingMs = 0;
  lastDur = -1;
  latchedMs = 0;
  resetPace();
  publish(output);
  try {
    var serialNumber = localStorage.getItem('serialNumber');
    if (typeof serialNumber !== 'string') throw new Error('missing');
    var serialBytes = toUtf8(serialNumber);
    if (serialBytes.length < 1 || serialBytes.length > 13) throw new Error('length');
    connectionFilter = [0xff, 0x7d, 0x06].concat(serialBytes);
  } catch (e){
    failLog('configuration serialNumber');
    enterFault();
  }
  dbg('onLoad');
}

function onExerciseStart(){
  dbg('exStart');
  started = 1;
  actState = 2;
  movingMs = 0;
  lastDur = -1;
  latchedMs = 0;
  prevState = 2;
  priorityFrame = [2,0,0,0,0];
  resetPace();
}

function onExercisePause(){
  dbg('exPause m=' + movingMs);
  actState = 3;
  latchedMs = movingMs;
  prevState = 3;
  priorityFrame = [3].concat(u32(latchedMs));
}

function onExerciseContinue(){
  dbg('exContinue m=' + movingMs);
  actState = 2;
  latchedMs = movingMs;
  prevState = 2;
  priorityFrame = [2].concat(u32(latchedMs));
}

function onExerciseEnd(){
  dbg('exEnd m=' + movingMs + ' dur=' + lastDur);
  started = 0;
  actState = 5;
  latchedMs = 0;
  priorityFrame = null;
  if (conn){
    try {
      appConn.writeChar(conn, 0, [u8(5)].concat(u32(0)));
      prevState = 5;
    } catch (e){
      failLog('direct stop exception');
    }
  }
}

function getUserInterface(){ return {template:'t'}; }
