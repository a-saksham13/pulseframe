import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const archive = await readFile(new URL('../firmware/PulseFrame_ESP32C3/OfflineArchive.h', import.meta.url), 'utf8');
const partitions = await readFile(new URL('../firmware/PulseFrame_ESP32C3/partitions.csv', import.meta.url), 'utf8');

function constant(name) {
  const match = archive.match(new RegExp(`static constexpr (?:uint16_t|size_t) ${name} = ([0-9]+);`));
  assert.ok(match, `missing OfflineArchive constant ${name}`);
  return Number(match[1]);
}
function partitionSize(name) {
  const row = partitions.split(/\r?\n/).find(line => new RegExp(`^\\s*${name}\\s*,`).test(line));
  assert.ok(row, `missing partition ${name}`);
  const fields = row.split(',').map(item => item.trim());
  return Number(fields[4]);
}

const header = constant('HEADER_BYTES');
const rawSlots = constant('RAW_SLOTS');
const rawBytes = constant('RAW_SLOT_BYTES');
const mediumSlots = constant('MEDIUM_SLOTS');
const mediumBytes = constant('MEDIUM_SLOT_BYTES');
const minuteSlots = constant('MINUTE_SLOTS');
const hourSlots = constant('HOUR_SLOTS');
const daySlots = constant('DAY_SLOTS');
const summaryBytes = constant('SUMMARY_SLOT_BYTES');
const stageBytes = constant('DAY_STAGE_SLOT_BYTES');
const partitionBytes = partitionSize('spiffs');
const ringBytes = rawSlots * rawBytes + mediumSlots * mediumBytes +
  (minuteSlots + hourSlots + daySlots) * summaryBytes + stageBytes;

assert.ok(ringBytes <= partitionBytes, `ring files (${ringBytes}) exceed LittleFS partition (${partitionBytes})`);
assert.equal(rawSlots * 10, 300, 'raw tier should retain five minutes of 10-second blocks');
assert.equal(mediumSlots * 10, 1800, 'medium tier should retain 30 minutes of 10-second blocks');
assert.ok(1000 * 6 + 250 * 16 <= rawBytes - header, 'worst-case raw payload must fit its slot');
assert.ok(Math.ceil(1000 / 4) * 4 + Math.ceil(250 / 5) * 16 <= mediumBytes - header, 'worst-case medium payload must fit its slot');
assert.ok(56 <= summaryBytes - header, 'summary payload must fit its slot');
assert.match(archive, /RECORD_ID_RESERVATION_SIZE = 128/);
assert.match(archive, /writeDayStage/);
assert.match(archive, /recoverStagedDayRecord/);

console.log(`Offline archive capacity: PASS (${ringBytes} / ${partitionBytes} bytes allocated; ${partitionBytes - ringBytes} bytes spare)`);
