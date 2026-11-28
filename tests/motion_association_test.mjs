import assert from 'node:assert/strict';
import {
  associateNearestMotionSample,
  hasFutureMotionBracket
} from '../docs/js/motion.js';

const history = [
  { elapsedMs: 1000, motionState: 'STATIONARY' },
  { elapsedMs: 1040, motionState: 'LOW_LEVEL_MOTION' },
  { elapsedMs: 1080, motionState: 'WALKING_LIKE' }
];

// The nearest sample can be a future IMU notification; this is why PPG
// association is deferred until the stream has advanced beyond the target.
assert.equal(associateNearestMotionSample(1028, history, 65).elapsedMs, 1040);
assert.equal(associateNearestMotionSample(1062, history, 65).elapsedMs, 1080);
assert.equal(associateNearestMotionSample(1200, history, 65), null);

// At 25 Hz, wait until a sample at least 22 ms after the PPG timestamp has
// arrived so the nearest sample on either side is likely to be present.
assert.equal(hasFutureMotionBracket(1028, 1040, 22), false);
assert.equal(hasFutureMotionBracket(1028, 1080, 22), true);
assert.equal(hasFutureMotionBracket(1028, null, 22), false);
assert.equal(hasFutureMotionBracket(1028, null, 22, true), true);

console.log('M3.0.3 deferred PPG/IMU association tests: PASS');
