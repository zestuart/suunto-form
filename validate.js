// Static validation for zzform01: manifest caps, exact outputs, ext syntax,
// and UUID round-trip from little-endian arrays to canonical UUID strings.
'use strict';
const fs = require('fs');
const path = require('path');
const DIR = __dirname;

let fails = 0;
const bad = m => { console.error('FAIL ' + m); fails++; };
const ok = m => console.log('ok   ' + m);
const mf = JSON.parse(fs.readFileSync(path.join(DIR, 'manifest.json'), 'utf8'));
const data = JSON.parse(fs.readFileSync(path.join(DIR, 'data.json'), 'utf8'));

mf.type === 'device' ? ok('manifest type=device') : bad('manifest type');
mf.in.length <= 10 ? ok('in count ' + mf.in.length + ' <= 10') : bad('in cap');
mf.out.length <= 20 ? ok('out count ' + mf.out.length + ' <= 20') : bad('out cap');
const names = mf.out.map(o => o.name);
JSON.stringify(names) === JSON.stringify(['con','rdy']) ? ok('outputs exactly con,rdy') : bad('outputs exactly con,rdy');
mf.out.every(o => o.log !== true) ? ok('con and rdy are unlogged') : bad('con and rdy must be unlogged');
JSON.stringify(mf.template) === JSON.stringify([{name:'t.html',displays:['n','o','q']}])
  ? ok('template t.html displays n,o,q') : bad('template displays');
JSON.stringify(mf.settings) === JSON.stringify([{
  shownName:'FORM goggles serial number', path:'serialNumber', type:'string', maxLength:13,
  mandatory:'Copy the serial number exactly as shown in the FORM app. An incorrect serial number prevents watch-to-goggles pairing.'
}]) ? ok('serial setting exact') : bad('serial setting');
JSON.stringify(data) === JSON.stringify({serialNumber:''})
  ? ok('data serial default empty') : bad('data serial default');

for (let n = 1; n <= 7; n++){
  const f = 'ext' + n + '.js';
  const src = fs.readFileSync(path.join(DIR, f), 'utf8').trim();
  try {
    const fn = new Function('appConn','enabledZappId','return (' + src + ');')({},'z');
    typeof fn === 'function' ? ok(f + ' = function') : bad(f + ' not a function');
  } catch (e){ bad(f + ' syntax: ' + e.message); }
}

{
  const src = fs.readFileSync(path.join(DIR, 'ext1.js'), 'utf8').trim();
  const filter = [255,125,6,89];
  let captured;
  const fn = new Function('appConn','enabledZappId','return (' + src + ');')({
    connect(zappId, handler, supplied){ captured = supplied; return 'CONN'; }
  },'z');
  fn(function(){}, filter);
  captured === filter ? ok('ext1 preserves supplied filter') : bad('ext1 filter');
}

function le2uuid(a){
  const h = a.slice().reverse().map(b => (b & 0xff).toString(16).padStart(2,'0')).join('');
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}
const BASE = '8589-4d81-9803-a7a8ab3b0c06';
const expect = {2:'00012004',3:'00012005',4:'00012006',5:'00012007',6:'00012008',7:'00012009'};
for (let n = 2; n <= 7; n++){
  const src = fs.readFileSync(path.join(DIR, 'ext' + n + '.js'), 'utf8');
  const arrs = src.match(/\[([0-9,\s]+)\]/g).map(s => JSON.parse(s));
  const svc = le2uuid(arrs[0]), chr = le2uuid(arrs[1]);
  const wantSvc = '00010003-' + BASE, wantChr = expect[n] + '-' + BASE;
  svc === wantSvc ? ok('ext' + n + ' service ' + svc) : bad('ext' + n + ' service ' + svc + ' != ' + wantSvc);
  chr === wantChr ? ok('ext' + n + ' char ' + chr) : bad('ext' + n + ' char ' + chr + ' != ' + wantChr);
}

if (fails){ console.error('\n' + fails + ' FAILED'); process.exit(1); }
console.log('\nvalidation passed');
