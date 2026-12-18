// ピアノロール（音程の時間変化）を Canvas に描画する。
// 縦軸 = 音名、横軸 = 時間。原曲の基準線と、歌った音程の線を重ねる。

import { hzToMidi, midiToNoteName } from '../lib/notes.js';
import { PERFECT_CENTS, GREAT_CENTS, GOOD_CENTS } from '../lib/score.js';

const GUTTER = 46;
const TOP_PAD = 8;
const BOTTOM_PAD = 10;

const COLORS = {
  ref: 'rgba(152, 174, 202, 0.82)',
  refHalo: 'rgba(130, 175, 220, 0.09)',
  harmony: 'rgba(198, 158, 255, 0.85)',
  harmonyHalo: 'rgba(180, 140, 255, 0.08)',
  liveIn: '#46e8ac',
  liveGreat: '#a3e635',
  liveNear: '#ffd166',
  liveOff: '#ff7b72',
  liveFree: '#4fd9d2',
};

export class PianoRoll {
  constructor(canvas, { onSeek } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onSeek = onSeek ?? null;
    this.minMidi = 45;
    this.maxMidi = 69;
    this.view = null;
    this.dpr = 1;
    this.w = 300;
    this.h = 200;

    this.resize();
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => this.resize()).observe(canvas);
    }

    // タップ／ドラッグで再生位置を移動する（ドラッグ中はプレビュー線だけ動かし、
    // 指を離したときに 1 回だけシークする）
    this.drag = null;
    canvas.addEventListener('pointerdown', (event) => {
      if (!this.onSeek || !this.view || !this.view.showReference) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      if (x <= GUTTER) return;
      this.drag = { id: event.pointerId, t: this.timeAtX(x) };
      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        /* 古いブラウザでは capture できなくても動く */
      }
      if (event.pointerType === 'mouse') event.preventDefault();
    });
    canvas.addEventListener('pointermove', (event) => {
      if (!this.drag || event.pointerId !== this.drag.id) return;
      const rect = canvas.getBoundingClientRect();
      const x = Math.min(rect.width - 1, Math.max(GUTTER + 1, event.clientX - rect.left));
      this.drag.t = this.timeAtX(x);
    });
    const finishDrag = (event) => {
      if (!this.drag || event.pointerId !== this.drag.id) return;
      const t = this.drag.t;
      this.drag = null;
      this.onSeek(t);
    };
    canvas.addEventListener('pointerup', finishDrag);
    canvas.addEventListener('pointercancel', (event) => {
      if (this.drag && event.pointerId === this.drag.id) this.drag = null;
    });
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    this.w = Math.max(1, Math.round(rect.width));
    this.h = Math.max(1, Math.round(rect.height));
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
  }

  /** 表示する音域を決める。狭すぎ・広すぎを防ぐ。 */
  setRange(minMidi, maxMidi) {
    let lo = Math.floor(minMidi);
    let hi = Math.ceil(maxMidi);
    if (hi - lo < 12) {
      const mid = (lo + hi) / 2;
      lo = Math.round(mid - 6);
      hi = lo + 12;
    }
    if (hi - lo > 48) {
      const mid = (lo + hi) / 2;
      lo = Math.round(mid - 24);
      hi = lo + 48;
    }
    this.minMidi = lo;
    this.maxMidi = hi;
  }

  timeAtX(x) {
    const view = this.view;
    if (!view) return 0;
    return view.t0 + ((x - GUTTER) / (this.w - GUTTER)) * view.windowSec;
  }

  xForT(t, view) {
    return GUTTER + ((t - view.t0) / view.windowSec) * (this.w - GUTTER);
  }

  yForMidi(midi) {
    const usable = this.h - TOP_PAD - BOTTOM_PAD;
    return TOP_PAD + ((this.maxMidi - midi) / (this.maxMidi - this.minMidi)) * usable;
  }

  semitonePx() {
    return (this.h - TOP_PAD - BOTTOM_PAD) / Math.max(1, this.maxMidi - this.minMidi);
  }

  render(view) {
    this.view = view;
    const g = this.ctx;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    this.drawGrid();
    this.drawInputMeter(view);
    if (view.showReference && view.refFrames?.length) this.drawReference(view);
    this.drawLive(view);
    this.drawPlayhead(view);
  }

  /** マイク入力レベルの履歴を下端に描く（時間に沿って流れる）。 */
  drawInputMeter(view) {
    const frames = view.liveFrames;
    if (!frames.length) return;
    const g = this.ctx;
    const t0 = view.t0;
    const t1 = view.t0 + view.windowSec;
    const base = this.h - 2;
    const maxH = Math.min(26, Math.max(12, this.h * 0.08));

    let start = frames.length;
    while (start > 0 && frames[start - 1].t >= t0) start--;

    for (let i = start; i < frames.length; i++) {
      const f = frames[i];
      if (f.t > t1) break;
      if (!f.rms) continue;
      const db = 20 * Math.log10(f.rms);
      const level = Math.max(0, Math.min(1, (db + 48) / 48));
      const height = level * maxH;
      if (height < 1) continue;
      const x = this.xForT(f.t, view);
      if (x < GUTTER || x > this.w) continue;
      const hue = 165 - level * 165; // 緑 → 黄 → 赤
      g.fillStyle = `hsla(${hue}, 85%, 60%, 0.6)`;
      g.fillRect(x, base - height, 1.5, height);
    }
  }

  drawGrid() {
    const g = this.ctx;
    const spacing = this.semitonePx();
    const step = spacing >= 13 ? 1 : spacing >= 7 ? 2 : 3;
    g.font = '10px "Segoe UI", "Yu Gothic UI", sans-serif';
    g.textBaseline = 'middle';
    for (let midi = Math.ceil(this.minMidi); midi <= this.maxMidi; midi++) {
      const y = Math.round(this.yForMidi(midi)) + 0.5;
      const isC = ((midi % 12) + 12) % 12 === 0;
      g.strokeStyle = isC ? 'rgba(150, 220, 220, 0.13)' : 'rgba(150, 200, 220, 0.045)';
      g.beginPath();
      g.moveTo(GUTTER, y);
      g.lineTo(this.w, y);
      g.stroke();
      if (midi % step === 0) {
        g.fillStyle = isC ? 'rgba(190, 235, 235, 0.85)' : 'rgba(140, 165, 185, 0.68)';
        g.fillText(midiToNoteName(midi), 6, y);
      }
    }
  }

  drawReference(view) {
    this.drawGuideLine(view.refFrames, view.hopSec, COLORS.refHalo, COLORS.ref);
    // ハモリがある曲は2本目のガイドを描く
    if (view.harmonyFrames?.length) {
      this.drawGuideLine(view.harmonyFrames, view.harmonyHopSec ?? view.hopSec, COLORS.harmonyHalo, COLORS.harmony);
    }
  }

  drawGuideLine(frames, hop, haloColor, color) {
    const g = this.ctx;
    const view = this.view;
    const t0 = view.t0 - hop * 2;
    const t1 = view.t0 + view.windowSec + hop * 2;
    const i0 = Math.max(0, Math.floor(t0 / hop));
    const i1 = Math.min(frames.length - 1, Math.ceil(t1 / hop));

    const stroke = (width, style) => {
      g.lineWidth = width;
      g.strokeStyle = style;
      g.lineJoin = 'round';
      g.lineCap = 'round';
      g.beginPath();
      let pen = false;
      for (let i = i0; i <= i1; i++) {
        const f = frames[i];
        if (!f || !f.hz) {
          pen = false;
          continue;
        }
        const x = this.xForT(f.t, view);
        const y = this.yForMidi(hzToMidi(f.hz));
        if (!pen) {
          g.moveTo(x, y);
          pen = true;
        } else {
          g.lineTo(x, y);
        }
      }
      g.stroke();
    };

    // まず太い半透明の帯（おおよその合格ゾーン）、その上に細い基準線
    stroke(Math.max(4, this.semitonePx() * 0.8), haloColor);
    stroke(1.6, color);
  }

  colorForFrame(frame, view) {
    if (view.mode !== 'practice' || frame.cents == null) return COLORS.liveFree;
    const abs = Math.abs(frame.cents);
    if (abs <= PERFECT_CENTS) return COLORS.liveIn;
    if (abs <= GREAT_CENTS) return COLORS.liveGreat;
    if (abs <= GOOD_CENTS) return COLORS.liveNear;
    return COLORS.liveOff;
  }

  drawLive(view) {
    const g = this.ctx;
    const frames = view.liveFrames;
    if (!frames.length) return;

    const t0 = view.t0;
    const t1 = view.t0 + view.windowSec;
    let start = frames.length;
    while (start > 0 && frames[start - 1].t >= t0) start--;

    g.lineWidth = 2.4;
    g.lineCap = 'round';
    g.lineJoin = 'round';

    let pen = false;
    let currentColor = null;
    let prev = null;

    const begin = (color, x, y) => {
      g.beginPath();
      g.strokeStyle = color;
      g.shadowColor = color;
      g.shadowBlur = 6;
      g.moveTo(x, y);
      currentColor = color;
      pen = true;
    };

    for (let i = start; i < frames.length; i++) {
      const f = frames[i];
      if (f.t > t1 + 0.3) break;
      if (!f.hz) {
        if (pen) g.stroke();
        pen = false;
        prev = null;
        continue;
      }
      const x = this.xForT(f.t, view);
      const y = this.yForMidi(hzToMidi(f.hz));
      const color = this.colorForFrame(f, view);

      if (!pen) {
        begin(color, x, y);
      } else if (color !== currentColor) {
        // 色が変わるところで線をつなぎ、新しい色で次の区間を始める
        g.lineTo(x, y);
        g.stroke();
        begin(color, prev.x, prev.y);
        g.lineTo(x, y);
      } else if (f.t - prev.t > 0.3) {
        // 歌っていない時間が空いたら線を切る
        g.stroke();
        begin(color, x, y);
      } else {
        g.lineTo(x, y);
      }
      prev = { x, y, t: f.t };
    }
    if (pen) g.stroke();
    g.shadowBlur = 0;

    // 現在の音程の点
    let latest = null;
    for (let i = frames.length - 1; i >= 0; i--) {
      const f = frames[i];
      if (f.hz && Math.abs(f.t - view.now) < 0.5) {
        latest = f;
        break;
      }
      if (f.t < view.now - 0.5) break;
    }
    if (latest) {
      const x = this.xForT(latest.t, view);
      const y = this.yForMidi(hzToMidi(latest.hz));
      g.fillStyle = this.colorForFrame(latest, view);
      g.shadowColor = g.fillStyle;
      g.shadowBlur = 10;
      g.beginPath();
      g.arc(x, y, 3.6, 0, Math.PI * 2);
      g.fill();
      g.shadowBlur = 0;
    }
  }

  drawPlayhead(view) {
    const g = this.ctx;
    const x = Math.round(GUTTER + (this.w - GUTTER) * view.playheadRatio) + 0.5;
    g.strokeStyle = 'rgba(220, 255, 250, 0.5)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(x, 4);
    g.lineTo(x, this.h - 4);
    g.stroke();

    // ドラッグ中のシーク位置プレビュー
    if (this.drag) {
      const dx = Math.round(this.xForT(this.drag.t, view)) + 0.5;
      g.strokeStyle = 'rgba(126, 240, 212, 0.95)';
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(dx, 4);
      g.lineTo(dx, this.h - 4);
      g.stroke();
      g.fillStyle = 'rgba(126, 240, 212, 0.95)';
      g.beginPath();
      g.arc(dx, 8, 3.5, 0, Math.PI * 2);
      g.fill();
    }
  }
}
