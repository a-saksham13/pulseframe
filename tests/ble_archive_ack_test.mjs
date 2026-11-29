import assert from 'node:assert/strict';
import { PulseFrameBle } from '../docs/js/ble.js';

function ackFrame(recordId, success = true) {
  const frame = new Uint8Array(7);
  frame[0] = 0xA7;
  frame[1] = 0x06;
  new DataView(frame.buffer).setUint32(2, recordId, true);
  frame[6] = success ? 1 : 0;
  return frame;
}

const ble = new PulseFrameBle({});
let commandWritten = false;
ble.archiveControlCharacteristic = {
  writeValueWithResponse: async payload => {
    commandWritten = true;
    assert.equal(payload[0], 0x02);
    assert.equal(new DataView(payload.buffer).getUint32(1, true), 77);
  }
};
ble.archiveSyncing = true;
const pending = ble.writeArchiveAck(77);
await Promise.resolve();
assert.equal(commandWritten, true);
let resolved = false;
pending.then(() => { resolved = true; });
await Promise.resolve();
assert.equal(resolved, false, 'the browser must wait for a device ACK confirmation');
const success = ackFrame(77, true);
ble.handleArchiveValueChanged({ target: { value: new DataView(success.buffer) } });
assert.equal(await pending, true);
assert.equal(ble.pendingArchiveAck, null);
if (ble.archiveSyncTimeout) clearTimeout(ble.archiveSyncTimeout);
ble.archiveSyncTimeout = null;

const failed = new PulseFrameBle({});
failed.archiveControlCharacteristic = { writeValueWithResponse: async () => {} };
failed.archiveSyncing = true;
const failedPending = failed.writeArchiveAck(78);
await Promise.resolve();
const failure = ackFrame(78, false);
failed.handleArchiveValueChanged({ target: { value: new DataView(failure.buffer) } });
await assert.rejects(failedPending, /could not acknowledge/);
if (failed.archiveSyncTimeout) clearTimeout(failed.archiveSyncTimeout);
failed.archiveSyncTimeout = null;

console.log('Browser ACK handshake waits for matching device confirmation: PASS');
