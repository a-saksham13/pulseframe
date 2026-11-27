import assert from 'node:assert/strict';
import { decodePpgPacket } from '../docs/js/ble.js';
import { PpgProcessor } from '../docs/js/processor.js';

function putU18(bytes, offset, value) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >> 8) & 0xff;
  bytes[offset + 2] = (value >> 16) & 0x03;
}

const bytes = new Uint8Array(20);
bytes[0] = 0x50;
bytes[1] = 0x01;
bytes[2] = 2;
bytes[3] = 0;
new DataView(bytes.buffer).setUint32(4, 1234, true);
putU18(bytes, 8, 100123);
putU18(bytes, 11, 200234);
putU18(bytes, 14, 100456);
putU18(bytes, 17, 200567);
const decoded = decodePpgPacket(new DataView(bytes.buffer));
assert.equal(decoded.firstSampleIndex, 1234);
assert.deepEqual(decoded.samples, [
  { sampleIndex: 1234, red: 100123, ir: 200234 },
  { sampleIndex: 1235, red: 100456, ir: 200567 }
]);

const processor = new PpgProcessor(100);
let lastMetric = null;
for (let i = 0; i < 1500; i++) {
  const pulse = Math.sin(2 * Math.PI * 1.2 * i / 100)
    + 0.18 * Math.sin(2 * Math.PI * 2.4 * i / 100);
  const result = processor.push(100000 + 120 * pulse, 110000 + 180 * pulse);
  if (result.metric) lastMetric = result.metric;
}
assert.ok(lastMetric, 'processor should produce an estimate after warm-up');
assert.ok(lastMetric.hr >= 65 && lastMetric.hr <= 80, `unexpected candidate HR ${lastMetric.hr}`);
console.log('Protocol decoder test: PASS');
console.log('Synthetic 72 BPM processor test: PASS', lastMetric);
