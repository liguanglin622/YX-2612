/**
 * All sounds are synthesised live with the Web Audio API: no audio files, no
 * network. The crack is a burst of filtered white noise; the squish is a
 * low-passed noise "wet" layer plus a falling sine.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private muted = false;
  private readonly output = 0.72;

  get isMuted(): boolean {
    return this.muted;
  }

  get isReady(): boolean {
    return this.ctx !== null && this.ctx.state === 'running';
  }

  /** Call from a real user gesture (pointerdown/keydown). */
  async unlock(): Promise<void> {
    if (!this.ctx) {
      const Ctor = window.AudioContext;
      if (!Ctor) return;
      this.ctx = new Ctor();
      const compressor = this.ctx.createDynamicsCompressor();
      compressor.threshold.value = -16;
      compressor.knee.value = 22;
      compressor.ratio.value = 5;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.25;

      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : this.output;
      this.master.connect(compressor);
      compressor.connect(this.ctx.destination);
      this.noise = this.createNoiseBuffer(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        // Autoplay policy still blocked — the next gesture will try again.
      }
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx && this.master) {
      this.master.gain.cancelScheduledValues(this.ctx.currentTime);
      this.master.gain.setTargetAtTime(muted ? 0 : this.output, this.ctx.currentTime, 0.03);
    }
  }

  /** Crisp shell crack: high-passed noise, fast decay, a little low body. */
  playCrack(intensity = 1): void {
    if (!this.ctx || this.muted || !this.noise || !this.master) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const level = Math.min(1.2, Math.max(0.2, intensity));

    this.noiseLayer(now, {
      peak: 0.42 * level,
      attack: 0.001,
      decay: 0.14,
      highpass: 1250,
      lowpass: 12000,
      rate: 1,
    });
    this.noiseLayer(now + 0.004, {
      peak: 0.16 * level,
      attack: 0.001,
      decay: 0.075,
      highpass: 3100,
      lowpass: 15000,
      rate: 1.22,
    });
    this.noiseLayer(now, {
      peak: 0.2 * level,
      attack: 0.002,
      decay: 0.08,
      highpass: 190,
      lowpass: 1100,
      rate: 0.72,
    });

    // A tiny pitched knock makes the crack feel like it has mass.
    const knock = ctx.createOscillator();
    const knockGain = ctx.createGain();
    knock.type = 'sine';
    knock.frequency.setValueAtTime(138, now);
    knock.frequency.exponentialRampToValueAtTime(54, now + 0.1);
    knockGain.gain.setValueAtTime(0.0001, now);
    knockGain.gain.exponentialRampToValueAtTime(0.24 * level, now + 0.002);
    knockGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
    knock.connect(knockGain).connect(this.master);
    knock.start(now);
    knock.stop(now + 0.16);
  }

  /** Soft, wet "捏" feedback while the pulp is grabbed. */
  playSquish(intensity = 0.6): void {
    if (!this.ctx || this.muted || !this.noise || !this.master) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const level = Math.min(1, Math.max(0.15, intensity));

    this.noiseLayer(now, {
      peak: 0.055 * level,
      attack: 0.012,
      decay: 0.24,
      highpass: 110,
      lowpass: 820,
      rate: 0.48,
      q: 2.4,
    });

    const tone = ctx.createOscillator();
    const toneGain = ctx.createGain();
    tone.type = 'sine';
    tone.frequency.setValueAtTime(196, now);
    tone.frequency.exponentialRampToValueAtTime(128, now + 0.18);
    toneGain.gain.setValueAtTime(0.0001, now);
    toneGain.gain.exponentialRampToValueAtTime(0.035 * level, now + 0.02);
    toneGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.26);
    tone.connect(toneGain).connect(this.master);
    tone.start(now);
    tone.stop(now + 0.3);
  }

  /** Bouncy release "boing" when the finger lets go. */
  playRelease(strength = 0.5): void {
    if (!this.ctx || this.muted || !this.master) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const level = Math.min(1, Math.max(0.1, strength));

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(330, now);
    osc.frequency.exponentialRampToValueAtTime(480, now + 0.045);
    osc.frequency.exponentialRampToValueAtTime(176, now + 0.24);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.06 * level, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
    osc.connect(gain).connect(this.master);
    osc.start(now);
    osc.stop(now + 0.33);
  }

  /** Soft UI pop, used when the litchi regrows. */
  playPop(): void {
    if (!this.ctx || this.muted || !this.master) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(440, now);
    osc.frequency.exponentialRampToValueAtTime(210, now + 0.14);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.035, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);
    osc.connect(gain).connect(this.master);
    osc.start(now);
    osc.stop(now + 0.2);
  }

  private noiseLayer(
    when: number,
    options: {
      peak: number;
      attack: number;
      decay: number;
      highpass: number;
      lowpass: number;
      rate: number;
      q?: number;
    },
  ): void {
    if (!this.ctx || !this.noise || !this.master) return;
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = this.noise;
    source.playbackRate.value = options.rate;

    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = options.highpass;
    highpass.Q.value = options.q ?? 0.7;

    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = options.lowpass;
    lowpass.Q.value = options.q ?? 0.7;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, options.peak), when + options.attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + options.attack + options.decay);

    source.connect(highpass).connect(lowpass).connect(gain).connect(this.master);
    source.start(when, Math.random() * 0.4);
    source.stop(when + options.attack + options.decay + 0.03);
    source.onended = () => {
      source.disconnect();
      highpass.disconnect();
      lowpass.disconnect();
      gain.disconnect();
    };
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const duration = 1;
    const buffer = ctx.createBuffer(1, ctx.sampleRate * duration, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i += 1) {
      const white = Math.random() * 2 - 1;
      // A touch of smoothing keeps the noise crunchy instead of harsh.
      last = 0.72 * white + 0.28 * last;
      data[i] = last;
    }
    return buffer;
  }
}
