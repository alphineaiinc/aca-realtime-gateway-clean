"use strict";
const test=require('node:test'),assert=require('node:assert/strict');
const path=require.resolve('../src/monitor/resilienceMetrics');
function fresh(){delete require.cache[path];return require(path);}
function value(m,k){return Number(m.getMetricsText().match(new RegExp('^'+k+' (.+)$','m'))[1]);}
test('nonzero sub-millisecond samples accumulate without binary decimal drift in exported sum',()=>{
 const m=fresh();for(let i=0;i<10;i++)m.observeVoiceResponseMs(0.1);
 assert.equal(value(m,'aca_voice_response_ms_sum'),1);assert.equal(value(m,'aca_voice_response_ms_count'),10);
});
test('fractional response durations retain a bounded consistent measurement resolution',()=>{
 const m=fresh();m.observeVoiceResponseMs(0.0004);m.observeVoiceResponseMs(0.0014);
 assert.equal(value(m,'aca_voice_response_ms_sum'),0.001);assert.equal(value(m,'aca_voice_response_ms_count'),2);
});
test('maximum valid duration and mixed sub-millisecond samples preserve exact aggregate',()=>{
 const m=fresh();m.observeVoiceResponseMs(3600000);for(let i=0;i<100;i++)m.observeVoiceResponseMs(0.001);
 assert.equal(value(m,'aca_voice_response_ms_sum'),3600000.1);assert.equal(value(m,'aca_voice_response_ms_count'),101);
});
