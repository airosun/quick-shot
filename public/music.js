/* Answering music for the host screen: an original 4-bar quiz-show loop, synthesised in the browser (no audio files). */
(function () {
  const BPM = 116, BEAT = 60 / BPM, LOOP = BEAT * 16, RATE = 44100, VOLUME = .5;
  let ctx = null, buffer = null, rendering = null, playing = null, wanted = false;
  const hz = m => 440 * Math.pow(2, (m - 69) / 12);
  function renderLoop() {
    // Two passes are rendered and only the second is looped, so note tails wrap around without a seam.
    const off = new OfflineAudioContext(1, Math.ceil(LOOP * 2 * RATE), RATE);
    const out = off.createDynamicsCompressor(); out.connect(off.destination);
    const noise = off.createBuffer(1, RATE * .1, RATE), nd = noise.getChannelData(0); for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    const note = (t, freq, len, type, vol, cut) => {
      const o = off.createOscillator(), g = off.createGain(), f = off.createBiquadFilter();
      o.type = type; o.frequency.value = freq; f.type = 'lowpass'; f.frequency.value = cut;
      g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + .008); g.gain.exponentialRampToValueAtTime(.0001, t + len);
      o.connect(f).connect(g).connect(out); o.start(t); o.stop(t + len + .02);
    };
    const tick = (t, vol) => {
      const n = off.createBufferSource(), g = off.createGain(), f = off.createBiquadFilter(); n.buffer = noise; f.type = 'highpass'; f.frequency.value = 7000;
      g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0001, t + .05); n.connect(f).connect(g).connect(out); n.start(t); n.stop(t + .07);
    };
    const kick = t => {
      const o = off.createOscillator(), g = off.createGain(); o.frequency.setValueAtTime(120, t); o.frequency.exponentialRampToValueAtTime(42, t + .13);
      g.gain.setValueAtTime(.55, t); g.gain.exponentialRampToValueAtTime(.0001, t + .22); o.connect(g).connect(out); o.start(t); o.stop(t + .24);
    };
    const bars = [{ root: 45, arp: [69, 72, 76, 72] }, { root: 41, arp: [69, 72, 77, 72] }, { root: 38, arp: [69, 74, 77, 74] }, { root: 40, arp: [68, 71, 76, 74] }];
    for (let pass = 0; pass < 2; pass++) bars.forEach((bar, b) => {
      const t0 = pass * LOOP + b * 4 * BEAT;
      for (let i = 0; i < 4; i++) kick(t0 + i * BEAT);
      for (let i = 0; i < 8; i++) { tick(t0 + i * BEAT / 2, i % 2 ? .22 : .1); note(t0 + i * BEAT / 2, hz(bar.root + (i % 4 === 3 ? 12 : 0)), BEAT * .42, 'sawtooth', .22, 520); }
      for (let i = 0; i < 8; i++) if (i !== 3 && i !== 7) note(t0 + i * BEAT / 2, hz(bar.arp[i % 4] + (i > 3 ? 12 : 0)), .34, 'triangle', .2, 3200);
    });
    return off.startRendering();
  }
  function context() { if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)(); if (ctx.state === 'suspended') ctx.resume().catch(() => {}); return ctx; }
  function start() {
    if (playing || !wanted || !buffer) return;
    const c = context(), src = c.createBufferSource(), g = c.createGain();
    src.buffer = buffer; src.loop = true; src.loopStart = LOOP; src.loopEnd = LOOP * 2;
    g.gain.setValueAtTime(.0001, c.currentTime); g.gain.linearRampToValueAtTime(VOLUME, c.currentTime + .15);
    src.connect(g).connect(c.destination); src.start(0, LOOP); playing = { src, g };
  }
  // Built ahead of time so the first buzz starts the music without a delay.
  function prepare() { if (buffer || rendering) return; try { rendering = renderLoop().then(b => { buffer = b; start(); }).catch(() => { rendering = null; }); } catch { /* sound is optional */ } }
  function set(on) {
    if (on === wanted) return; wanted = on;
    try {
      if (on) { context(); prepare(); start(); }
      else if (playing) { const { src, g } = playing, t = ctx.currentTime; playing = null; g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(g.gain.value, t); g.gain.linearRampToValueAtTime(0, t + .25); src.stop(t + .3); }
    } catch { /* sound is optional */ }
  }
  function timeUp() {
    try { const c = context(), t = c.currentTime; [0, .28].forEach(d => { const o = c.createOscillator(), g = c.createGain(); o.type = 'square'; o.frequency.value = d ? 165 : 196; g.gain.setValueAtTime(.16, t + d); g.gain.exponentialRampToValueAtTime(.0001, t + d + .26); o.connect(g).connect(c.destination); o.start(t + d); o.stop(t + d + .28); }); } catch { /* optional */ }
  }
  // Browsers only allow sound after a click on the page.
  document.addEventListener('pointerdown', () => { if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {}); });
  window.qsMusic = { set, prepare, timeUp, get playing() { return !!playing && ctx.state === 'running'; } };
})();
