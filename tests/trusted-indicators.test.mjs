import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {renderWorkspace} from '../api/private-chart.js';
const h=renderWorkspace('https://www.pipsepaisa.com','test-nonce');
const start=h.indexOf('function calculateIndicator('),end=h.indexOf('function updateIndicators()',start);assert.ok(start>0&&end>start);const calculate=vm.runInNewContext(h.slice(start,end)+';calculateIndicator');
const rows=[1,2,3,7,5,8].map((close,i)=>({time:i+1,close}));
test('SMA exact window, EMA seeded by first complete SMA and recursive updates',()=>{const a=calculate(rows,'SMA',3),b=calculate(rows,'EMA',3);assert.equal(JSON.stringify(a.map(p=>p.value)),JSON.stringify([2,4,5,20/3]));assert.equal(JSON.stringify(b.map(p=>p.value)),JSON.stringify([2,4.5,4.75,6.375]));assert.equal(calculate(rows,'SMA',7).length,0);assert.equal(calculate(rows,'EMA',7).length,0);assert.equal(b[0].time,3);});
