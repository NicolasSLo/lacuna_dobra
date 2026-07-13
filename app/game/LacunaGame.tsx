"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { LacunaAudio } from "./audio";
import {
  clamp,
  dist,
  findTrailSelfIntersection,
  nearestPointOnSegment,
  normalize,
  pointInPolygon,
  polygonArea,
  SeededRng,
  type Vec2,
} from "./geometry";

const WORLD_W = 1600;
const WORLD_H = 900;
const FIXED_STEP = 1 / 60;
const MAX_ENEMIES = 52;
const SAVE_KEY = "lacuna-dobra-save-v2";
const PALETTE = {
  void: "#050611",
  cyan: "#55f6ff",
  amber: "#ffc857",
  coral: "#ff526f",
  violet: "#a66cff",
  mint: "#65ffb8",
  white: "#f4ffff",
};

type Mode = "title" | "playing" | "paused" | "upgrading" | "gameover" | "victory";
type EnemyKind = "seeker" | "skimmer" | "needle" | "cutter" | "bulwark" | "boss";
type ParticleKind = "spark" | "shard" | "smoke";

interface TrailPoint extends Vec2 {
  born: number;
}

interface Enemy extends Vec2 {
  id: number;
  kind: EnemyKind;
  vx: number;
  vy: number;
  r: number;
  hp: number;
  maxHp: number;
  age: number;
  phase: number;
  cooldown: number;
  dead: boolean;
  value: number;
}

interface Projectile extends Vec2 {
  vx: number;
  vy: number;
  r: number;
  life: number;
  hostile: boolean;
  dead: boolean;
  color: string;
}

interface Particle extends Vec2 {
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
  spin: number;
  rotation: number;
  kind: ParticleKind;
}

interface Shockwave extends Vec2 {
  life: number;
  maxLife: number;
  radius: number;
  maxRadius: number;
  color: string;
}

interface CollapseGhost {
  points: Vec2[];
  life: number;
  maxLife: number;
  color: string;
}

interface Player extends Vec2 {
  vx: number;
  vy: number;
  r: number;
  stability: number;
  maxStability: number;
  invulnerable: number;
  dashCooldown: number;
  dashTime: number;
  orbiting: boolean;
  anchor: Vec2;
  lastOrbitAngle: number;
  angularTravel: number;
  orbitSign: number;
  orbitTrailStart: number;
  trail: TrailPoint[];
}

interface Upgrade {
  id: string;
  icon: string;
  name: string;
  description: string;
  tag: string;
  apply: (engine: GameEngine) => void;
}

interface Snapshot {
  mode: Mode;
  score: number;
  highScore: number;
  combo: number;
  style: string;
  stability: number;
  maxStability: number;
  dash: number;
  threat: number;
  elapsed: number;
  kills: number;
  bestCombo: number;
  biggestLoop: number;
  rank: string;
  muted: boolean;
  bossHp: number;
  bossMaxHp: number;
  upgrades: Upgrade[];
}

interface EngineCallbacks {
  onSnapshot: (snapshot: Snapshot) => void;
}

interface SaveData {
  version: 2;
  highScore: number;
  muted: boolean;
  runs: number;
}

const defaultSnapshot: Snapshot = {
  mode: "title",
  score: 0,
  highScore: 0,
  combo: 1,
  style: "CALMO",
  stability: 3,
  maxStability: 3,
  dash: 1,
  threat: 0,
  elapsed: 0,
  kills: 0,
  bestCombo: 1,
  biggestLoop: 0,
  rank: "—",
  muted: false,
  bossHp: 0,
  bossMaxHp: 0,
  upgrades: [],
};

function styleName(combo: number): string {
  if (combo >= 7) return "IMPOSSÍVEL";
  if (combo >= 5.4) return "SINGULAR";
  if (combo >= 3.8) return "FENDA";
  if (combo >= 2.1) return "FLUXO";
  return "CALMO";
}

function rankFor(score: number, elapsed: number): string {
  const pace = score / Math.max(30, elapsed);
  if (pace > 1100) return "S";
  if (pace > 620) return "A";
  if (pace > 300) return "B";
  if (pace > 130) return "C";
  return "D";
}

function formatScore(value: number): string {
  return Math.floor(value).toLocaleString("pt-BR", { maximumFractionDigits: 0 });
}

function formatTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  return `${minutes}:${rest.toString().padStart(2, "0")}`;
}

function circleTouchesPolygon(point: Vec2, radius: number, polygon: readonly Vec2[]): boolean {
  if (pointInPolygon(point, polygon)) return true;
  for (let i = 0; i < polygon.length; i += 1) {
    const edgeStart = polygon[i];
    const edgeEnd = polygon[(i + 1) % polygon.length];
    if (dist(point, nearestPointOnSegment(point, edgeStart, edgeEnd)) <= radius) return true;
  }
  return false;
}

const UPGRADES: Upgrade[] = [
  {
    id: "memory",
    icon: "◌",
    name: "Memória Longa",
    description: "Seu rastro persiste 1,1 s a mais. Loops extensos se tornam possíveis.",
    tag: "TRAJETÓRIA",
    apply: (g) => { g.trailLife += 1.1; },
  },
  {
    id: "horizon",
    icon: "◎",
    name: "Horizonte Denso",
    description: "A dobra estabiliza órbitas mais rápido e também puxa ameaças próximas.",
    tag: "GRAVIDADE +28%",
    apply: (g) => { g.gravity *= 1.28; },
  },
  {
    id: "prism",
    icon: "◇",
    name: "Prisma Reverso",
    description: "Projéteis capturados renascem como fragmentos que caçam inimigos.",
    tag: "+3 FRAGMENTOS",
    apply: (g) => { g.bonusShards += 3; },
  },
  {
    id: "echo",
    icon: "≈",
    name: "Eco Topológico",
    description: "Todo colapso tem chance de reverberar uma segunda vez.",
    tag: "RESSONÂNCIA 32%",
    apply: (g) => { g.echoChance += 0.32; },
  },
  {
    id: "razor",
    icon: "⌁",
    name: "Fio Navalha",
    description: "A borda do polígono ignora blindagem e causa dano adicional.",
    tag: "+1 DANO",
    apply: (g) => { g.edgeDamage += 1; },
  },
  {
    id: "stitch",
    icon: "↯",
    name: "Costura Fantasma",
    description: "O salto de fase grava um segmento sólido no rastro.",
    tag: "FASE TECELÃ",
    apply: (g) => { g.dashStitches = true; },
  },
  {
    id: "sanctuary",
    icon: "✦",
    name: "Santuário",
    description: "Colapsos com 5 ou mais alvos aceleram a fase e podem restaurar estabilidade.",
    tag: "RECUPERAÇÃO",
    apply: (g) => { g.sanctuary = true; },
  },
  {
    id: "glass",
    icon: "△",
    name: "Motor de Vidro",
    description: "Muito mais velocidade e pontuação, ao custo de uma estabilidade máxima.",
    tag: "RISCO × RECOMPENSA",
    apply: (g) => {
      g.speedMultiplier *= 1.34;
      g.scoreMultiplier *= 1.42;
      g.player.maxStability = Math.max(1, g.player.maxStability - 1);
      g.player.stability = Math.min(g.player.stability, g.player.maxStability);
    },
  },
  {
    id: "compression",
    icon: "⊙",
    name: "Compressão",
    description: "Loops compactos acumulam carga extra e explodem com maior intensidade.",
    tag: "ÁREA PEQUENA +60%",
    apply: (g) => { g.compression += 0.6; },
  },
];

class GameEngine {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly callbacks: EngineCallbacks;
  readonly rng = new SeededRng(0x1ac00a);
  readonly visualRng = new SeededRng(0xc05f371c);
  readonly audio = new LacunaAudio();
  readonly resizeObserver: ResizeObserver;

  mode: Mode = "title";
  player: Player;
  enemies: Enemy[] = [];
  projectiles: Projectile[] = [];
  particles: Particle[] = [];
  shockwaves: Shockwave[] = [];
  collapseGhosts: CollapseGhost[] = [];
  stars: Array<Vec2 & { z: number; size: number; twinkle: number }> = [];
  aim: Vec2 = { x: WORLD_W * 0.68, y: WORLD_H * 0.5 };

  score = 0;
  highScore = 0;
  combo = 1;
  comboTimer = 0;
  bestCombo = 1;
  biggestLoop = 0;
  kills = 0;
  elapsed = 0;
  threat = 0;
  spawnTimer = 0;
  nextUpgrade = 34;
  bossSpawned = false;
  bossDefeated = false;
  openingWavePending = true;
  nextEnemyId = 1;
  worldTime = 0;
  renderTime = 0;
  hitStop = 0;
  shake = 0;
  flash = 0;
  lastSnapshotAt = 0;
  muted = false;
  runs = 0;

  trailLife = 3.2;
  gravity = 1;
  bonusShards = 0;
  echoChance = 0;
  edgeDamage = 0;
  dashStitches = false;
  sanctuary = false;
  speedMultiplier = 1;
  scoreMultiplier = 1;
  compression = 0;
  acquired = new Set<string>();

  width = 1;
  height = 1;
  dpr = 1;
  viewScale = 1;
  viewX = 0;
  viewY = 0;
  cameraX = WORLD_W * 0.5;
  portraitView = false;
  reducedMotion = false;
  raf = 0;
  previousFrame = 0;
  accumulator = 0;
  destroyed = false;
  pointerId: number | null = null;

  constructor(canvas: HTMLCanvasElement, callbacks: EngineCallbacks) {
    this.canvas = canvas;
    const context = canvas.getContext("2d", { alpha: false, desynchronized: true });
    if (!context) throw new Error("Canvas 2D indisponível");
    this.ctx = context;
    this.callbacks = callbacks;
    this.player = this.freshPlayer();
    this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.readSave();
    this.audio.toggleMute(this.muted);

    for (let i = 0; i < 210; i += 1) {
      this.stars.push({
        x: this.rng.float(0, WORLD_W),
        y: this.rng.float(0, WORLD_H),
        z: this.rng.float(0.18, 1),
        size: this.rng.float(0.45, 1.7),
        twinkle: this.rng.float(0, Math.PI * 2),
      });
    }

    this.resizeObserver = new ResizeObserver(this.resize);
    this.resizeObserver.observe(canvas);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerUp);
    canvas.addEventListener("contextmenu", this.onContextMenu);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    this.resize();
    this.emitSnapshot(true);
    this.raf = requestAnimationFrame(this.frame);
  }

  freshPlayer(): Player {
    return {
      x: WORLD_W * 0.48,
      y: WORLD_H * 0.55,
      vx: 260,
      vy: -30,
      r: 12,
      stability: 3,
      maxStability: 3,
      invulnerable: 0,
      dashCooldown: 0,
      dashTime: 0,
      orbiting: false,
      anchor: { x: WORLD_W * 0.62, y: WORLD_H * 0.5 },
      lastOrbitAngle: 0,
      angularTravel: 0,
      orbitSign: 1,
      orbitTrailStart: 0,
      trail: [],
    };
  }

  readSave(): void {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<SaveData>;
      if (parsed.version !== 2) return;
      this.highScore = Math.max(0, Number(parsed.highScore) || 0);
      this.muted = Boolean(parsed.muted);
      this.runs = Math.max(0, Number(parsed.runs) || 0);
    } catch {
      // Storage can be unavailable in private browsing; the game remains playable.
    }
  }

  writeSave(): void {
    try {
      const data: SaveData = { version: 2, highScore: this.highScore, muted: this.muted, runs: this.runs };
      localStorage.setItem(SAVE_KEY, JSON.stringify(data));
    } catch {
      // Non-essential persistence.
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObserver.disconnect();
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    this.canvas.removeEventListener("pointerdown", this.onPointerDown);
    this.canvas.removeEventListener("pointerup", this.onPointerUp);
    this.canvas.removeEventListener("pointercancel", this.onPointerUp);
    this.canvas.removeEventListener("contextmenu", this.onContextMenu);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.audio.destroy();
  }

  resize = (): void => {
    const rect = this.canvas.getBoundingClientRect();
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);
    const pixelBudgetDpr = Math.sqrt(4_000_000 / Math.max(1, this.width * this.height));
    this.dpr = Math.min(2, window.devicePixelRatio || 1, Math.max(0.72, pixelBudgetDpr));
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.portraitView = this.width / this.height < 1.05;
    this.viewScale = this.portraitView
      ? this.height / WORLD_H
      : Math.min(this.width / WORLD_W, this.height / WORLD_H);
    this.updateView(true);
  };

  updateView(immediate = false): void {
    if (!this.portraitView) {
      this.viewX = (this.width - WORLD_W * this.viewScale) * 0.5;
      this.viewY = (this.height - WORLD_H * this.viewScale) * 0.5;
      return;
    }
    const targetX = this.mode === "title" ? WORLD_W * 0.64 : this.player.x;
    this.cameraX = immediate ? targetX : this.cameraX + (targetX - this.cameraX) * 0.11;
    this.viewX = clamp(this.width * 0.5 - this.cameraX * this.viewScale, this.width - WORLD_W * this.viewScale, 0);
    this.viewY = 0;
  }

  pointerToWorld(event: PointerEvent): Vec2 {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: clamp(((event.clientX - rect.left) - this.viewX) / this.viewScale, 0, WORLD_W),
      y: clamp(((event.clientY - rect.top) - this.viewY) / this.viewScale, 0, WORLD_H),
    };
  }

  onPointerMove = (event: PointerEvent): void => {
    this.aim = this.pointerToWorld(event);
  };

  onPointerDown = (event: PointerEvent): void => {
    this.canvas.focus({ preventScroll: true });
    this.aim = this.pointerToWorld(event);
    void this.audio.unlock();
    if (this.mode !== "playing") return;
    if (event.pointerType === "touch") return;
    if (event.button === 2) {
      this.dash();
      return;
    }
    if (event.button !== 0 || this.pointerId !== null) return;
    this.pointerId = event.pointerId;
    this.canvas.setPointerCapture(event.pointerId);
    this.beginOrbit(this.aim);
  };

  onPointerUp = (event: PointerEvent): void => {
    if (this.pointerId !== event.pointerId) return;
    this.pointerId = null;
    if (this.canvas.hasPointerCapture(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId);
    this.endOrbit();
  };

  onContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };

  onKeyDown = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement | null;
    const interactiveTarget = target?.closest("button, a, input, select, textarea, [contenteditable='true']");
    if (interactiveTarget && (event.code === "Enter" || event.code === "Space")) return;
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.code)) {
      event.preventDefault();
    }
    if (event.repeat && event.code !== "KeyW" && event.code !== "KeyA" && event.code !== "KeyS" && event.code !== "KeyD") return;
    if (event.code === "Space") this.dash();
    if (event.code === "Escape" || event.code === "KeyP") this.togglePause();
    if (event.code === "Enter") {
      if (this.mode === "title" || this.mode === "gameover" || this.mode === "victory") this.startRun();
      else if (this.mode === "paused") this.togglePause();
    }
    if (this.mode === "upgrading" && /^Digit[123]$/.test(event.code)) {
      const index = Number(event.code.at(-1)) - 1;
      const upgrade = this.currentUpgradeChoices[index];
      if (upgrade) this.chooseUpgrade(upgrade.id);
    }
  };

  onKeyUp = (): void => {};

  onBlur = (): void => {
    this.pointerId = null;
    this.endOrbit();
    if (this.mode === "playing") this.setMode("paused");
  };

  onVisibilityChange = (): void => {
    if (document.hidden) {
      this.audio.suspend();
      if (this.mode === "playing") this.setMode("paused");
    }
  };

  frame = (timestamp: number): void => {
    if (this.destroyed) return;
    if (!this.previousFrame) this.previousFrame = timestamp;
    const delta = Math.min(0.1, (timestamp - this.previousFrame) / 1000);
    this.previousFrame = timestamp;
    this.renderTime += delta;
    this.accumulator += delta;
    let steps = 0;
    while (this.accumulator >= FIXED_STEP && steps < 5) {
      this.update(FIXED_STEP);
      this.accumulator -= FIXED_STEP;
      steps += 1;
    }
    if (steps === 5) this.accumulator = 0;
    this.render();
    this.raf = requestAnimationFrame(this.frame);
  };

  setMode(mode: Mode): void {
    this.mode = mode;
    if (mode !== "playing") this.endOrbit();
    if (mode === "playing") void this.audio.unlock();
    if (mode === "paused") this.audio.suspend();
    if (mode === "paused" || mode === "upgrading") {
      this.shake = 0;
      this.flash = 0;
    }
    this.emitSnapshot(true);
  }

  currentUpgradeChoices: Upgrade[] = [];

  emitSnapshot(force = false): void {
    if (!force && this.renderTime - this.lastSnapshotAt < 0.1) return;
    this.lastSnapshotAt = this.renderTime;
    const boss = this.enemies.find((enemy) => enemy.kind === "boss" && !enemy.dead);
    this.callbacks.onSnapshot({
      mode: this.mode,
      score: Math.floor(this.score),
      highScore: Math.floor(this.highScore),
      combo: this.combo,
      style: styleName(this.combo),
      stability: this.player.stability,
      maxStability: this.player.maxStability,
      dash: 1 - clamp(this.player.dashCooldown / 2.8, 0, 1),
      threat: this.threat,
      elapsed: this.elapsed,
      kills: this.kills,
      bestCombo: this.bestCombo,
      biggestLoop: this.biggestLoop,
      rank: rankFor(this.score, this.elapsed),
      muted: this.muted,
      bossHp: boss?.hp ?? 0,
      bossMaxHp: boss?.maxHp ?? 0,
      upgrades: this.currentUpgradeChoices,
    });
  }

  startRun(): void {
    void this.audio.unlock();
    this.runs += 1;
    this.player = this.freshPlayer();
    this.enemies = [];
    this.projectiles = [];
    this.particles = [];
    this.shockwaves = [];
    this.collapseGhosts = [];
    this.score = 0;
    this.combo = 1;
    this.comboTimer = 0;
    this.bestCombo = 1;
    this.biggestLoop = 0;
    this.kills = 0;
    this.elapsed = 0;
    this.threat = 0;
    this.spawnTimer = 4.5;
    this.nextUpgrade = 34;
    this.bossSpawned = false;
    this.bossDefeated = false;
    this.openingWavePending = true;
    this.hitStop = 0;
    this.shake = 0;
    this.flash = 0;
    this.currentUpgradeChoices = [];
    this.acquired.clear();
    this.trailLife = 3.2;
    this.gravity = 1;
    this.bonusShards = 0;
    this.echoChance = 0;
    this.edgeDamage = 0;
    this.dashStitches = false;
    this.sanctuary = false;
    this.speedMultiplier = 1;
    this.scoreMultiplier = 1;
    this.compression = 0;
    this.aim = { x: WORLD_W * 0.66, y: WORLD_H * 0.5 };
    this.player.invulnerable = 2;
    this.writeSave();
    this.setMode("playing");
  }

  togglePause(): void {
    if (this.mode === "playing") this.setMode("paused");
    else if (this.mode === "paused") this.setMode("playing");
  }

  toggleMute(): void {
    this.muted = this.audio.toggleMute();
    this.writeSave();
    this.emitSnapshot(true);
  }

  beginOrbit(point = this.aim): void {
    if (this.mode !== "playing" || this.player.dashTime > 0) return;
    const d = dist(this.player, point);
    if (d < 45) {
      const direction = normalize({ x: point.x - this.player.x, y: point.y - this.player.y }, { x: 1, y: 0 });
      point = { x: this.player.x + direction.x * 90, y: this.player.y + direction.y * 90 };
    }
    this.player.orbiting = true;
    this.player.anchor = { ...point };
    this.player.lastOrbitAngle = Math.atan2(this.player.y - point.y, this.player.x - point.x);
    this.player.angularTravel = 0;
    this.player.orbitTrailStart = Math.max(0, this.player.trail.length - 1);
    if (this.openingWavePending) {
      this.openingWavePending = false;
      for (let i = 0; i < 6; i += 1) {
        const angle = (i / 6) * Math.PI * 2;
        this.spawnEnemy("seeker", {
          x: point.x + Math.cos(angle) * 76,
          y: point.y + Math.sin(angle) * 76,
        });
      }
    }
    const radial = normalize({ x: point.x - this.player.x, y: point.y - this.player.y });
    const tangentA = { x: -radial.y, y: radial.x };
    const tangentB = { x: radial.y, y: -radial.x };
    const dotA = tangentA.x * this.player.vx + tangentA.y * this.player.vy;
    const dotB = tangentB.x * this.player.vx + tangentB.y * this.player.vy;
    this.player.orbitSign = dotA >= dotB ? 1 : -1;
    this.audio.anchor();
    this.spawnShockwave(point.x, point.y, PALETTE.amber, 150, 0.45);
  }

  beginOrbitAtAim(): void {
    this.beginOrbit(this.aim);
  }

  endOrbit(): void {
    if (!this.player.orbiting) return;
    this.player.orbiting = false;
    this.audio.orbit(false, 0);
  }

  dash(): void {
    if (this.mode !== "playing" || this.player.dashCooldown > 0 || this.player.dashTime > 0) return;
    void this.audio.unlock();
    const before = { x: this.player.x, y: this.player.y };
    const direction = normalize(
      { x: this.aim.x - this.player.x, y: this.aim.y - this.player.y },
      normalize({ x: this.player.vx, y: this.player.vy }, { x: 1, y: 0 }),
    );
    this.endOrbit();
    this.player.vx = direction.x * 1050 * this.speedMultiplier;
    this.player.vy = direction.y * 1050 * this.speedMultiplier;
    this.player.dashTime = 0.16;
    this.player.dashCooldown = 2.8;
    this.player.invulnerable = Math.max(this.player.invulnerable, 0.22);
    if (this.dashStitches) {
      this.player.trail.push({ ...before, born: this.worldTime });
      this.player.trail.push({ x: before.x + direction.x * 90, y: before.y + direction.y * 90, born: this.worldTime });
    }
    this.audio.dash();
    this.shake = Math.max(this.shake, 5);
    for (let i = 0; i < 24; i += 1) {
      const angle = Math.atan2(-direction.y, -direction.x) + this.rng.float(-0.45, 0.45);
      const speed = this.rng.float(90, 520);
      this.addParticle(before.x, before.y, Math.cos(angle) * speed, Math.sin(angle) * speed, PALETTE.cyan, "spark", this.rng.float(1, 3.5), this.rng.float(0.25, 0.7));
    }
  }

  offerUpgrades(): void {
    const pool = UPGRADES.filter((upgrade) => !this.acquired.has(upgrade.id));
    const source = pool.length >= 3 ? pool : UPGRADES;
    this.currentUpgradeChoices = this.rng.shuffle(source).slice(0, 3);
    this.setMode("upgrading");
  }

  chooseUpgrade(id: string): void {
    if (this.mode !== "upgrading") return;
    const upgrade = this.currentUpgradeChoices.find((choice) => choice.id === id);
    if (!upgrade) return;
    upgrade.apply(this);
    this.acquired.add(upgrade.id);
    this.currentUpgradeChoices = [];
    this.audio.upgrade();
    this.spawnShockwave(this.player.x, this.player.y, PALETTE.mint, 320, 0.8);
    this.setMode("playing");
  }

  update(dt: number): void {
    if (this.mode === "title") {
      this.updateAmbient(dt);
      return;
    }
    if (this.mode !== "playing") {
      this.flash = Math.max(0, this.flash - dt * 3.5);
      this.shake = Math.max(0, this.shake - dt * 22);
      this.updateEffects(dt * 0.12);
      return;
    }
    if (this.hitStop > 0) {
      this.hitStop -= dt;
      this.updateEffects(dt * 0.18);
      return;
    }

    this.worldTime += dt;
    this.elapsed += dt;
    this.threat = clamp(this.elapsed / 132, 0, 1);
    this.flash = Math.max(0, this.flash - dt * 3.5);
    this.shake = Math.max(0, this.shake - dt * 22);
    this.player.invulnerable = Math.max(0, this.player.invulnerable - dt);
    this.player.dashCooldown = Math.max(0, this.player.dashCooldown - dt);
    this.player.dashTime = Math.max(0, this.player.dashTime - dt);

    if (this.comboTimer > 0) this.comboTimer -= dt;
    else this.combo = Math.max(1, this.combo - dt * 0.72);

    this.updatePlayer(dt);
    this.updateEnemies(dt);
    this.updateProjectiles(dt);
    this.updateEffects(dt);

    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0 && !this.bossSpawned && this.enemies.length < MAX_ENEMIES) {
      this.spawnTimer = Math.max(0.62, 1.45 - this.threat * 0.83) * this.rng.float(0.82, 1.18);
      const count = this.elapsed > 70 && this.rng.next() < 0.12 * this.threat ? 2 : 1;
      for (let i = 0; i < count; i += 1) this.spawnByThreat();
    }

    if (!this.bossSpawned && (this.elapsed >= 150 || this.score >= 115000)) this.spawnBoss();
    if (this.elapsed >= this.nextUpgrade && !this.bossSpawned) {
      this.nextUpgrade += 38;
      this.offerUpgrades();
    }

    this.enemies = this.enemies.filter((enemy) => !enemy.dead);
    this.projectiles = this.projectiles.filter((projectile) => !projectile.dead && projectile.life > 0);
    if (this.particles.length > 850) this.particles.splice(0, this.particles.length - 850);
    if (this.bossDefeated && this.mode === "playing") {
      this.endRun(true);
      return;
    }
    this.emitSnapshot();
  }

  updateAmbient(dt: number): void {
    this.updateEffects(dt);
    if (this.particles.length < 80 && this.rng.next() < dt * 8) {
      const angle = this.renderTime * 0.45 + this.rng.float(-1, 1);
      const radius = this.rng.float(80, 300);
      const x = WORLD_W * 0.64 + Math.cos(angle) * radius;
      const y = WORLD_H * 0.5 + Math.sin(angle) * radius * 0.55;
      this.addParticle(x, y, -Math.sin(angle) * 24, Math.cos(angle) * 24, this.rng.next() > 0.5 ? PALETTE.cyan : PALETTE.violet, "spark", 1.2, 2.4);
    }
  }

  updatePlayer(dt: number): void {
    const player = this.player;
    const previous = { x: player.x, y: player.y };
    if (player.dashTime <= 0) {
      if (player.orbiting) {
        const toAnchor = { x: player.anchor.x - player.x, y: player.anchor.y - player.y };
        const distance = Math.max(1, Math.hypot(toAnchor.x, toAnchor.y));
        const radial = { x: toAnchor.x / distance, y: toAnchor.y / distance };
        const tangent = player.orbitSign > 0
          ? { x: -radial.y, y: radial.x }
          : { x: radial.y, y: -radial.x };
        const radialVelocity = player.vx * radial.x + player.vy * radial.y;
        const targetRadius = 112;
        const spring = (distance - targetRadius) * 7.2 * this.gravity;
        const tangentForce = 760 * this.gravity;
        player.vx += (radial.x * spring + tangent.x * tangentForce - radial.x * radialVelocity * 4.1) * dt;
        player.vy += (radial.y * spring + tangent.y * tangentForce - radial.y * radialVelocity * 4.1) * dt;
        const angle = Math.atan2(player.y - player.anchor.y, player.x - player.anchor.x);
        let deltaAngle = angle - player.lastOrbitAngle;
        while (deltaAngle > Math.PI) deltaAngle -= Math.PI * 2;
        while (deltaAngle < -Math.PI) deltaAngle += Math.PI * 2;
        player.angularTravel += Math.abs(deltaAngle);
        player.lastOrbitAngle = angle;
        this.audio.orbit(true, Math.abs(deltaAngle) / Math.max(dt, 0.001));
      } else {
        const toAim = { x: this.aim.x - player.x, y: this.aim.y - player.y };
        const distanceToAim = Math.hypot(toAim.x, toAim.y);
        const direction = normalize(
          toAim,
          normalize({ x: player.vx, y: player.vy }, { x: 1, y: 0 }),
        );
        const desiredSpeed = distanceToAim < 12
          ? 0
          : 390 * this.speedMultiplier * clamp(distanceToAim / 120, 0, 1);
        const desiredVx = direction.x * desiredSpeed;
        const desiredVy = direction.y * desiredSpeed;
        const blend = 1 - Math.exp(-4.8 * dt);
        player.vx += (desiredVx - player.vx) * blend;
        player.vy += (desiredVy - player.vy) * blend;
        this.audio.orbit(false, 0);
      }
    }

    const maxSpeed = (player.dashTime > 0 ? 1120 : 560) * this.speedMultiplier;
    const speed = Math.hypot(player.vx, player.vy);
    if (speed > maxSpeed) {
      player.vx = (player.vx / speed) * maxSpeed;
      player.vy = (player.vy / speed) * maxSpeed;
    }
    player.x += player.vx * dt;
    player.y += player.vy * dt;

    const margin = 24;
    if (player.x < margin) { player.x = margin; player.vx = Math.abs(player.vx) * 0.78; }
    if (player.x > WORLD_W - margin) { player.x = WORLD_W - margin; player.vx = -Math.abs(player.vx) * 0.78; }
    if (player.y < margin) { player.y = margin; player.vy = Math.abs(player.vy) * 0.78; }
    if (player.y > WORLD_H - margin) { player.y = WORLD_H - margin; player.vy = -Math.abs(player.vy) * 0.78; }

    const last = player.trail[player.trail.length - 1];
    if (!last || dist(last, player) >= 7 || player.dashTime > 0) {
      player.trail.push({ x: player.x, y: player.y, born: this.worldTime });
    }
    const oldestAllowed = this.worldTime - this.trailLife;
    while (player.trail.length > 2 && player.trail[0].born < oldestAllowed) {
      player.trail.shift();
      player.orbitTrailStart = Math.max(0, player.orbitTrailStart - 1);
    }
    if (player.trail.length > 260) {
      const excess = player.trail.length - 260;
      player.trail.splice(0, excess);
      player.orbitTrailStart = Math.max(0, player.orbitTrailStart - excess);
    }

    if (player.trail.length >= 14) {
      const hit = findTrailSelfIntersection(player.trail, 1900);
      if (hit && hit.area < WORLD_W * WORLD_H * 0.56) {
        const charge = clamp(0.65 + player.angularTravel / (Math.PI * 2), 0.65, 2.4);
        this.collapse(hit.polygon, charge);
      }
    }

    if (player.orbiting && player.angularTravel >= Math.PI * 2 && player.trail.length - player.orbitTrailStart >= 16) {
      const loop = player.trail.slice(player.orbitTrailStart).map(({ x, y }) => ({ x, y }));
      const area = polygonArea(loop);
      if (area >= 1900 && area < WORLD_W * WORLD_H * 0.56) this.collapse(loop, 1.15);
      player.vx *= 1.12;
      player.vy *= 1.12;
      this.endOrbit();
      player.angularTravel = 0;
      player.orbitTrailStart = Math.max(0, player.trail.length - 1);
    }

    if (player.dashTime > 0) {
      const distanceMoved = dist(previous, player);
      const count = Math.min(8, Math.ceil(distanceMoved / 10));
      for (let i = 0; i < count; i += 1) {
        const t = i / Math.max(1, count);
        this.addParticle(
          previous.x + (player.x - previous.x) * t,
          previous.y + (player.y - previous.y) * t,
          this.rng.float(-30, 30),
          this.rng.float(-30, 30),
          PALETTE.cyan,
          "spark",
          this.rng.float(1, 3),
          this.rng.float(0.18, 0.42),
        );
      }
    }
  }

  spawnByThreat(): void {
    const roll = this.rng.next();
    let kind: EnemyKind = "seeker";
    if (this.elapsed < 20) {
      if (roll >= 0.88) kind = "skimmer";
    } else if (this.elapsed < 45) {
      if (roll >= 0.9) kind = "needle";
      else if (roll >= 0.65) kind = "skimmer";
    } else if (this.elapsed < 75) {
      if (roll >= 0.92) kind = "cutter";
      else if (roll >= 0.75) kind = "needle";
      else if (roll >= 0.5) kind = "skimmer";
    } else {
      if (roll >= 0.92) kind = "bulwark";
      else if (roll >= 0.77) kind = "cutter";
      else if (roll >= 0.57) kind = "needle";
      else if (roll >= 0.32) kind = "skimmer";
    }
    this.spawnEnemy(kind);
  }

  spawnEnemy(kind: EnemyKind, forced?: Vec2): Enemy {
    let x = forced?.x ?? 0;
    let y = forced?.y ?? 0;
    if (!forced) {
      const edge = this.rng.int(0, 4);
      if (edge === 0) { x = -45; y = this.rng.float(40, WORLD_H - 40); }
      if (edge === 1) { x = WORLD_W + 45; y = this.rng.float(40, WORLD_H - 40); }
      if (edge === 2) { x = this.rng.float(40, WORLD_W - 40); y = -45; }
      if (edge === 3) { x = this.rng.float(40, WORLD_W - 40); y = WORLD_H + 45; }
    }
    const stats: Record<EnemyKind, { r: number; hp: number; value: number }> = {
      seeker: { r: 14, hp: 1, value: 120 },
      skimmer: { r: 17, hp: 1, value: 190 },
      needle: { r: 19, hp: 2, value: 320 },
      cutter: { r: 18, hp: 2, value: 420 },
      bulwark: { r: 29, hp: 4, value: 760 },
      boss: { r: 82, hp: 16, value: 18000 },
    };
    const stat = stats[kind];
    const enemy: Enemy = {
      id: this.nextEnemyId++, kind, x, y, vx: 0, vy: 0, r: stat.r,
      hp: stat.hp, maxHp: stat.hp, age: 0, phase: this.rng.float(0, Math.PI * 2),
      cooldown: this.rng.float(0.4, 1.7), dead: false, value: stat.value,
    };
    this.enemies.push(enemy);
    return enemy;
  }

  spawnBoss(): void {
    if (this.bossSpawned) return;
    this.bossSpawned = true;
    const boss = this.spawnEnemy("boss", { x: WORLD_W * 0.5, y: -90 });
    boss.vy = 70;
    this.projectiles = this.projectiles.filter((shot) => !shot.hostile);
    this.spawnShockwave(WORLD_W * 0.5, 0, PALETTE.coral, 780, 1.8);
    this.shake = this.reducedMotion ? 0 : 18;
    this.flash = this.reducedMotion ? 0.08 : 0.7;
    this.emitSnapshot(true);
  }

  updateEnemies(dt: number): void {
    const player = this.player;
    for (const enemy of this.enemies) {
      if (enemy.dead) continue;
      enemy.age += dt;
      enemy.cooldown -= dt;
      const toPlayer = { x: player.x - enemy.x, y: player.y - enemy.y };
      const distance = Math.max(1, Math.hypot(toPlayer.x, toPlayer.y));
      const direction = { x: toPlayer.x / distance, y: toPlayer.y / distance };
      let ax = 0;
      let ay = 0;
      let maxSpeed = 190 + this.threat * 80;

      if (enemy.kind === "seeker") {
        ax = direction.x * 290;
        ay = direction.y * 290;
      } else if (enemy.kind === "skimmer") {
        const tangent = { x: -direction.y, y: direction.x };
        const radial = distance > 260 ? 150 : distance < 170 ? -170 : 0;
        const dive = Math.sin(enemy.age * 1.7 + enemy.phase) > 0.72 ? 240 : 0;
        ax = direction.x * (radial + dive) + tangent.x * 310;
        ay = direction.y * (radial + dive) + tangent.y * 310;
        maxSpeed = 285;
      } else if (enemy.kind === "needle") {
        const radial = distance > 410 ? 170 : distance < 300 ? -190 : 0;
        ax = direction.x * radial - direction.y * 55;
        ay = direction.y * radial + direction.x * 55;
        if (enemy.cooldown <= 0 && distance < 620) {
          enemy.cooldown = Math.max(0.7, 1.75 - this.threat * 0.5);
          this.fireEnemyProjectile(enemy, player, 230 + this.threat * 90);
        }
      } else if (enemy.kind === "cutter") {
        const target = player.trail[Math.max(0, Math.floor(player.trail.length * 0.28))];
        if (target) {
          const towardTrail = normalize({ x: target.x - enemy.x, y: target.y - enemy.y });
          ax = towardTrail.x * 370;
          ay = towardTrail.y * 370;
          if (enemy.cooldown <= 0 && dist(enemy, target) < enemy.r + 11 && player.trail.length > 18) {
            const removed = player.trail.splice(0, Math.floor(player.trail.length * 0.32));
            for (let i = 0; i < removed.length; i += 3) {
              const point = removed[i];
              this.addParticle(point.x, point.y, this.rng.float(-40, 40), this.rng.float(-40, 40), PALETTE.amber, "spark", 1.4, 0.35);
            }
            player.orbitTrailStart = Math.max(0, player.orbitTrailStart - removed.length);
            enemy.cooldown = 1.6;
          }
        } else {
          ax = direction.x * 300;
          ay = direction.y * 300;
        }
        maxSpeed = 300;
      } else if (enemy.kind === "bulwark") {
        ax = direction.x * 155;
        ay = direction.y * 155;
        maxSpeed = 135;
        if (enemy.cooldown <= 0 && distance < 500) {
          enemy.cooldown = 2.4;
          for (let i = -1; i <= 1; i += 1) this.fireEnemyProjectile(enemy, player, 185, i * 0.22);
        }
      } else if (enemy.kind === "boss") {
        const targetY = WORLD_H * 0.25;
        ax = Math.sin(enemy.age * 0.55) * 115;
        ay = (targetY - enemy.y) * 0.9;
        maxSpeed = 125;
        if (enemy.cooldown <= 0) {
          enemy.cooldown = Math.max(0.55, 1.35 - (1 - enemy.hp / enemy.maxHp) * 0.55);
          const count = enemy.hp <= 8 ? 14 : 10;
          for (let i = 0; i < count; i += 1) {
            const angle = (i / count) * Math.PI * 2 + enemy.age * 0.4;
            this.projectiles.push({
              x: enemy.x + Math.cos(angle) * enemy.r * 0.8,
              y: enemy.y + Math.sin(angle) * enemy.r * 0.8,
              vx: Math.cos(angle) * 190,
              vy: Math.sin(angle) * 190,
              r: 5,
              life: 6,
              hostile: true,
              dead: false,
              color: PALETTE.violet,
            });
          }
        }
      }

      if (player.orbiting && enemy.kind !== "boss") {
        const toAnchor = { x: player.anchor.x - enemy.x, y: player.anchor.y - enemy.y };
        const anchorDistance = Math.max(35, Math.hypot(toAnchor.x, toAnchor.y));
        const pull = Math.min(360, (24000 / anchorDistance) * this.gravity);
        ax += (toAnchor.x / anchorDistance) * pull;
        ay += (toAnchor.y / anchorDistance) * pull;
      }

      enemy.vx += ax * dt;
      enemy.vy += ay * dt;
      const enemySpeed = Math.hypot(enemy.vx, enemy.vy);
      if (enemySpeed > maxSpeed) {
        enemy.vx = (enemy.vx / enemySpeed) * maxSpeed;
        enemy.vy = (enemy.vy / enemySpeed) * maxSpeed;
      }
      const drag = Math.exp(-1.1 * dt);
      enemy.vx *= drag;
      enemy.vy *= drag;
      enemy.x += enemy.vx * dt;
      enemy.y += enemy.vy * dt;

      if (dist(enemy, player) < enemy.r + player.r + 2 && player.invulnerable <= 0) this.damagePlayer();
    }
  }

  fireEnemyProjectile(enemy: Enemy, target: Vec2, speed: number, angleOffset = 0): void {
    const direction = normalize({ x: target.x - enemy.x, y: target.y - enemy.y });
    const angle = Math.atan2(direction.y, direction.x) + angleOffset;
    this.projectiles.push({
      x: enemy.x,
      y: enemy.y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      r: 5,
      life: 6,
      hostile: true,
      dead: false,
      color: PALETTE.coral,
    });
  }

  updateProjectiles(dt: number): void {
    for (const projectile of this.projectiles) {
      if (projectile.dead) continue;
      projectile.life -= dt;
      if (projectile.hostile) {
        if (this.player.orbiting) {
          const toAnchor = { x: this.player.anchor.x - projectile.x, y: this.player.anchor.y - projectile.y };
          const distanceToAnchor = Math.max(28, Math.hypot(toAnchor.x, toAnchor.y));
          const pull = Math.min(430, (14500 / distanceToAnchor) * this.gravity);
          projectile.vx += (toAnchor.x / distanceToAnchor) * pull * dt;
          projectile.vy += (toAnchor.y / distanceToAnchor) * pull * dt;
        }
        if (dist(projectile, this.player) < projectile.r + this.player.r && this.player.invulnerable <= 0) {
          projectile.dead = true;
          this.damagePlayer();
        }
      } else {
        let target: Enemy | undefined;
        let bestDistance = Infinity;
        for (const enemy of this.enemies) {
          if (enemy.dead) continue;
          const candidate = dist(projectile, enemy);
          if (candidate < bestDistance) { bestDistance = candidate; target = enemy; }
        }
        if (target) {
          const direction = normalize({ x: target.x - projectile.x, y: target.y - projectile.y });
          projectile.vx += direction.x * 720 * dt;
          projectile.vy += direction.y * 720 * dt;
          const speed = Math.hypot(projectile.vx, projectile.vy);
          if (speed > 520) {
            projectile.vx = (projectile.vx / speed) * 520;
            projectile.vy = (projectile.vy / speed) * 520;
          }
          if (bestDistance < projectile.r + target.r) {
            projectile.dead = true;
            target.hp -= 1;
            if (target.hp <= 0) {
              this.score += target.value * Math.max(1, this.combo) * 0.65 * this.scoreMultiplier;
              this.killEnemy(target);
            }
          }
        }
      }
      projectile.x += projectile.vx * dt;
      projectile.y += projectile.vy * dt;
      if (projectile.x < -120 || projectile.x > WORLD_W + 120 || projectile.y < -120 || projectile.y > WORLD_H + 120) projectile.dead = true;
    }
  }

  collapse(points: Vec2[], charge: number): void {
    if (points.length < 3 || this.mode !== "playing") return;
    const area = polygonArea(points);
    if (area < 1800 || area > WORLD_W * WORLD_H * 0.56) return;
    let centroidX = 0;
    let centroidY = 0;
    for (const point of points) { centroidX += point.x; centroidY += point.y; }
    centroidX /= points.length;
    centroidY /= points.length;

    let captured = 0;
    let killed = 0;
    let baseScore = 0;
    const baseDamage = Math.min(4, 1 + Math.floor(charge * 1.25)) + this.edgeDamage;
    const insideEnemies: Enemy[] = [];
    for (const enemy of this.enemies) {
      if (enemy.dead || !circleTouchesPolygon(enemy, enemy.r * 0.65 + 6, points)) continue;
      captured += 1;
      insideEnemies.push(enemy);
      const dx = centroidX - enemy.x;
      const dy = centroidY - enemy.y;
      enemy.vx += dx * 3.2;
      enemy.vy += dy * 3.2;
      let damage = baseDamage;
      if (enemy.kind === "bulwark" && charge < 0.95) damage = Math.max(1, damage - 2);
      if (enemy.kind === "boss" && charge < 0.95) damage = 1;
      enemy.hp -= damage;
      if (enemy.hp <= 0) {
        killed += 1;
        baseScore += enemy.value;
        this.killEnemy(enemy);
      } else {
        for (let i = 0; i < 9; i += 1) {
          const angle = this.rng.float(0, Math.PI * 2);
          this.addParticle(enemy.x, enemy.y, Math.cos(angle) * this.rng.float(40, 210), Math.sin(angle) * this.rng.float(40, 210), enemy.kind === "boss" ? PALETTE.violet : PALETTE.coral, "spark", 1.4, 0.45);
        }
      }
    }

    let capturedShots = 0;
    for (const projectile of this.projectiles) {
      if (projectile.dead || !projectile.hostile || !circleTouchesPolygon(projectile, projectile.r + 4, points)) continue;
      projectile.dead = true;
      capturedShots += 1;
    }

    const normalizedArea = area / (WORLD_W * WORLD_H);
    const areaFactor = clamp(0.72 + 3.1 * Math.sqrt(normalizedArea), 0.8, 2.25);
    const compactBoost = normalizedArea < 0.045 ? 1 + this.compression : 1;
    const clusterFactor = Math.min(2.6, 1 + Math.max(0, captured + capturedShots - 1) * 0.17);
    const chargeFactor = 1 + charge * 0.7;
    const targetCount = captured + capturedShots;
    const eventScore = targetCount > 0
      ? Math.max(90, baseScore + capturedShots * 55 + captured * 40)
        * areaFactor * clusterFactor * chargeFactor * compactBoost * this.combo * this.scoreMultiplier
      : 0;
    this.score += eventScore;
    if (targetCount > 0) {
      this.combo = clamp(this.combo + killed * 0.22 + capturedShots * 0.05 + 0.12, 1, 8);
      this.comboTimer = 2.6;
    }
    this.bestCombo = Math.max(this.bestCombo, this.combo);
    this.biggestLoop = Math.max(this.biggestLoop, area);

    this.collapseGhosts.push({ points: points.map((point) => ({ ...point })), life: 0.72, maxLife: 0.72, color: killed > 4 ? PALETTE.amber : PALETTE.cyan });
    this.spawnShockwave(centroidX, centroidY, killed > 4 ? PALETTE.amber : PALETTE.cyan, 260 + Math.sqrt(area) * 0.65, 0.82);
    const particleCount = targetCount > 0 ? Math.min(160, 46 + captured * 13 + capturedShots * 4) : 12;
    for (let i = 0; i < particleCount; i += 1) {
      const angle = this.rng.float(0, Math.PI * 2);
      const speed = this.rng.float(60, 620) * (0.65 + charge * 0.25);
      const color = i % 5 === 0 ? PALETTE.amber : i % 3 === 0 ? PALETTE.violet : PALETTE.cyan;
      this.addParticle(centroidX, centroidY, Math.cos(angle) * speed, Math.sin(angle) * speed, color, i % 4 === 0 ? "shard" : "spark", this.rng.float(1.2, 4.8), this.rng.float(0.35, 1.1));
    }

    const shardCount = Math.min(12, capturedShots + this.bonusShards);
    for (let i = 0; i < shardCount; i += 1) {
      const angle = (i / Math.max(1, shardCount)) * Math.PI * 2 + this.rng.float(-0.2, 0.2);
      this.projectiles.push({
        x: centroidX,
        y: centroidY,
        vx: Math.cos(angle) * 260,
        vy: Math.sin(angle) * 260,
        r: 4,
        life: 3.6,
        hostile: false,
        dead: false,
        color: PALETTE.mint,
      });
    }

    if (this.rng.chance(this.echoChance)) {
      this.spawnShockwave(centroidX, centroidY, PALETTE.violet, 390, 1.05);
      for (const enemy of insideEnemies) {
        if (!enemy.dead) {
          enemy.hp -= 1;
          if (enemy.hp <= 0) this.killEnemy(enemy);
        }
      }
      this.score += eventScore * 0.28;
    }
    if (this.sanctuary && captured + capturedShots >= 5) {
      this.player.dashCooldown *= 0.35;
      if (this.rng.chance(0.18) && this.player.stability < this.player.maxStability) this.player.stability += 1;
    }

    this.player.trail = [{ x: this.player.x, y: this.player.y, born: this.worldTime }];
    this.player.orbitTrailStart = 0;
    this.player.angularTravel = 0;
    this.hitStop = this.reducedMotion ? 0.018 : 0.065;
    this.shake = this.reducedMotion ? 0 : Math.min(24, 7 + captured * 1.8);
    this.flash = this.reducedMotion ? 0.08 : Math.min(0.82, 0.24 + captured * 0.055);
    this.audio.collapse(killed + capturedShots, charge);
    if (typeof navigator !== "undefined" && "vibrate" in navigator && captured >= 4) navigator.vibrate(24);
    this.emitSnapshot(true);
  }

  killEnemy(enemy: Enemy): void {
    if (enemy.dead) return;
    enemy.dead = true;
    this.kills += 1;
    const color = enemy.kind === "boss" ? PALETTE.violet : enemy.kind === "bulwark" ? PALETTE.amber : PALETTE.coral;
    const fragments = enemy.kind === "boss" ? 120 : 18 + Math.floor(enemy.r * 0.6);
    for (let i = 0; i < fragments; i += 1) {
      const angle = this.rng.float(0, Math.PI * 2);
      const speed = this.rng.float(50, enemy.kind === "boss" ? 760 : 360);
      this.addParticle(enemy.x, enemy.y, Math.cos(angle) * speed, Math.sin(angle) * speed, i % 4 === 0 ? PALETTE.white : color, i % 3 === 0 ? "shard" : "spark", this.rng.float(1.1, enemy.kind === "boss" ? 7 : 4), this.rng.float(0.35, 1.2));
    }
    this.spawnShockwave(enemy.x, enemy.y, color, enemy.kind === "boss" ? 760 : 100 + enemy.r * 3, enemy.kind === "boss" ? 1.7 : 0.55);
    if (enemy.kind === "boss") {
      this.bossDefeated = true;
    }
  }

  damagePlayer(): void {
    if (this.player.invulnerable > 0 || this.player.dashTime > 0 || this.mode !== "playing") return;
    this.player.stability -= 1;
    this.player.invulnerable = 1.1;
    this.combo = Math.max(1, this.combo * 0.5);
    this.comboTimer = 1.2;
    this.player.trail = [{ x: this.player.x, y: this.player.y, born: this.worldTime }];
    this.endOrbit();
    this.audio.hit();
    this.shake = this.reducedMotion ? 0 : 18;
    this.flash = this.reducedMotion ? 0.08 : 0.9;
    this.spawnShockwave(this.player.x, this.player.y, PALETTE.coral, 280, 0.75);
    for (let i = 0; i < 44; i += 1) {
      const angle = this.rng.float(0, Math.PI * 2);
      const speed = this.rng.float(90, 520);
      this.addParticle(this.player.x, this.player.y, Math.cos(angle) * speed, Math.sin(angle) * speed, PALETTE.coral, "shard", this.rng.float(1.5, 4.2), this.rng.float(0.35, 0.85));
    }
    if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate([30, 20, 45]);
    if (this.player.stability <= 0) this.endRun(false);
    this.emitSnapshot(true);
  }

  endRun(victory: boolean): void {
    this.highScore = Math.max(this.highScore, Math.floor(this.score));
    this.writeSave();
    if (victory) {
      this.audio.upgrade();
      this.setMode("victory");
    } else {
      this.audio.gameOver();
      this.setMode("gameover");
    }
  }

  addParticle(x: number, y: number, vx: number, vy: number, color: string, kind: ParticleKind, size: number, life: number): void {
    this.particles.push({ x, y, vx, vy, color, kind, size, life, maxLife: life, spin: this.rng.float(-8, 8), rotation: this.rng.float(0, Math.PI * 2) });
  }

  spawnShockwave(x: number, y: number, color: string, maxRadius: number, life: number): void {
    this.shockwaves.push({ x, y, color, radius: 0, maxRadius, life, maxLife: life });
  }

  updateEffects(dt: number): void {
    for (const particle of this.particles) {
      particle.life -= dt;
      particle.x += particle.vx * dt;
      particle.y += particle.vy * dt;
      particle.vx *= Math.exp(-1.8 * dt);
      particle.vy *= Math.exp(-1.8 * dt);
      particle.rotation += particle.spin * dt;
    }
    for (const wave of this.shockwaves) {
      wave.life -= dt;
      const progress = 1 - wave.life / wave.maxLife;
      wave.radius = wave.maxRadius * (1 - (1 - progress) ** 3);
    }
    for (const ghost of this.collapseGhosts) ghost.life -= dt;
    this.particles = this.particles.filter((particle) => particle.life > 0);
    this.shockwaves = this.shockwaves.filter((wave) => wave.life > 0);
    this.collapseGhosts = this.collapseGhosts.filter((ghost) => ghost.life > 0);
  }

  render(): void {
    const ctx = this.ctx;
    this.updateView();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = PALETTE.void;
    ctx.fillRect(0, 0, this.width, this.height);

    const shakeX = !this.reducedMotion && this.shake > 0 ? this.visualRng.float(-this.shake, this.shake) : 0;
    const shakeY = !this.reducedMotion && this.shake > 0 ? this.visualRng.float(-this.shake, this.shake) : 0;
    ctx.save();
    ctx.beginPath();
    ctx.rect(this.viewX, this.viewY, WORLD_W * this.viewScale, WORLD_H * this.viewScale);
    ctx.clip();
    ctx.translate(this.viewX + shakeX, this.viewY + shakeY);
    ctx.scale(this.viewScale, this.viewScale);

    this.drawBackground(ctx);
    this.drawGrid(ctx);
    this.drawCollapseGhosts(ctx);
    this.drawShockwaves(ctx, true);
    if (this.mode === "title") this.drawAttractScene(ctx);
    else {
      this.drawTrail(ctx);
      this.drawProjectiles(ctx);
      this.drawEnemies(ctx);
      this.drawPlayer(ctx);
    }
    this.drawParticles(ctx);
    this.drawShockwaves(ctx, false);
    ctx.restore();

    if (this.flash > 0) {
      ctx.globalCompositeOperation = "screen";
      ctx.fillStyle = `rgba(194,246,255,${Math.min(0.32, this.flash * 0.28)})`;
      ctx.fillRect(0, 0, this.width, this.height);
      ctx.globalCompositeOperation = "source-over";
    }

    const vignette = ctx.createRadialGradient(this.width * 0.5, this.height * 0.5, this.height * 0.18, this.width * 0.5, this.height * 0.5, Math.max(this.width, this.height) * 0.75);
    vignette.addColorStop(0, "rgba(0,0,0,0)");
    vignette.addColorStop(0.7, "rgba(0,0,12,0.08)");
    vignette.addColorStop(1, "rgba(0,0,8,0.64)");
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, this.width, this.height);
  }

  drawBackground(ctx: CanvasRenderingContext2D): void {
    const gradient = ctx.createRadialGradient(WORLD_W * 0.62, WORLD_H * 0.44, 40, WORLD_W * 0.55, WORLD_H * 0.5, 980);
    gradient.addColorStop(0, this.player.orbiting ? "#10183b" : "#0d1230");
    gradient.addColorStop(0.42, "#080a1e");
    gradient.addColorStop(1, "#02030a");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, WORLD_W, WORLD_H);

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const star of this.stars) {
      const driftX = (this.renderTime * 5 * star.z + star.x) % WORLD_W;
      const twinkle = 0.35 + Math.sin(this.renderTime * (0.6 + star.z) + star.twinkle) * 0.2;
      const velocity = this.mode === "playing" ? Math.hypot(this.player.vx, this.player.vy) : 160;
      const streak = clamp((velocity - 320) / 700, 0, 1) * star.z * 10;
      ctx.strokeStyle = `rgba(115,182,255,${twinkle * star.z})`;
      ctx.lineWidth = star.size * star.z;
      ctx.beginPath();
      ctx.moveTo(driftX, star.y);
      ctx.lineTo(driftX - (this.player.vx || 1) * streak * 0.012, star.y - (this.player.vy || 0) * streak * 0.012);
      ctx.stroke();
    }
    ctx.restore();
  }

  warpGridPoint(x: number, y: number): Vec2 {
    const anchor = this.mode === "title"
      ? { x: WORLD_W * 0.64, y: WORLD_H * 0.5 }
      : this.player.anchor;
    const active = this.mode === "title" || this.player.orbiting;
    if (!active) return { x, y };
    const dx = x - anchor.x;
    const dy = y - anchor.y;
    const distance = Math.max(16, Math.hypot(dx, dy));
    const influence = Math.exp(-distance / 280) * 62;
    return {
      x: x + (-dy / distance) * influence + (dx / distance) * influence * 0.22,
      y: y + (dx / distance) * influence + (dy / distance) * influence * 0.22,
    };
  }

  drawGrid(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = this.player.orbiting ? "rgba(85,246,255,0.095)" : "rgba(105,120,190,0.055)";
    for (let x = 0; x <= WORLD_W; x += 100) {
      ctx.beginPath();
      for (let y = 0; y <= WORLD_H; y += 24) {
        const point = this.warpGridPoint(x, y);
        if (y === 0) ctx.moveTo(point.x, point.y); else ctx.lineTo(point.x, point.y);
      }
      ctx.stroke();
    }
    for (let y = 0; y <= WORLD_H; y += 100) {
      ctx.beginPath();
      for (let x = 0; x <= WORLD_W; x += 24) {
        const point = this.warpGridPoint(x, y);
        if (x === 0) ctx.moveTo(point.x, point.y); else ctx.lineTo(point.x, point.y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  drawAttractScene(ctx: CanvasRenderingContext2D): void {
    const anchor = { x: WORLD_W * 0.64, y: WORLD_H * 0.5 };
    const angle = this.renderTime * 0.82;
    const comet = { x: anchor.x + Math.cos(angle) * 185, y: anchor.y + Math.sin(angle) * 120 };
    const tangent = { x: -Math.sin(angle) * 220, y: Math.cos(angle) * 150 };
    this.drawSingularity(ctx, anchor, 0.62 + Math.sin(this.renderTime * 2) * 0.08);

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (let pass = 0; pass < 3; pass += 1) {
      ctx.beginPath();
      for (let i = 0; i <= 54; i += 1) {
        const a = angle - (i / 54) * Math.PI * 1.6;
        const x = anchor.x + Math.cos(a) * (185 + Math.sin(a * 3) * 12);
        const y = anchor.y + Math.sin(a) * (120 + Math.cos(a * 2) * 8);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = pass === 0 ? "rgba(85,246,255,0.12)" : pass === 1 ? "rgba(85,246,255,0.28)" : "rgba(240,255,255,0.72)";
      ctx.lineWidth = pass === 0 ? 18 : pass === 1 ? 6 : 1.5;
      ctx.stroke();
    }
    ctx.restore();
    for (let i = 0; i < 7; i += 1) {
      const enemyAngle = angle * -0.36 + (i / 7) * Math.PI * 2;
      const x = anchor.x + Math.cos(enemyAngle) * (270 + (i % 2) * 48);
      const y = anchor.y + Math.sin(enemyAngle) * (190 + (i % 3) * 28);
      this.drawEnemyShape(ctx, "seeker", x, y, 14, enemyAngle, 1, 1);
    }
    this.drawPlayerNode(ctx, comet.x, comet.y, tangent.x, tangent.y, 1);
  }

  drawTrail(ctx: CanvasRenderingContext2D): void {
    const trail = this.player.trail;
    if (trail.length < 2) return;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    const passes = [
      { width: 22, alpha: 0.055 },
      { width: 8, alpha: 0.18 },
      { width: 2, alpha: 0.82 },
    ];
    for (const pass of passes) {
      ctx.beginPath();
      ctx.moveTo(trail[0].x, trail[0].y);
      for (let i = 1; i < trail.length; i += 1) ctx.lineTo(trail[i].x, trail[i].y);
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.strokeStyle = `rgba(85,246,255,${pass.alpha})`;
      ctx.lineWidth = pass.width;
      ctx.stroke();
    }
    ctx.restore();
  }

  drawCollapseGhosts(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const ghost of this.collapseGhosts) {
      const alpha = clamp(ghost.life / ghost.maxLife, 0, 1);
      ctx.beginPath();
      ghost.points.forEach((point, index) => {
        if (index === 0) ctx.moveTo(point.x, point.y); else ctx.lineTo(point.x, point.y);
      });
      ctx.closePath();
      const gradient = ctx.createLinearGradient(0, 0, WORLD_W, WORLD_H);
      gradient.addColorStop(0, `rgba(85,246,255,${alpha * 0.24})`);
      gradient.addColorStop(0.5, `rgba(166,108,255,${alpha * 0.22})`);
      gradient.addColorStop(1, `rgba(255,200,87,${alpha * 0.2})`);
      ctx.fillStyle = gradient;
      ctx.fill();
      ctx.strokeStyle = ghost.color;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = 2 + alpha * 5;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }

  drawShockwaves(ctx: CanvasRenderingContext2D, under: boolean): void {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const wave of this.shockwaves) {
      if ((wave.maxRadius > 300) !== under) continue;
      const alpha = clamp(wave.life / wave.maxLife, 0, 1);
      ctx.strokeStyle = wave.color;
      ctx.globalAlpha = alpha * 0.7;
      ctx.lineWidth = 1 + alpha * 8;
      ctx.beginPath();
      ctx.arc(wave.x, wave.y, wave.radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = alpha * 0.2;
      ctx.lineWidth = 24;
      ctx.stroke();
    }
    ctx.restore();
  }

  drawProjectiles(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const shot of this.projectiles) {
      const speed = normalize({ x: shot.vx, y: shot.vy });
      ctx.strokeStyle = shot.color;
      ctx.globalAlpha = 0.42;
      ctx.lineWidth = shot.r * 1.8;
      ctx.beginPath();
      ctx.moveTo(shot.x, shot.y);
      ctx.lineTo(shot.x - speed.x * 24, shot.y - speed.y * 24);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = shot.color;
      ctx.beginPath();
      ctx.arc(shot.x, shot.y, shot.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  drawEnemies(ctx: CanvasRenderingContext2D): void {
    for (const enemy of this.enemies) {
      if (enemy.dead) continue;
      const alpha = enemy.age < 0.4 ? clamp(enemy.age / 0.4, 0, 1) : 1;
      this.drawEnemyShape(ctx, enemy.kind, enemy.x, enemy.y, enemy.r, enemy.age + enemy.phase, alpha, enemy.hp / enemy.maxHp);
    }
  }

  drawEnemyShape(ctx: CanvasRenderingContext2D, kind: EnemyKind, x: number, y: number, radius: number, rotation: number, alpha: number, health: number): void {
    const color = kind === "boss" || kind === "needle" ? PALETTE.violet : PALETTE.coral;
    const sides = kind === "boss" ? 9 : kind === "bulwark" ? 6 : kind === "cutter" ? 4 : kind === "needle" ? 5 : kind === "skimmer" ? 3 : 3;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(kind === "cutter" ? rotation * 2.2 : rotation * (kind === "boss" ? -0.18 : -0.7));
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = "lighter";
    ctx.shadowColor = color;
    ctx.shadowBlur = kind === "boss" ? 14 : 0;
    ctx.beginPath();
    for (let i = 0; i < sides * (kind === "boss" ? 2 : 1); i += 1) {
      const angle = (i / (sides * (kind === "boss" ? 2 : 1))) * Math.PI * 2;
      const alternating = kind === "boss" ? (i % 2 === 0 ? 1 : 0.56) : kind === "seeker" ? (i === 0 ? 1.25 : 0.8) : 1;
      const px = Math.cos(angle) * radius * alternating;
      const py = Math.sin(angle) * radius * alternating;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = `${color}22`;
    ctx.strokeStyle = color;
    ctx.lineWidth = kind === "boss" ? 3 : 1.7;
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    if (kind === "needle" || kind === "boss") {
      ctx.fillStyle = PALETTE.white;
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(2.5, radius * 0.13), 0, Math.PI * 2);
      ctx.fill();
    }
    if (health < 1) {
      ctx.globalAlpha = alpha * 0.7;
      ctx.strokeStyle = "rgba(255,255,255,0.55)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, radius + 8, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * health);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawPlayer(ctx: CanvasRenderingContext2D): void {
    if (this.player.orbiting) this.drawSingularity(ctx, this.player.anchor, clamp(this.player.angularTravel / (Math.PI * 2), 0.2, 1.5));
    const blinkRate = this.reducedMotion ? 2.5 : 7;
    const alpha = this.player.invulnerable > 0 && Math.floor(this.player.invulnerable * blinkRate) % 2 === 0 ? 0.48 : 1;
    this.drawPlayerNode(ctx, this.player.x, this.player.y, this.player.vx, this.player.vy, alpha);
  }

  drawSingularity(ctx: CanvasRenderingContext2D, point: Vec2, charge: number): void {
    ctx.save();
    ctx.translate(point.x, point.y);
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < 4; i += 1) {
      ctx.rotate(this.renderTime * (i % 2 === 0 ? 0.25 : -0.18));
      ctx.strokeStyle = i === 0 ? PALETTE.amber : `rgba(255,200,87,${0.38 - i * 0.06})`;
      ctx.lineWidth = i === 0 ? 2 : 1;
      ctx.beginPath();
      ctx.ellipse(0, 0, 20 + i * 13 + charge * 6, 8 + i * 7, i * 0.65, 0, Math.PI * 2);
      ctx.stroke();
    }
    const gradient = ctx.createRadialGradient(0, 0, 1, 0, 0, 22);
    gradient.addColorStop(0, "#000000");
    gradient.addColorStop(0.42, "#03030a");
    gradient.addColorStop(0.65, PALETTE.amber);
    gradient.addColorStop(1, "rgba(255,200,87,0)");
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(0, 0, 22, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  drawPlayerNode(ctx: CanvasRenderingContext2D, x: number, y: number, vx: number, vy: number, alpha: number): void {
    const angle = Math.atan2(vy, vx);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = "lighter";
    ctx.shadowColor = PALETTE.cyan;
    ctx.shadowBlur = 24;
    ctx.strokeStyle = PALETTE.cyan;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(0, 0, 19, 8, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.rotate(-this.renderTime * 1.8);
    ctx.strokeStyle = "rgba(166,108,255,0.8)";
    ctx.beginPath();
    ctx.ellipse(0, 0, 10, 19, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.rotate(this.renderTime * 1.8);
    ctx.fillStyle = PALETTE.white;
    ctx.beginPath();
    ctx.arc(0, 0, 5.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = "rgba(85,246,255,0.48)";
    ctx.beginPath();
    ctx.moveTo(-8, -5);
    ctx.lineTo(-34, 0);
    ctx.lineTo(-8, 5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  drawParticles(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const particle of this.particles) {
      const alpha = clamp(particle.life / particle.maxLife, 0, 1);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = particle.color;
      if (particle.kind === "spark") {
        const direction = normalize({ x: particle.vx, y: particle.vy }, { x: 1, y: 0 });
        ctx.strokeStyle = particle.color;
        ctx.lineWidth = particle.size;
        ctx.beginPath();
        ctx.moveTo(particle.x, particle.y);
        ctx.lineTo(particle.x - direction.x * particle.size * 5, particle.y - direction.y * particle.size * 5);
        ctx.stroke();
      } else {
        ctx.save();
        ctx.translate(particle.x, particle.y);
        ctx.rotate(particle.rotation);
        ctx.beginPath();
        ctx.moveTo(particle.size * 2, 0);
        ctx.lineTo(-particle.size, particle.size);
        ctx.lineTo(-particle.size * 0.4, -particle.size);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }
    ctx.restore();
  }
}

export function LacunaGame() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<GameEngine | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>(defaultSnapshot);

  const handleSnapshot = useCallback((next: Snapshot) => setSnapshot(next), []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new GameEngine(canvas, { onSnapshot: handleSnapshot });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      if (engineRef.current === engine) engineRef.current = null;
    };
  }, [handleSnapshot]);

  const start = () => engineRef.current?.startRun();
  const pause = () => engineRef.current?.togglePause();
  const mute = () => engineRef.current?.toggleMute();
  const dash = () => engineRef.current?.dash();
  const orbitDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    engineRef.current?.beginOrbitAtAim();
  };
  const orbitUp = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    engineRef.current?.endOrbit();
  };

  const showHud = snapshot.mode !== "title";
  const stateClass = `is-${snapshot.mode}`;

  return (
    <main className={`lacuna-app ${stateClass}`}>
      <canvas
        ref={canvasRef}
        className={`game-canvas ${snapshot.mode === "playing" ? "is-active" : ""}`}
        tabIndex={0}
        aria-label="Arena de LACUNA: mova o cursor para guiar, segure para criar uma dobra e use Espaço para atravessar ameaças em fase."
      />

      {showHud && (
        <section className="lacuna-hud" aria-label="Informações da partida">
          <div className="hud-topbar">
            <div className="hud-brand">
              <span className="hud-brand-mark">L//D</span>
              <span>
                LACUNA
                <span className="hud-status"> · {snapshot.style}</span>
              </span>
            </div>

            <div className="hud-score" aria-label={`Pontuação ${snapshot.score}`}>
              <span className="hud-label">RESSONÂNCIA</span>
              <strong className="hud-value">{formatScore(snapshot.score)}</strong>
            </div>

            <div className="hud-stat-stack">
              <div className="hud-stat">
                <span className="hud-label">ESTABILIDADE</span>
                <span className="hud-stability" aria-label={`${snapshot.stability} de ${snapshot.maxStability}`}>
                  {Array.from({ length: snapshot.maxStability }, (_, index) => (
                    <i key={index} className={`hud-pip ${index < snapshot.stability ? "is-on" : ""}`} />
                  ))}
                </span>
              </div>
              <div className="hud-stat">
                <span className="hud-label">CADEIA</span>
                <strong className="hud-value hud-combo">×{snapshot.combo.toFixed(1)}</strong>
              </div>
            </div>
          </div>

          {snapshot.bossMaxHp > 0 && (
            <div className="hud-boss" aria-label={`O Cartógrafo com ${snapshot.bossHp} de ${snapshot.bossMaxHp} de integridade`}>
              <span className="hud-label">O CARTÓGRAFO // NÚCLEO {snapshot.bossHp}/{snapshot.bossMaxHp}</span>
              <span className="hud-meter"><i className="hud-meter-fill" style={{ width: `${(snapshot.bossHp / snapshot.bossMaxHp) * 100}%`, background: "linear-gradient(90deg, #ff526f, #a66cff)" }} /></span>
            </div>
          )}

          <div className="hud-bottom">
            <div className="lacuna-controls" aria-hidden="true">
              <kbd>CURSOR</kbd><span>GUIAR</span>
              <kbd>SEGURAR</kbd><span>DOBRAR</span>
              <kbd>ESPAÇO</kbd><span>FASE</span>
            </div>
            <div className="phase-readout">
              <span>FASE {snapshot.dash >= 0.995 ? "PRONTA" : `${Math.floor(snapshot.dash * 100)}%`}</span>
              <span className="hud-meter"><i className="hud-meter-fill" style={{ width: `${snapshot.dash * 100}%` }} /></span>
            </div>
            <div className="hud-actions">
              <button className="sound-button" type="button" onClick={mute} aria-label={snapshot.muted ? "Ativar áudio" : "Silenciar áudio"}>
                {snapshot.muted ? "SOM OFF" : "SOM ON"}
              </button>
              <button className="pause-button" type="button" onClick={pause} aria-label={snapshot.mode === "paused" ? "Continuar partida" : "Pausar partida"}>
                {snapshot.mode === "paused" ? "SEGUIR" : "PAUSA"}
              </button>
            </div>
          </div>
        </section>
      )}

      {snapshot.mode === "playing" && (
        <div className="touch-controls" aria-label="Controles de toque">
          <button className="touch-orbit" type="button" onPointerDown={orbitDown} onPointerUp={orbitUp} onPointerCancel={orbitUp}>
            DOBRAR
          </button>
          <button className="touch-dash" type="button" onPointerDown={(event) => { event.preventDefault(); dash(); }}>
            FASE
          </button>
        </div>
      )}

      {snapshot.mode === "title" && (
        <section className="overlay-screen" aria-labelledby="lacuna-title">
          <div className="overlay-panel">
            <p className="overlay-kicker">INSTRUMENTO ORBITAL // 01</p>
            <h1 id="lacuna-title" className="overlay-logo">LACUNA <span>//</span> DOBRA</h1>
            <p className="overlay-subtitle">Dobre. Feche. Colapse. Transforme movimento em geometria, perigo em música e o vazio em pontuação.</p>
            <div className="title-meta" aria-label="Controles principais">
              <span className="control-chip">CURSOR · GUIAR</span>
              <span className="control-chip">SEGURAR · DOBRAR</span>
              <span className="control-chip">ESPAÇO · FASE</span>
              {snapshot.highScore > 0 && <span className="control-chip">RECORDE · {formatScore(snapshot.highScore)}</span>}
            </div>
            <div className="overlay-actions">
              <button className="primary-button" type="button" onClick={start}>INICIAR A DOBRA</button>
              <button className="secondary-button" type="button" onClick={mute}>{snapshot.muted ? "ATIVAR SOM" : "SILENCIAR"}</button>
            </div>
          </div>
        </section>
      )}

      {snapshot.mode === "paused" && (
        <section className="overlay-screen" aria-labelledby="pause-title">
          <div className="overlay-panel">
            <p className="overlay-kicker">TEMPO SUSPENSO</p>
            <h2 id="pause-title" className="overlay-title">DERIVA</h2>
            <p className="overlay-subtitle">A geometria permanece onde você a deixou.</p>
            <div className="overlay-actions">
              <button className="primary-button" type="button" onClick={pause}>RETOMAR</button>
              <button className="secondary-button" type="button" onClick={start}>REINICIAR</button>
            </div>
          </div>
        </section>
      )}

      {snapshot.mode === "upgrading" && (
        <section className="upgrade-screen" aria-labelledby="upgrade-title">
          <div className="upgrade-shell">
            <header className="upgrade-header">
              <p className="overlay-kicker">RESSONÂNCIA ESTÁVEL</p>
              <h2 id="upgrade-title">ESCOLHA UMA MUTAÇÃO</h2>
              <p>TECLAS 1—3 OU SELECIONE UMA POSSIBILIDADE</p>
            </header>
            <div className="upgrade-grid">
              {snapshot.upgrades.map((upgrade, index) => (
                <button key={upgrade.id} className="upgrade-card" type="button" onClick={() => engineRef.current?.chooseUpgrade(upgrade.id)}>
                  <span className="upgrade-index">{index + 1}</span>
                  <span className="upgrade-icon" aria-hidden="true">{upgrade.icon}</span>
                  <strong className="upgrade-title">{upgrade.name}</strong>
                  <span className="upgrade-description">{upgrade.description}</span>
                  <span className="upgrade-meta"><span>{upgrade.tag}</span><span>INSTALAR ↗</span></span>
                </button>
              ))}
            </div>
          </div>
        </section>
      )}

      {(snapshot.mode === "gameover" || snapshot.mode === "victory") && (
        <section className="overlay-screen" aria-labelledby="end-title">
          <div className="overlay-panel">
            <p className="overlay-kicker">{snapshot.mode === "victory" ? "CARTOGRAFIA IMPOSSÍVEL" : "SINAL PERDIDO"}</p>
            <h2 id="end-title" className="overlay-title">{snapshot.mode === "victory" ? "DOMÍNIO" : "RUPTURA"}</h2>
            <p className="overlay-subtitle">
              {snapshot.mode === "victory" ? "O Cartógrafo foi encerrado dentro da própria geometria." : "A lacuna fechou sobre você — mas reteve a assinatura desta tentativa."}
            </p>
            <div className="game-over-stats">
              <div className="stat-block"><strong>{formatScore(snapshot.score)}</strong><span>RESSONÂNCIA</span></div>
              <div className="stat-block"><strong>×{snapshot.bestCombo.toFixed(1)}</strong><span>MAIOR CADEIA</span></div>
              <div className="stat-block"><strong>{snapshot.rank}</strong><span>CLASSIFICAÇÃO</span></div>
              <div className="stat-block"><strong>{snapshot.kills}</strong><span>ENTIDADES</span></div>
              <div className="stat-block"><strong>{formatTime(snapshot.elapsed)}</strong><span>DURAÇÃO</span></div>
              <div className="stat-block"><strong>{Math.round(snapshot.biggestLoop / 1000)}k</strong><span>MAIOR ÁREA</span></div>
            </div>
            <div className="overlay-actions">
              <button className="primary-button" type="button" onClick={start}>DOBRAR DE NOVO</button>
              <span className="secondary-button" aria-label={`Recorde ${snapshot.highScore}`}>RECORDE {formatScore(snapshot.highScore)}</span>
            </div>
          </div>
        </section>
      )}

      <p className="sr-only" aria-live="polite">
        {snapshot.mode === "upgrading" ? "Escolha uma mutação." : snapshot.mode === "gameover" ? `Partida encerrada com ${snapshot.score} pontos.` : ""}
      </p>
    </main>
  );
}
