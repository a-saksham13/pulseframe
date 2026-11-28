import fs from 'node:fs';
import path from 'node:path';
import { MotionProcessor } from '../../docs/js/motion.js';

function readCsv(file) {
  const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
  const headers = lines.shift().split(',');
  return lines.filter(Boolean).map(line => {
    const cells = line.split(',');
    return Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? '']));
  });
}

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a,b)=>a-b);
  const m = Math.floor(s.length/2);
  return s.length % 2 ? s[m] : (s[m-1]+s[m])/2;
}
function percentile(values, q) {
  if (!values.length) return null;
  const s=[...values].sort((a,b)=>a-b), p=(s.length-1)*q;
  const lo=Math.floor(p), hi=Math.ceil(p);
  return lo===hi?s[lo]:s[lo]+(s[hi]-s[lo])*(p-lo);
}

const inputDir = process.argv[2];
const outputDir = process.argv[3] || './results';
if (!inputDir) throw new Error('Usage: node replay_m3_0_3.mjs <recorded_data_dir> [output_dir]');
fs.mkdirSync(outputDir,{recursive:true});

const summaries=[];
for (let session=25; session<=32; session++) {
  const loc=session<=28?'finger':'nose';
  const file=path.join(inputDir,`pulseframe_${loc}_${session}_imu.csv`);
  const rows=readCsv(file);
  const proc=new MotionProcessor(25);
  let prev=null, missing=0, duplicates=0, calibrations=0;
  const states={}, accel=[], gyro=[], scores=[];
  for (const r of rows) {
    const elapsedMs=Number(r.elapsed_ms);
    if (!Number.isFinite(elapsedMs)) continue;
    if (prev!==null) {
      const delta=elapsedMs-prev;
      if (delta<=0) {duplicates++; continue;}
      if (delta>60) {
        missing += Math.max(1,Math.round(delta/40)-1);
        if (proc.snapshot().baselineStatus==='CALIBRATING') proc.restartCalibration();
        else proc.resetWindow();
      }
    }
    prev=elapsedMs;
    const result=proc.push({
      elapsedMs,
      axMg:Number(r.ax_mg), ayMg:Number(r.ay_mg), azMg:Number(r.az_mg),
      gxDps:Number(r.gx_dps), gyDps:Number(r.gy_dps), gzDps:Number(r.gz_dps)
    });
    if (result.baselineStatus==='CALIBRATED' && !calibrations) calibrations=elapsedMs;
    if (result.state) states[result.state]=(states[result.state]||0)+1;
    if (Number.isFinite(result.accelDynamicRmsMg)) accel.push(result.accelDynamicRmsMg);
    if (Number.isFinite(result.gyroDynamicRmsDps)) gyro.push(result.gyroDynamicRmsDps);
    if (Number.isFinite(result.motionScore)) scores.push(result.motionScore);
  }
  const final=proc.snapshot();
  const ppgFile=path.join(inputDir,`pulseframe_${loc}_${session}.csv`);
  const ppg=readCsv(ppgFile);
  const imuElapsed=rows.map(r=>Number(r.elapsed_ms)).filter(Number.isFinite);
  const ppgTimes=ppg.map(r=>Number(r.relative_time_s)*1000+Number(r.ppg_stream_offset_ms)).filter(Number.isFinite);
  let align=[];
  for (const t of ppgTimes) {
    let lo=0,hi=imuElapsed.length;
    while(lo<hi){const mid=(lo+hi)>>1;if(imuElapsed[mid]<t)lo=mid+1;else hi=mid;}
    let best=Infinity;
    if(lo<imuElapsed.length) best=Math.min(best,Math.abs(imuElapsed[lo]-t));
    if(lo>0) best=Math.min(best,Math.abs(imuElapsed[lo-1]-t));
    align.push(best);
  }
  const aligned=align.filter(x=>x<=65).length;
  const summary={
    session,location:loc,condition:({25:'rest',26:'head_movement',27:'walking',28:'recovery',29:'rest',30:'head_movement',31:'walking',32:'recovery'})[session],
    ppgSamples:ppg.length,imuSamples:rows.length,missingImuSamples:missing,duplicateImuSamples:duplicates,
    baselineStatus:final.baselineStatus,baseline:final.baseline,
    stationaryAccelLimitMg:final.stationaryAccelLimitMg,stationaryGyroLimitDps:final.stationaryGyroLimitDps,
    stateCounts:states,
    accelRmsMedianMg:median(accel),accelRmsP95Mg:percentile(accel,.95),
    gyroRmsMedianDps:median(gyro),gyroRmsP95Dps:percentile(gyro,.95),
    motionScoreMedian:median(scores),
    alignmentCoveragePct:ppg.length?100*aligned/ppg.length:null,
    alignmentAgeMedianMs:median(align),alignmentAgeP95Ms:percentile(align,.95),
    alignmentAgeMaxMs:align.length?Math.max(...align):null
  };
  summaries.push(summary);
  console.log(`${session} ${loc}/${summary.condition}: baseline=${summary.baselineStatus}, thresholds=${summary.stationaryAccelLimitMg.toFixed(2)}mg/${summary.stationaryGyroLimitDps.toFixed(3)}dps, states=${JSON.stringify(states)}, nearest align=${summary.alignmentCoveragePct.toFixed(1)}%`);
}
fs.writeFileSync(path.join(outputDir,'m3_0_3_replay_summary.json'),JSON.stringify({version:'M3.0.3',sessions:summaries},null,2));
const csvHeaders=['session','location','condition','ppg_samples','imu_samples','missing_imu_samples','baseline_status','stationary_accel_limit_mg','stationary_gyro_limit_dps','stationary','low_level_motion','general_motion','walking_like','alignment_coverage_pct','alignment_age_median_ms','alignment_age_p95_ms','alignment_age_max_ms'];
const csv=[csvHeaders.join(',')];
for(const s of summaries){
 const sc=s.stateCounts;
 csv.push([s.session,s.location,s.condition,s.ppgSamples,s.imuSamples,s.missingImuSamples,s.baselineStatus,s.stationaryAccelLimitMg,s.stationaryGyroLimitDps,sc.STATIONARY||0,sc.LOW_LEVEL_MOTION||0,sc.GENERAL_MOTION||0,sc.WALKING_LIKE||0,s.alignmentCoveragePct,s.alignmentAgeMedianMs,s.alignmentAgeP95Ms,s.alignmentAgeMaxMs].join(','));
}
fs.writeFileSync(path.join(outputDir,'m3_0_3_replay_summary.csv'),csv.join('\n')+'\n');
