import assert from 'node:assert/strict';
import { PulseFrameBle } from '../docs/js/ble.js';

function status({
  recordingActive = false,
  archiveCaptureActive = false,
  deviceSessionId = 42,
  archiveWriteFailed = false
} = {}) {
  return {
    recordingActive,
    archiveCaptureActive,
    deviceSessionId,
    archiveWriteFailed
  };
}

function makeBle(statusReads) {
  const ble = new PulseFrameBle({});
  let stopWrites = 0;
  ble.controlCharacteristic = {
    writeValueWithResponse: async payload => {
      assert.equal(payload[0], 0x02, 'Stop must send command 0x02');
      stopWrites++;
    }
  };
  ble.archiveStatusCharacteristic = {};
  let lastStatus = statusReads[0];
  ble.readArchiveStatus = async () => {
    const next = statusReads.length ? statusReads.shift() : lastStatus;
    if (next !== undefined) lastStatus = next;
    return typeof next === 'function' ? next() : next;
  };
  return { ble, getStopWrites: () => stopWrites };
}

// Stop is considered complete only after a post-command read confirms both
// capture flags are clear for the same device session.
{
  const { ble, getStopWrites } = makeBle([
    status({ recordingActive: true }),
    status({ recordingActive: true, archiveCaptureActive: true }),
    status({ recordingActive: false, archiveCaptureActive: false })
  ]);
  const result = await ble.stopStream({ timeoutMs: 100, pollIntervalMs: 1 });
  assert.equal(result.recordingActive, false);
  assert.equal(result.archiveCaptureActive, false);
  assert.equal(getStopWrites(), 1);
}

// A device-side archive write failure is still a confirmed stop state; the
// caller receives the flag and can mark the session as partially saved.
{
  const { ble } = makeBle([
    status({ recordingActive: true, archiveCaptureActive: true }),
    status({ recordingActive: false, archiveCaptureActive: false, archiveWriteFailed: true })
  ]);
  const result = await ble.stopStream({ timeoutMs: 100, pollIntervalMs: 1 });
  assert.equal(result.recordingActive, false);
  assert.equal(result.archiveWriteFailed, true);
}

// If the GATT write reports an error after the peripheral received Stop,
// post-command device status remains authoritative.
{
  const { ble } = makeBle([
    status({ recordingActive: true, archiveCaptureActive: true }),
    status({ recordingActive: false, archiveCaptureActive: false })
  ]);
  ble.controlCharacteristic.writeValueWithResponse = async () => {
    throw new Error('write response lost after command dispatch');
  };
  const result = await ble.stopStream({ timeoutMs: 100, pollIntervalMs: 1 });
  assert.equal(result.recordingActive, false);
  assert.equal(result.archiveCaptureActive, false);
}

// Missing read-back status cannot be mistaken for successful Stop.
{
  const ble = new PulseFrameBle({});
  ble.controlCharacteristic = { writeValueWithResponse: async () => {} };
  await assert.rejects(
    ble.stopStream(),
    /cannot confirm its recording state/i
  );
}

// If device state remains active, Stop times out and does not claim success.
{
  const { ble } = makeBle([
    status({ recordingActive: true, archiveCaptureActive: true }),
    status({ recordingActive: true, archiveCaptureActive: true }),
    status({ recordingActive: true, archiveCaptureActive: true }),
    status({ recordingActive: true, archiveCaptureActive: true })
  ]);
  await assert.rejects(
    ble.stopStream({ timeoutMs: 12, pollIntervalMs: 2 }),
    /Stop was not confirmed.*still report recording active/i
  );
}

// The browser must not silently follow a different session during Stop.
{
  const { ble } = makeBle([
    status({ recordingActive: true, deviceSessionId: 42 }),
    status({ recordingActive: false, deviceSessionId: 43 })
  ]);
  await assert.rejects(
    ble.stopStream({ timeoutMs: 100, pollIntervalMs: 1 }),
    /device session changed/i
  );
}

console.log('Device-confirmed Stop and failure-path tests: PASS');
