/** Procedural, asset-free WebAudio soundscape for LACUNA. */
export class LacunaAudio {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private music: GainNode | null = null;
  private sfx: GainNode | null = null;
  private drone: OscillatorNode[] = [];
  private orbitNodes: AudioNode[] = [];
  private orbitGain: GainNode | null = null;
  private pulseTimer: number | null = null;
  private nextPulse = 0;
  private muted = false;
  private destroyed = false;
  private unavailable = false;
  private readonly gesture = (): void => { void this.unlock(); };

  constructor() {
    if (typeof window === "undefined") return;
    window.addEventListener("pointerdown", this.gesture, { once: true, passive: true });
    window.addEventListener("keydown", this.gesture, { once: true });
  }

  /** Explicitly safe to call from a pointer/keyboard handler. */
  async unlock(): Promise<void> {
    try {
      const ctx = this.ensureContext();
      if (!ctx) return;
      if (ctx.state === "suspended") await ctx.resume();
    } catch {
      this.unavailable = true;
    }
  }

  suspend(): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running") return;
    void ctx.suspend().catch(() => undefined);
  }

  toggleMute(force?: boolean): boolean {
    this.muted = force ?? !this.muted;
    const ctx = this.context;
    if (ctx && this.master) {
      this.master.gain.cancelScheduledValues(ctx.currentTime);
      this.master.gain.setTargetAtTime(this.muted ? 0 : 0.72, ctx.currentTime, 0.025);
    }
    return this.muted;
  }

  orbit(active: boolean, angularSpeed = 0): void {
    const ctx = this.ensureContext();
    const gain = this.orbitGain;
    if (!ctx || !gain) return;
    const intensity = Math.min(1, Math.abs(angularSpeed) / 5);
    gain.gain.cancelScheduledValues(ctx.currentTime);
    gain.gain.setTargetAtTime(active ? 0.018 + intensity * 0.075 : 0, ctx.currentTime, 0.06);
    const oscillator = this.orbitNodes[0];
    const filter = this.orbitNodes[1];
    if (typeof OscillatorNode !== "undefined" && oscillator instanceof OscillatorNode) {
      oscillator.frequency.setTargetAtTime(54 + intensity * 90, ctx.currentTime, 0.08);
    }
    if (typeof BiquadFilterNode !== "undefined" && filter instanceof BiquadFilterNode) {
      filter.frequency.setTargetAtTime(420 + intensity * 1500, ctx.currentTime, 0.08);
    }
  }

  anchor(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    this.tone(196, 392, 0.22, "sine", 0.13, now);
    this.tone(784, 510, 0.14, "triangle", 0.055, now + 0.035);
  }

  dash(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    this.noise(now, 0.2, 0.17, 180, 4200);
    this.tone(92, 440, 0.18, "sawtooth", 0.07, now);
  }

  collapse(kills = 1, charge = 0): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const power = Math.min(1, 0.22 + kills * 0.08 + charge * 0.5);
    this.noise(now, 0.42, power * 0.22, 90, 1900);
    this.tone(170 + kills * 8, 42, 0.48, "sawtooth", power * 0.22, now);
    const count = Math.min(5, 1 + Math.floor(kills / 2));
    for (let i = 0; i < count; i += 1) {
      this.tone(520 + i * 137, 1080 + i * 83, 0.16, "triangle", 0.035, now + i * 0.028);
    }
  }

  hit(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    this.noise(now, 0.11, 0.19, 120, 900);
    this.tone(110, 52, 0.13, "square", 0.12, now);
  }

  upgrade(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [0, 4, 7, 12].forEach((semi, i) => {
      const frequency = 261.63 * 2 ** (semi / 12);
      this.tone(frequency, frequency * 1.015, 0.34, "sine", 0.07, now + i * 0.075);
    });
  }

  gameOver(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [220, 185, 147, 110].forEach((frequency, i) => {
      this.tone(frequency, frequency * 0.48, 0.58, "sawtooth", 0.075, now + i * 0.18);
    });
    this.noise(now + 0.52, 0.75, 0.06, 70, 500);
  }

  destroy(): void {
    this.destroyed = true;
    if (typeof window !== "undefined") {
      window.removeEventListener("pointerdown", this.gesture);
      window.removeEventListener("keydown", this.gesture);
      if (this.pulseTimer !== null) window.clearInterval(this.pulseTimer);
    }
    this.drone.forEach((node) => node.stop());
    const closing = this.context?.close();
    if (closing) void closing.catch(() => undefined);
    this.context = this.master = this.music = this.sfx = this.orbitGain = null;
    this.drone = [];
    this.orbitNodes = [];
  }

  private ensureContext(): AudioContext | null {
    if (this.destroyed || this.unavailable || typeof window === "undefined") return null;
    if (this.context) return this.context;
    const AudioContextClass = window.AudioContext
      ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return null;
    try {
      const ctx = new AudioContextClass();
      this.context = ctx;
      this.master = ctx.createGain();
      this.music = ctx.createGain();
      this.sfx = ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.72;
      this.music.gain.value = 0.42;
      this.sfx.gain.value = 0.82;
      this.music.connect(this.master);
      this.sfx.connect(this.master);
      this.master.connect(ctx.destination);
      this.buildAmbience(ctx);
      return ctx;
    } catch {
      this.unavailable = true;
      this.context = this.master = this.music = this.sfx = this.orbitGain = null;
      return null;
    }
  }

  private buildAmbience(ctx: AudioContext): void {
    if (!this.music) return;
    const droneGain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    droneGain.gain.value = 0.035;
    filter.type = "lowpass";
    filter.frequency.value = 460;
    filter.Q.value = 2.4;
    filter.connect(droneGain).connect(this.music);
    [55, 82.41, 110.9].forEach((frequency, index) => {
      const oscillator = ctx.createOscillator();
      oscillator.type = index === 0 ? "sine" : "triangle";
      oscillator.frequency.value = frequency;
      oscillator.detune.value = index * 4 - 3;
      oscillator.connect(filter);
      oscillator.start();
      this.drone.push(oscillator);
    });

    const orbitOsc = ctx.createOscillator();
    const orbitFilter = ctx.createBiquadFilter();
    this.orbitGain = ctx.createGain();
    orbitOsc.type = "sawtooth";
    orbitOsc.frequency.value = 54;
    orbitFilter.type = "bandpass";
    orbitFilter.frequency.value = 420;
    orbitFilter.Q.value = 1.8;
    this.orbitGain.gain.value = 0;
    orbitOsc.connect(orbitFilter).connect(this.orbitGain).connect(this.sfx!);
    orbitOsc.start();
    this.orbitNodes = [orbitOsc, orbitFilter];

    this.nextPulse = ctx.currentTime + 0.2;
    this.pulseTimer = window.setInterval(() => this.schedulePulses(), 180);
  }

  private schedulePulses(): void {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running") return;
    if (this.nextPulse < ctx.currentTime - 0.4) this.nextPulse = ctx.currentTime;
    let scheduled = 0;
    while (this.nextPulse < ctx.currentTime + 0.6 && scheduled < 4) {
      const step = Math.floor(this.nextPulse * 2.5) % 8;
      const notes = [110, 0, 164.81, 0, 123.47, 220, 0, 146.83];
      const frequency = notes[step];
      if (frequency) this.tone(frequency, frequency * 0.997, 0.42, "sine", 0.022, this.nextPulse, true);
      this.nextPulse += 0.4;
      scheduled += 1;
    }
  }

  private tone(
    from: number,
    to: number,
    duration: number,
    type: OscillatorType,
    volume: number,
    when: number,
    musical = false,
  ): void {
    const ctx = this.context;
    const destination = musical ? this.music : this.sfx;
    if (!ctx || !destination) return;
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(Math.max(20, from), when);
    oscillator.frequency.exponentialRampToValueAtTime(Math.max(20, to), when + duration);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(volume, when + Math.min(0.018, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, when + duration);
    oscillator.connect(gain).connect(destination);
    oscillator.start(when);
    oscillator.stop(when + duration + 0.03);
  }

  private noise(when: number, duration: number, volume: number, low: number, high: number): void {
    const ctx = this.context;
    if (!ctx || !this.sfx) return;
    const length = Math.ceil(ctx.sampleRate * duration);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
    const source = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    source.buffer = buffer;
    filter.type = "bandpass";
    filter.frequency.value = Math.sqrt(low * high);
    filter.Q.value = Math.max(0.2, Math.sqrt(low * high) / Math.max(1, high - low));
    gain.gain.setValueAtTime(volume, when);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + duration);
    source.connect(filter).connect(gain).connect(this.sfx);
    source.start(when);
  }
}

export default LacunaAudio;
