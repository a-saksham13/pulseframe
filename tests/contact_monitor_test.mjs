import assert from 'node:assert/strict';
import { ContactMonitor, CONTACT_STATUS } from '../docs/js/contact-monitor.js';

const monitor = new ContactMonitor(100);
let result;
for (let i = 0; i < 200; i++) {
  result = monitor.push(84000 + (i % 7) * 20, 104000 + (i % 11) * 25, i);
}
assert.equal(result.status, CONTACT_STATUS.GOOD, 'stable optical contact should establish a baseline');
assert.equal(result.validForHr, true);
assert.equal(result.validForSpo2, true);

// Simulate deliberate removal: both optical returns collapse below the floor.
let lostAt = null;
let eventStart = null;
for (let i = 200; i < 260; i++) {
  result = monitor.push(700 + (i % 3) * 4, 420 + (i % 5) * 3, i);
  if (result.status === CONTACT_STATUS.CONTACT_LOST && lostAt === null) {
    lostAt = i;
    eventStart = result.eventStartSampleIndex;
  }
}
assert.ok(lostAt !== null, 'sustained simultaneous channel collapse should be detected');
assert.equal(eventStart, 200, 'event should point back to the first sample of the sustained collapse');
assert.equal(result.validForHr, false);
assert.equal(result.validForSpo2, false);

// Re-contact should require a stable recovery interval.
for (let i = 260; i < 360; i++) {
  result = monitor.push(83500 + (i % 7) * 20, 103500 + (i % 11) * 25, i);
}
assert.equal(result.status, CONTACT_STATUS.GOOD, 'stable re-contact should restore valid status');

// A weak RED channel is debounced, blocks SpO2 and preserves IR-based HR.
const redWeak = new ContactMonitor(100);
for (let i = 0; i < 200; i++) result = redWeak.push(85000, 105000, i);
for (let i = 200; i < 210; i++) result = redWeak.push(1000, 105000, i);
assert.equal(result.status, CONTACT_STATUS.RED_CHANNEL_SUSPECT);
assert.equal(result.validForHr, true);
assert.equal(result.validForSpo2, false);
for (let i = 210; i < 230; i++) result = redWeak.push(1000, 105000, i);
assert.equal(result.status, CONTACT_STATUS.RED_CHANNEL_WEAK);
assert.equal(result.validForHr, true);
assert.equal(result.validForSpo2, false);

// A weak IR channel blocks both the HR path and SpO2 path.
const irWeak = new ContactMonitor(100);
for (let i = 0; i < 200; i++) result = irWeak.push(85000, 105000, i);
for (let i = 200; i < 230; i++) result = irWeak.push(85000, 1000, i);
assert.equal(result.status, CONTACT_STATUS.IR_CHANNEL_WEAK);
assert.equal(result.validForHr, false);
assert.equal(result.validForSpo2, false);

console.log('Contact baseline initialization: PASS');
console.log('Sustained optical contact loss detection: PASS', { lostAt, eventStart });
console.log('Stable contact recovery: PASS');
console.log('RED-weak gating preserves HR and blocks SpO2: PASS');
console.log('IR-weak gating blocks HR and SpO2: PASS');

// A short isolated optical dip should not create a sustained loss event.
const transient = new ContactMonitor(100);
for (let i = 0; i < 200; i++) result = transient.push(84000, 104000, i);
for (let i = 200; i < 215; i++) result = transient.push(700, 400, i);
for (let i = 215; i < 240; i++) result = transient.push(84000, 104000, i);
assert.equal(result.status, CONTACT_STATUS.GOOD, 'short dip should recover without a contact-loss event');
console.log('Transient optical dip debounce: PASS');
