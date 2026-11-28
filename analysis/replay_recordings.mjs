import fs from 'node:fs';
import path from 'node:path';
import { ContactMonitor } from '../docs/js/contact-monitor.js';
import { analyzePpgWindow } from '../docs/js/processor.js';

function loadCsv(file) {
  const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
  const header = lines.shift().split(',');
  const indexOf = name => header.indexOf(name);
  const idx = indexOf('sample_index');
  const redIdx = indexOf('red');
  const irIdx = indexOf('ir');
  const timeIdx = indexOf('time_s');
  if ([idx, redIdx, irIdx].some(i => i < 0)) {
    throw new Error(`${file}: expected sample_index, red and ir columns`);
  }
  return lines.filter(Boolean).map(line => {
    const cells = line.split(',');
    return {
      sampleIndex: Number(cells[idx]),
      time: timeIdx >= 0 ? Number(cells[timeIdx]) : Number(cells[idx]) / 100,
      red: Number(cells[redIdx]),
      ir: Number(cells[irIdx])
    };
  });
}

function replay(file) {
  const rows = loadCsv(file);
  const monitor = new ContactMonitor(100);
  const transitions = [];
  let previous = null;
  let hrInvalidSamples = 0;
  let spo2InvalidSamples = 0;
  for (const row of rows) {
    const contact = monitor.push(row.red, row.ir, row.sampleIndex);
    if (contact.status !== previous) {
      transitions.push({
        timeSeconds: row.time,
        sampleIndex: row.sampleIndex,
        status: contact.status,
        eventStartSampleIndex: contact.eventStartSampleIndex
      });
      previous = contact.status;
    }
    if (!contact.validForHr) hrInvalidSamples++;
    if (!contact.validForSpo2) spo2InvalidSamples++;
  }

  const red = rows.map(row => row.red);
  const ir = rows.map(row => row.ir);
  const analysis = analyzePpgWindow(red, ir, 100);
  return {
    file: path.basename(file),
    samples: rows.length,
    durationSeconds: rows.length ? rows[rows.length - 1].time : 0,
    contactTransitions: transitions,
    hrInvalidSamples,
    spo2InvalidSamples,
    hr: analysis.hr,
    quality: analysis.quality,
    consensusStatus: analysis.consensusStatus,
    eventAgreement: analysis.eventAgreement,
    spo2Status: analysis.spo2Status,
    ratioQualityEligible: analysis.spo2QualityEligible,
    ratioOfRatios: analysis.ratioOfRatios,
    redLowReturnFraction: analysis.spo2GateDiagnostics?.redLowReturnFraction ?? null,
    irLowReturnFraction: analysis.spo2GateDiagnostics?.irLowReturnFraction ?? null
  };
}

const files = process.argv.slice(2);
if (!files.length) {
  console.error('Usage: node analysis/replay_recordings.mjs file1.csv [file2.csv ...]');
  process.exit(2);
}
for (const file of files) {
  const result = replay(file);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
