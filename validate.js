// Static validation for zzform01 (source form): manifest schema/caps, ext function
// syntax, and UUID round-trip (little-endian regUuid arrays -> canonical UUID).
// Run: node validate.js
'use strict';
const fs = require('fs');
const path = require('path');
const DIR = __dirname;

let fails = 0;
const bad = m => { console.error('FAIL ' + m); fails++; };
const ok  = m => console.log('ok   ' + m);

// --- manifest ---
const mf = JSON.parse(fs.readFileSync(path.join(DIR, 'manifest.json'), 'utf8'));
mf.type === 'device' ? ok('manifest type=device') : bad('manifest type');
mf.in.length <= 10 ? ok('in count ' + mf.in.length + ' <= 10') : bad('in cap');
mf.out.length <= 20 ? ok('out count ' + mf.out.length + ' <= 20') : bad('out cap');
const logged = mf.out.filter(o => o.log === true).length;
logged <= 6 ? ok('logged outputs ' + logged + ' <= 6') : bad('logged cap');
mf.template && mf.template[0].name === 't.html' ? ok('template t.html') : bad('template');

// --- ext files: each must be one bare function expression ---
for (let n = 1; n <= 7; n++){
  const f = 'ext' + n + '.js';
  const src = fs.readFileSync(path.join(DIR, f), 'utf8').trim();
  try { const fn = new Function('appConn','enabledZappId','return (' + src + ');')({},'z');
        typeof fn === 'function' ? ok(f + ' = function') : bad(f + ' not a function');
  } catch (e){ bad(f + ' syntax: ' + e.message); }
}

// --- UUID round-trip: little-endian regUuid arrays -> canonical string ---
function le2uuid(a){
  const h = a.slice().reverse().map(b => (b & 0xff).toString(16).padStart(2,'0')).join('');
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}
const BASE = '8589-4d81-9803-a7a8ab3b0c06';
const expect = { 2:'00012004', 3:'00012005', 4:'00012006', 5:'00012007', 6:'00012008', 7:'00012009' };
for (let n = 2; n <= 7; n++){
  const src = fs.readFileSync(path.join(DIR, 'ext' + n + '.js'), 'utf8');
  const arrs = src.match(/\[([0-9,\s]+)\]/g).map(s => JSON.parse(s));
  const svc = le2uuid(arrs[0]), chr = le2uuid(arrs[1]);
  const wantSvc = '00010003-' + BASE, wantChr = expect[n] + '-' + BASE;
  svc === wantSvc ? ok('ext'+n+' service ' + svc) : bad('ext'+n+' service ' + svc + ' != ' + wantSvc);
  chr === wantChr ? ok('ext'+n+' char ' + chr) : bad('ext'+n+' char ' + chr + ' != ' + wantChr);
}

if (fails){ console.error('\n' + fails + ' FAILED'); process.exit(1); }
console.log('\nvalidation passed');
