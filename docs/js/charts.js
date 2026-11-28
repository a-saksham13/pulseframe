function prepareCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const width = Math.max(280, Math.floor(rect.width));
  const height = Math.max(150, Math.floor(rect.height || 190));
  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, width, height };
}

export function drawWaveform(canvas, series, labels = [], emptyMessage = 'Waiting for PPG samples…') {
  if (!canvas) return;
  const { ctx, width, height } = prepareCanvas(canvas);
  const left = 34, right = 10, top = 12, bottom = 22;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#fbfcfd';
  ctx.fillRect(0, 0, width, height);
  ctx.font = '10px system-ui';
  ctx.fillStyle = '#8793a1';
  ctx.strokeStyle = '#e8edf1';
  ctx.lineWidth = 1;

  for (let i = 0; i <= 4; i++) {
    const y = top + plotHeight * i / 4;
    ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(width - right, y); ctx.stroke();
  }
  for (let i = 0; i <= 5; i++) {
    const x = left + plotWidth * i / 5;
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, top + plotHeight); ctx.stroke();
  }

  const nonEmpty = series.filter(item => item.values && item.values.length > 1);
  if (!nonEmpty.length) {
    ctx.fillStyle = '#8995a3';
    ctx.textAlign = 'center';
    ctx.fillText(emptyMessage, width / 2, height / 2);
    return;
  }

  const colors = ['#c77880', '#13866b'];
  nonEmpty.forEach((item, index) => {
    const values = item.values;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = Math.max(1e-9, max - min);
    ctx.beginPath();
    values.forEach((value, i) => {
      const x = left + plotWidth * i / Math.max(1, values.length - 1);
      const y = top + plotHeight - ((value - min) / range) * plotHeight;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = colors[index % colors.length];
    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';
    ctx.stroke();
  });

  ctx.fillStyle = '#8a96a4';
  ctx.textAlign = 'left';
  ctx.fillText(labels[0] || 'Filtered amplitude', 5, 12);
  ctx.textAlign = 'right';
  ctx.fillText(labels[1] || '', width - 8, height - 5);
}

export function drawTrend(canvas, points) {
  if (!canvas) return;
  const { ctx, width, height } = prepareCanvas(canvas);
  const left = 34, right = 12, top = 14, bottom = 27;
  const pw = width - left - right;
  const ph = height - top - bottom;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#fbfcfd'; ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#e8edf1'; ctx.fillStyle = '#8793a1'; ctx.font = '10px system-ui';
  for (let i = 0; i <= 4; i++) {
    const y = top + ph * i / 4;
    ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(width - right, y); ctx.stroke();
  }
  const valid = points.filter(p => Number.isFinite(p.hr));
  if (!valid.length) {
    ctx.textAlign = 'center'; ctx.fillText('No quality-qualified HR estimates yet', width / 2, height / 2);
    return;
  }
  const values = valid.map(p => p.hr);
  const min = Math.min(...values) - 5;
  const max = Math.max(...values) + 5;
  const range = Math.max(10, max - min);
  ctx.beginPath();
  valid.forEach((p, i) => {
    const x = left + pw * (valid.length === 1 ? 0.5 : i / (valid.length - 1));
    const y = top + ph - ((p.hr - min) / range) * ph;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = '#13866b'; ctx.lineWidth = 2; ctx.stroke();
  valid.forEach((p, i) => {
    const x = left + pw * (valid.length === 1 ? 0.5 : i / (valid.length - 1));
    const y = top + ph - ((p.hr - min) / range) * ph;
    ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fillStyle = '#13866b'; ctx.fill();
  });
  ctx.textAlign = 'left'; ctx.fillText(`${Math.round(max)} BPM`, 4, top + 4);
  ctx.fillText(`${Math.round(min)} BPM`, 4, top + ph);
}
