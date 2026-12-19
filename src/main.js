// VoiceTrader のアプリ本体。
// ・原曲音声を解析して「基準の音程線」を作る
// ・マイク（またはデモの合成歌声）から音程を推定して重ねる
// ・ずれ（セント）から判定とスコアを出す

import {
  hzToMidi,
  midiToNoteName,
  centsBetween,
  centsOffPitch,
} from './lib/notes.js';
import { PitchSmoother } from './lib/filters.js';
import { ScoreTracker, judgeForCents, JUDGE_LABELS } from './lib/score.js';
import { analyzeBuffer, segmentNotes, frameAt, segmentAt } from './audio/reference.js';
import { startMic } from './audio/mic.js';
import { PianoRoll } from './ui/pianoroll.js';
import { encodeWav } from './lib/wav.js';
import { isBundle, encodeBundle, decodeBundle, BUNDLE_EXTENSION } from './lib/bundle.js';
import { fitRange, rangeFromCenterSpan, expandRange } from './lib/range.js';

const $ = (id) => document.getElementById(id);
const el = {
  trackTitle: $('trackTitle'),
  trackSub: $('trackSub'),
  scoreLabel: $('scoreLabel'),
  scoreValue: $('scoreValue'),
  scoreSuffix: $('scoreSuffix'),
  judgeValue: $('judgeValue'),
  noteValue: $('noteValue'),
  rollJudge: $('rollJudge'),
  pitchOffsetBadge: $('pitchOffsetBadge'),
  toneBadge: $('toneBadge'),
  rollBadge: $('rollBadge'),
  roll: $('roll'),
  timeLabel: $('timeLabel'),
  videoArea: $('videoArea'),
  video: $('video'),
  micBtn: $('micBtn'),
  playBtn: $('playBtn'),
  rewBtn: $('rewBtn'),
  ffBtn: $('ffBtn'),
  stopBtn: $('stopBtn'),
  seek: $('seek'),
  resetBtn: $('resetBtn'),
  separateBtn: $('separateBtn'),
  harmonyBtn: $('harmonyBtn'),
  mixFader: $('mixFader'),
  mixFaderOut: $('mixFaderOut'),
  vocalFader: $('vocalFader'),
  vocalFaderOut: $('vocalFaderOut'),
  instrumentFader: $('instrumentFader'),
  instrumentFaderOut: $('instrumentFaderOut'),
  harmonyFader: $('harmonyFader'),
  harmonyFaderOut: $('harmonyFaderOut'),
  harmonyLegend: $('harmonyLegend'),
  refFile: $('refFile'),
  videoFile: $('videoFile'),
  leadFile: $('leadFile'),
  backingFile: $('backingFile'),
  saveName: $('saveName'),
  saveBtn: $('saveBtn'),
  apiBase: $('apiBase'),
  apiApplyBtn: $('apiApplyBtn'),
  cloudApi: $('cloudApi'),
  cloudToken: $('cloudToken'),
  cloudConnectBtn: $('cloudConnectBtn'),
  cloudRefreshBtn: $('cloudRefreshBtn'),
  cloudSaveBtn: $('cloudSaveBtn'),
  cloudList: $('cloudList'),
  offset: $('offset'),
  offsetOut: $('offsetOut'),
  sensitivity: $('sensitivity'),
  sensitivityOut: $('sensitivityOut'),
  melodyPriority: $('melodyPriority'),
  rangeCenter: $('rangeCenter'),
  rangeCenterOut: $('rangeCenterOut'),
  rangeSpan: $('rangeSpan'),
  rangeSpanOut: $('rangeSpanOut'),
  autoRangeBtn: $('autoRangeBtn'),
  youtubePanel: $('youtubePanel'),
  youtubeUrl: $('youtubeUrl'),
  youtubeLoadBtn: $('youtubeLoadBtn'),
  youtubeCloseBtn: $('youtubeCloseBtn'),
  youtubeFrame: $('youtubeFrame'),
  rangeLabel: $('rangeLabel'),
  status: $('status'),
  modePractice: $('modePractice'),
  modeFree: $('modeFree'),
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function setStatus(message, kind = '') {
  el.status.textContent = message;
  el.status.dataset.kind = kind;
}

const app = {
  ctx: null,
  mic: null,
  micRunning: false,
  mode: 'practice',
  ref: null,
  playing: false,
  playback: null,
  playPos: 0,
  seeking: false,
  apiBase: '',
  cloudApi: '',
  cloudToken: '',
  cloudConnected: false,
  cloudProjects: [],
  offsetSec: 0,
  sensitivity: 55,
  melodyPriority: true,
  separating: false,
  harmonySeparating: false,
  separationAvailable: false,
  harmonyAvailable: false,
  parts: { lead: true, harmony: true, instrumental: true },
  partLevels: { lead: 100, harmony: 100, instrumental: 100 },
  mixer: { mix: 100, vocals: 100, instrumental: 100, harmony: 100 },
  rangeAuto: true,
  autoLo: 45,
  autoHi: 69,
  liveFrames: [],
  smoother: new PitchSmoother(),
  tracker: new ScoreTracker(),
  highestMidi: null,
  missRun: 0,
  lastCompare: null,
  jumpBadgeUntil: 0,
  micStartCtx: 0,
  lastFreeT: 0,
  frameDt: 0.0116,
  videoUrl: null,
  videoBlob: null,
  importLead: null,
  importBacking: null,
};

const roll = new PianoRoll(el.roll, { onSeek: seek });

// ---------------------------------------------------------------- AudioContext

async function ensureCtx() {
  if (!app.ctx) {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    app.ctx = new Ctor();
  }
  if (app.ctx.state === 'suspended') await app.ctx.resume();
  return app.ctx;
}

// ---------------------------------------------------------------------- 時間

function refTimeNow() {
  if (!app.playing || !app.playback || !app.ctx) return app.playPos;
  const t = app.ctx.currentTime - app.playback.startedAt + app.playback.offset;
  return clamp(t, 0, app.ref?.duration ?? Infinity);
}

function freeTimeNow() {
  if (app.micRunning && app.ctx) return app.ctx.currentTime - app.micStartCtx;
  return app.lastFreeT;
}

// ------------------------------------------------------------------ 原曲の解析

async function analyzeReference(buffer) {
  const { frames, hopSec, duration } = await analyzeBuffer(
    buffer,
    { windowSize: 1024, hopMs: 20, melodyPriority: app.melodyPriority },
    (progress) => setStatus(`原曲の音程を解析しています… ${Math.round(progress * 100)}%`),
  );
  const segments = segmentNotes(frames, hopSec);
  // 表示音域は短い音符も取りこぼさないよう、有声フレーム全体から決める
  const voiced = frames.filter((f) => f.hz).map((f) => hzToMidi(f.hz));
  return {
    frames,
    hopSec,
    duration,
    segments,
    minMidi: voiced.length ? Math.min(...voiced) : 48,
    maxMidi: voiced.length ? Math.max(...voiced) : 72,
  };
}

async function loadReference({ name, buffer }) {
  pausePlayback();
  resetSession();
  app.ref = null;
  app.playPos = 0;
  updateTransport();
  setStatus('原曲の音程を解析しています…');

  try {
    const analysis = await analyzeReference(buffer);
    resetAutoRange(analysis);

    app.ref = {
      name,
      buffer,
      vocalsBuffer: null,
      instrumentalBuffer: null,
      frames: analysis.frames,
      hopSec: analysis.hopSec,
      segments: analysis.segments,
      duration: analysis.duration,
      minMidi: analysis.minMidi,
      maxMidi: analysis.maxMidi,
    };
    el.trackTitle.textContent = name;
    el.saveName.value = name.replace(/\.[^.]+$/, '');
    el.harmonyLegend.classList.add('hidden');
    el.trackSub.textContent = `${formatTime(analysis.duration)} ・ ${analysis.segments.length} 音符を検出`;
    switchMode('practice');
    updateTransport();
    setStatus('準備完了。「再生」で原曲を流し、「マイク開始」で歌ってください。');
  } catch (error) {
    console.error(error);
    setStatus(`解析に失敗しました: ${error.message}`, 'error');
  }
}

// ---------------------------------------------------------------- ボーカル分離

async function separateVocals() {
  if (!app.ref || app.separating || !app.separationAvailable) return;
  app.separating = true;
  updateTransport();

  const started = Date.now();
  const timer = setInterval(() => {
    const sec = Math.round((Date.now() - started) / 1000);
    setStatus(`ボーカルを分離しています… ${sec} 秒（CPU では数分かかることがあります）`);
  }, 1000);
  setStatus('ボーカルを分離しています…（初回はモデルのダウンロードで時間がかかります）');

  try {
    const wav = encodeWav(app.ref.buffer);
    const response = await fetch(apiUrl('/api/separate'), {
      method: 'POST',
      headers: { 'content-type': 'audio/wav' },
      body: wav,
    });
    if (!response.ok) throw new Error((await response.text()) || response.statusText);
    const info = await response.json();

    const [vocalsBytes, instrumentalBytes] = await Promise.all([
      fetch(apiUrl(info.vocals)).then((r) => {
        if (!r.ok) throw new Error('ボーカルの取得に失敗しました');
        return r.arrayBuffer();
      }),
      fetch(apiUrl(info.instrumental)).then((r) => {
        if (!r.ok) throw new Error('伴奏の取得に失敗しました');
        return r.arrayBuffer();
      }),
    ]);
    const [vocals, instrumental] = await Promise.all([
      app.ctx.decodeAudioData(vocalsBytes),
      app.ctx.decodeAudioData(instrumentalBytes),
    ]);
    await applyStems(vocals, instrumental);
    setStatus('分離が完了しました。「カラオケ」で伴奏を再生し、マイクで歌ってください。');
  } catch (error) {
    console.error(error);
    setStatus(`ボーカル分離に失敗しました: ${error.message}`, 'error');
  } finally {
    clearInterval(timer);
    app.separating = false;
    updateTransport();
  }
}

async function applyStems(vocals, instrumental) {
  if (!app.ref) return;
  pausePlayback();
  setStatus('分離したボーカルの音程を解析しています…');

  const analysis = await analyzeReference(vocals);
  app.ref.vocalsBuffer = vocals;
  app.ref.instrumentalBuffer = instrumental;
  app.ref.frames = analysis.frames;
  app.ref.hopSec = analysis.hopSec;
  app.ref.segments = analysis.segments;
  app.ref.minMidi = analysis.minMidi;
  app.ref.maxMidi = analysis.maxMidi;
  app.ref.duration = Math.max(app.ref.duration, instrumental.duration);

  app.playPos = 0;
  resetSession();
  setMixer('vocals', 100);
  setMixer('instrumental', 100);
  setMixer('harmony', 100);
  app.parts = { lead: true, harmony: true, instrumental: true };
  app.partLevels = { lead: 100, harmony: 100, instrumental: 100 };
  updatePartButtons();
  el.trackSub.textContent = `${formatTime(app.ref.duration)} ・ ${analysis.segments.length} 音符（ボーカル）・カラオケ再生できます`;
  updateTransport();
}

/** リード／ハモリから2本のガイドを作る（メインのガイドはリード）。 */
async function applyHarmonyGuides(lead, backing) {
  setStatus('ハモリのガイドを作成しています…');
  const [leadAnalysis, backingAnalysis] = await Promise.all([
    analyzeReference(lead),
    analyzeReference(backing),
  ]);
  if (!app.ref) return;

  app.ref.frames = leadAnalysis.frames;
  app.ref.hopSec = leadAnalysis.hopSec;
  app.ref.segments = leadAnalysis.segments;
  const backingVoiced = backingAnalysis.frames.some((frame) => frame.hz);
  app.ref.minMidi = backingVoiced ? Math.min(leadAnalysis.minMidi, backingAnalysis.minMidi) : leadAnalysis.minMidi;
  app.ref.maxMidi = backingVoiced ? Math.max(leadAnalysis.maxMidi, backingAnalysis.maxMidi) : leadAnalysis.maxMidi;
  app.ref.harmonyFrames = backingVoiced ? backingAnalysis.frames : null;
  app.ref.harmonyHopSec = backingAnalysis.hopSec;

  resetSession();
  el.harmonyLegend.classList.toggle('hidden', !backingVoiced);
  el.trackSub.textContent = `${formatTime(app.ref.duration)} ・ ${leadAnalysis.segments.length} 音符（リード）＋ハモリのガイド`;
}

/** リード／ハモリのバッファーをガイドごと反映する（外部ファイルの読み込みにも使う）。 */
async function applyHarmonyBuffers(lead, backing) {
  pausePlayback();
  app.ref.leadBuffer = lead;
  app.ref.backingBuffer = backing;
  setMixer('harmony', app.mixer.harmony);
  await applyHarmonyGuides(lead, backing);
  updateTransport();
}

/** UVR など外部ツールで分離したリード／ハモリの WAV を読み込む。 */
async function loadHarmonyFile(input, part) {
  const file = input.files?.[0];
  if (!file || !app.ref) return;
  try {
    await ensureCtx();
    const buffer = await app.ctx.decodeAudioData(await file.arrayBuffer());
    if (part === 'lead') app.importLead = buffer;
    else app.importBacking = buffer;

    const lead = app.importLead ?? app.ref.leadBuffer;
    const backing = app.importBacking ?? app.ref.backingBuffer;
    if (!lead || !backing) {
      setStatus('リードとハモリの両方の WAV を選んでください。');
      return;
    }
    await applyHarmonyBuffers(lead, backing);
    setStatus('外部で分離したリード／ハモリを読み込みました。');
  } catch (error) {
    console.error(error);
    setStatus(`音源を読み込めませんでした: ${error.message}`, 'error');
  }
}

async function separateHarmony() {
  if (!app.ref || app.harmonySeparating || !app.harmonyAvailable) return;
  app.harmonySeparating = true;
  updateTransport();

  const started = Date.now();
  const timer = setInterval(() => {
    const sec = Math.round((Date.now() - started) / 1000);
    setStatus(`ハモリを分離しています… ${sec} 秒（CPU では数分かかることがあります）`);
  }, 1000);
  setStatus('ハモリを分離しています…');

  try {
    const wav = encodeWav(app.ref.buffer);
    const response = await fetch(apiUrl('/api/harmony'), {
      method: 'POST',
      headers: { 'content-type': 'audio/wav' },
      body: wav,
    });
    if (!response.ok) throw new Error((await response.text()) || response.statusText);
    const info = await response.json();

    const [leadBytes, backingBytes] = await Promise.all([
      fetch(apiUrl(info.lead)).then((r) => {
        if (!r.ok) throw new Error('リードの取得に失敗しました');
        return r.arrayBuffer();
      }),
      fetch(apiUrl(info.backing)).then((r) => {
        if (!r.ok) throw new Error('ハモリの取得に失敗しました');
        return r.arrayBuffer();
      }),
    ]);
    const [lead, backing] = await Promise.all([
      app.ctx.decodeAudioData(leadBytes),
      app.ctx.decodeAudioData(backingBytes),
    ]);

    pausePlayback();
    await applyHarmonyBuffers(lead, backing);
    setStatus('ハモリ分離が完了しました。ミキサーの「ハモリ」フェーダーで音量を調整できます。');
  } catch (error) {
    console.error(error);
    setStatus(`ハモリ分離に失敗しました: ${error.message}`, 'error');
  } finally {
    clearInterval(timer);
    app.harmonySeparating = false;
    updateTransport();
  }
}

// ---------------------------------------------------------------- 保存と呼び出し

// 音声の保存形式。WebCodecs が使えるブラウザでは Opus で圧縮する（WAV の約 1/10）。
function canUseOpus() {
  return typeof AudioEncoder !== 'undefined' && typeof AudioDecoder !== 'undefined';
}

/** Opus は 48kHz 前提なので、オフラインレンダリングでリサンプリングする。 */
async function resampleTo48k(buffer) {
  if (buffer.sampleRate === 48000) return buffer;
  const offline = new OfflineAudioContext(
    buffer.numberOfChannels,
    Math.ceil(buffer.duration * 48000),
    48000,
  );
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.connect(offline.destination);
  source.start();
  return offline.startRendering();
}

/** AudioBuffer を Opus にエンコードする（20ms フレーム）。 */
async function encodeOpus(buffer) {
  const resampled = await resampleTo48k(buffer);
  const channels = resampled.numberOfChannels;
  const chunks = [];
  const packets = [];
  let encodeError = null;

  const encoder = new AudioEncoder({
    output: (chunk) => {
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      chunks.push(bytes);
      packets.push(bytes.byteLength);
    },
    error: (error) => {
      encodeError = error;
    },
  });
  encoder.configure({
    codec: 'opus',
    sampleRate: 48000,
    numberOfChannels: channels,
    bitrate: 128000,
  });

  const block = 960; // 20ms
  const channelData = [];
  for (let c = 0; c < channels; c++) channelData.push(resampled.getChannelData(c));
  for (let start = 0; start < resampled.length; start += block) {
    const frames = Math.min(block, resampled.length - start);
    const interleaved = new Float32Array(frames * channels);
    for (let c = 0; c < channels; c++) {
      const channel = channelData[c];
      for (let i = 0; i < frames; i++) interleaved[i * channels + c] = channel[start + i];
    }
    encoder.encode(
      new AudioData({
        format: 'f32',
        sampleRate: 48000,
        numberOfFrames: frames,
        numberOfChannels: channels,
        timestamp: Math.round((start / 48000) * 1e6),
        data: interleaved,
      }),
    );
  }
  await encoder.flush();
  encoder.close();
  if (encodeError) throw encodeError;

  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return { codec: 'opus', data: merged.buffer, packets, sampleRate: 48000, channels };
}

/** Opus のパケット列を AudioBuffer に戻す。 */
async function decodeOpusEntry(data, meta) {
  const channels = meta.channels || 1;
  const sampleRate = meta.sampleRate || 48000;
  const packets = meta.packets || [];
  const channelParts = Array.from({ length: channels }, () => []);
  let total = 0;
  let decodeError = null;

  const decoder = new AudioDecoder({
    output: (audioData) => {
      const count = Math.min(channels, audioData.numberOfChannels);
      for (let c = 0; c < count; c++) {
        const part = new Float32Array(audioData.numberOfFrames);
        audioData.copyTo(part, { planeIndex: c, format: 'f32-planar' });
        channelParts[c].push(part);
      }
      total += audioData.numberOfFrames;
      audioData.close();
    },
    error: (error) => {
      decodeError = error;
    },
  });
  decoder.configure({ codec: 'opus', sampleRate, numberOfChannels: channels });

  const bytes = new Uint8Array(data);
  let offset = 0;
  for (let i = 0; i < packets.length; i++) {
    decoder.decode(
      new EncodedAudioChunk({
        type: 'key',
        timestamp: Math.round((i * 0.02) * 1e6),
        data: bytes.subarray(offset, offset + packets[i]),
      }),
    );
    offset += packets[i];
  }
  await decoder.flush();
  decoder.close();
  if (decodeError) throw decodeError;

  const buffer = app.ctx.createBuffer(channels, total, sampleRate);
  for (let c = 0; c < channels; c++) {
    const merged = new Float32Array(total);
    let at = 0;
    for (const part of channelParts[c]) {
      merged.set(part, at);
      at += part.length;
    }
    buffer.copyToChannel(merged, c);
  }
  return buffer;
}

/** バンドル内の音声エントリーを AudioBuffer に戻す（WAV / Opus 両対応）。 */
async function decodeBundleEntry(bundle, key) {
  if (!app.ctx) await ensureCtx();
  const meta = bundle.entryMeta?.[key];
  const codec = meta?.codec ?? 'wav';
  if (codec === 'wav') return app.ctx.decodeAudioData(bundle.entries[key]);
  if (codec === 'opus') return decodeOpusEntry(bundle.entries[key], meta);
  throw new Error(`未対応の保存形式です（${codec}）`);
}

/** 現在の原曲と分離音源から保存用バンドルを組み立てる。 */
async function buildBundle() {
  const name = el.saveName.value.trim() || app.ref.name.replace(/\.[^.]+$/, '') || '原曲';
  const tracks = [
    ['mix', app.ref.buffer],
    ['vocals', app.ref.vocalsBuffer],
    ['instrumental', app.ref.instrumentalBuffer],
  ];
  if (app.ref.leadBuffer) tracks.push(['lead', app.ref.leadBuffer]);
  if (app.ref.backingBuffer) tracks.push(['backing', app.ref.backingBuffer]);
  const entries = [];
  for (const [key, buffer] of tracks) {
    if (canUseOpus()) {
      entries.push({ key, ...(await encodeOpus(buffer)) });
    } else {
      entries.push({ key, codec: 'wav', data: encodeWav(buffer) });
    }
  }
  // 動画も読み込み済みなら一緒に保存する
  let videoMime;
  if (app.videoBlob) {
    entries.push({ key: 'video', data: await app.videoBlob.arrayBuffer() });
    videoMime = app.videoBlob.type || 'video/mp4';
  }

  const data = encodeBundle({
    name,
    createdAt: new Date().toISOString(),
    duration: app.ref.duration,
    mixer: { ...app.mixer },
    parts: { ...app.parts },
    partLevels: { ...app.partLevels },
    videoMime,
    entries,
  });
  return { name, data };
}

/** 分離済みの原曲を 1 ファイル（.vtvoice）にまとめて保存する。 */
async function saveBundle() {
  if (!app.ref?.instrumentalBuffer) return;
  const { name, data } = await buildBundle();

  const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${name.replace(/[\\/:*?"<>|]/g, '_')}.${BUNDLE_EXTENSION}`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);

  setStatus(
    `「${name}」を保存しました（${(data.byteLength / 1048576).toFixed(1)} MB）。次回は「ファイルを開く」で読み込めます。`,
  );
}

/** 保存ファイルを開いて、原曲と分離音源をセットする。 */
async function loadBundle(file, array) {
  await ensureCtx();
  const bundle = decodeBundle(array);
  const name = bundle.name || file.name.replace(/\.[^.]+$/, '');
  if (!bundle.entries.mix) throw new Error('ミックス音源が入っていません');

  const mix = await decodeBundleEntry(bundle, 'mix');
  await loadReference({ name, buffer: mix });
  if (!app.ref) return;

  // 保存時に動画が入っていれば復元する
  if (bundle.entries.video) {
    setVideoSource(new Blob([bundle.entries.video], { type: bundle.videoMime || 'video/mp4' }));
  }

  if (!bundle.entries.vocals || !bundle.entries.instrumental) {
    setStatus(`「${name}」を読み込みました。`);
    return;
  }

  const [vocals, instrumental] = await Promise.all([
    decodeBundleEntry(bundle, 'vocals'),
    decodeBundleEntry(bundle, 'instrumental'),
  ]);
  await applyStems(vocals, instrumental);

  // ハモリ分離まで保存されていれば復元する
  if (bundle.entries.lead && bundle.entries.backing) {
    const [lead, backing] = await Promise.all([
      decodeBundleEntry(bundle, 'lead'),
      decodeBundleEntry(bundle, 'backing'),
    ]);
    app.ref.leadBuffer = lead;
    app.ref.backingBuffer = backing;
    await applyHarmonyGuides(lead, backing);
    updateTransport();
  }

  // 保存時のミキサー位置を復元する
  if (bundle.mixer) {
    setMixer('mix', bundle.mixer.mix ?? 100);
    setMixer('vocals', bundle.mixer.vocals ?? 100);
    setMixer('instrumental', bundle.mixer.instrumental ?? 100);
    setMixer('harmony', bundle.mixer.harmony ?? 100);
  }
  if (bundle.parts) {
    app.parts = { lead: true, harmony: true, instrumental: true, ...bundle.parts };
  }
  if (bundle.partLevels) {
    app.partLevels = { lead: 100, harmony: 100, instrumental: 100, ...bundle.partLevels };
  }
  updatePartButtons();
  setStatus(`「${name}」を読み込みました。カラオケ再生できます。`);
}

// ------------------------------------------------------------------ クラウド保存

const CLOUD_SETTINGS_KEY = 'voiceTrader.cloud';
const CLOUD_PREFIX = 'projects/';

function loadCloudSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(CLOUD_SETTINGS_KEY) || '{}');
    app.cloudApi = saved.api || '';
    app.cloudToken = saved.token || '';
  } catch {
    app.cloudApi = '';
    app.cloudToken = '';
  }
}

function saveCloudSettings() {
  try {
    localStorage.setItem(CLOUD_SETTINGS_KEY, JSON.stringify({ api: app.cloudApi, token: app.cloudToken }));
  } catch {
    /* 保存できなくても動作に影響はない */
  }
}

/** 入力欄の URL・合言葉をアプリに反映して保存する。 */
function applyCloudInputs() {
  app.cloudApi = el.cloudApi.value.trim();
  app.cloudToken = el.cloudToken.value;
  saveCloudSettings();
}

async function cloudRequest(path, options = {}) {
  if (!app.cloudApi) throw new Error('Worker の URL を入力してください');
  const response = await fetch(app.cloudApi.replace(/\/+$/, '') + path, {
    ...options,
    headers: { 'x-auth-token': app.cloudToken, ...(options.headers || {}) },
  });
  if (!response.ok) {
    let message = response.statusText || `HTTP ${response.status}`;
    try {
      message = (await response.json()).error || message;
    } catch {
      /* JSON でないエラーは statusText のまま */
    }
    throw new Error(message);
  }
  return response;
}

async function cloudRefresh() {
  try {
    const response = await cloudRequest('/api/projects');
    const data = await response.json();
    app.cloudProjects = data.projects || [];
    app.cloudConnected = true;
    renderCloudList();
    updateTransport();
    setStatus(`クラウドのプロジェクトを ${app.cloudProjects.length} 件読み込みました。`);
  } catch (error) {
    app.cloudConnected = false;
    updateTransport();
    setStatus(`クラウドに接続できません: ${error.message}`, 'error');
  }
}

function renderCloudList() {
  el.cloudList.textContent = '';
  if (!app.cloudProjects.length) {
    const empty = document.createElement('p');
    empty.className = 'cloud-empty';
    empty.textContent = '保存されたプロジェクトはありません。';
    el.cloudList.append(empty);
    return;
  }
  for (const project of app.cloudProjects) {
    const item = document.createElement('div');
    item.className = 'cloud-item';

    const info = document.createElement('div');
    info.className = 'cloud-info';
    const name = document.createElement('strong');
    name.textContent = project.name;
    const meta = document.createElement('span');
    const date = project.uploaded ? new Date(project.uploaded).toLocaleString() : '';
    meta.textContent = `${date} ・ ${(project.size / 1048576).toFixed(1)} MB`;
    info.append(name, meta);

    const open = document.createElement('button');
    open.className = 'btn ghost small';
    open.type = 'button';
    open.textContent = '開く';
    open.addEventListener('click', () => cloudOpen(project));

    const remove = document.createElement('button');
    remove.className = 'btn ghost small';
    remove.type = 'button';
    remove.textContent = '削除';
    remove.addEventListener('click', () => cloudDelete(project));

    item.append(info, open, remove);
    el.cloudList.append(item);
  }
}

// Worker のリクエストサイズ上限（100MB）を避けるため、大きいファイルは分割して送る
const CLOUD_MAX_PART = 8 * 1024 * 1024;

async function cloudUpload(name, data) {
  const path = `/api/projects/${encodeURIComponent(`${name}.vtvoice`)}`;
  if (data.byteLength <= CLOUD_MAX_PART) {
    await cloudRequest(path, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: data,
    });
    return;
  }

  const start = await (await cloudRequest(`${path}/multipart`, { method: 'POST' })).json();
  const uploadId = encodeURIComponent(start.uploadId);
  const total = Math.ceil(data.byteLength / CLOUD_MAX_PART);
  const parts = [];
  try {
    for (let i = 0; i < total; i++) {
      setStatus(`クラウドに保存しています… ${i + 1}/${total}`);
      const response = await cloudRequest(`${path}/multipart/${i + 1}?uploadId=${uploadId}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/octet-stream' },
        body: data.slice(i * CLOUD_MAX_PART, (i + 1) * CLOUD_MAX_PART),
      });
      parts.push(await response.json());
    }
    await cloudRequest(`${path}/multipart/complete?uploadId=${uploadId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ parts }),
    });
  } catch (error) {
    await cloudRequest(`${path}/multipart/abort?uploadId=${uploadId}`, { method: 'DELETE' }).catch(() => {});
    throw error;
  }
}

async function cloudSave() {
  if (!app.ref?.instrumentalBuffer) return;
  applyCloudInputs();
  try {
    const { name, data } = await buildBundle();
    setStatus(`「${name}」をクラウドに保存しています…（${(data.byteLength / 1048576).toFixed(1)} MB）`);
    await cloudUpload(name, data);
    setStatus(`「${name}」をクラウドに保存しました。`);
    await cloudRefresh();
  } catch (error) {
    setStatus(`クラウドへの保存に失敗しました: ${error.message}`, 'error');
  }
}

async function cloudOpen(project) {
  try {
    const fileName = project.key.replace(new RegExp(`^${CLOUD_PREFIX}`), '');
    setStatus(`「${project.name}」をクラウドから読み込んでいます…`);
    const response = await cloudRequest(`/api/projects/${encodeURIComponent(fileName)}`);
    const array = await response.arrayBuffer();
    await loadBundle({ name: project.name }, array);
  } catch (error) {
    setStatus(`クラウドからの読み込みに失敗しました: ${error.message}`, 'error');
  }
}

async function cloudDelete(project) {
  if (!window.confirm(`「${project.name}」をクラウドから削除しますか？`)) return;
  try {
    const fileName = project.key.replace(new RegExp(`^${CLOUD_PREFIX}`), '');
    await cloudRequest(`/api/projects/${encodeURIComponent(fileName)}`, { method: 'DELETE' });
    setStatus(`「${project.name}」を削除しました。`);
    await cloudRefresh();
  } catch (error) {
    setStatus(`削除に失敗しました: ${error.message}`, 'error');
  }
}

// ---------------------------------------------------------------------- ミキサー

/** フェーダー値（0〜150、100 がユニティ）→ リニアゲイン。
 *  100 以下は二乗カーブ（0 = 無音）、100 以上は +10 dB までの直線。 */
function mixerGain(value) {
  const v = clamp(value, 0, 150);
  if (v <= 100) return Math.pow(v / 100, 2);
  return Math.pow(10, ((v - 100) / 50) * (10 / 20));
}

/** フェーダー値を dB 表記にする（mixerGain の逆）。 */
function formatDb(value) {
  const v = clamp(Number(value) || 0, 0, 150);
  if (v === 0) return '-∞ dB';
  const db = v <= 100 ? 40 * Math.log10(v / 100) : (v - 100) / 5;
  if (Math.abs(db) < 0.5) return '0 dB';
  const text = db.toFixed(0);
  return `${db > 0 ? '+' : ''}${text} dB`;
}

/** フェーダー値を右側のメーター（0〜100%）に反映する。 */
function refreshMeter(input) {
  const min = Number(input.min) || 0;
  const max = Number(input.max) || 100;
  const ratio = max > min ? clamp((Number(input.value) - min) / (max - min), 0, 1) : 0;
  input.closest('.channel-strip')?.style.setProperty('--level', `${(ratio * 100).toFixed(1)}%`);
}

// 音量チャンネル（原曲・ボーカル・伴奏）のメーターは実際の音声レベルで動かす
const meterData = new Uint8Array(1024);
const meterLevel = { mix: 0, vocals: 0, instrumental: 0, harmony: 0 };

function updateLiveMeters() {
  const analysers = app.playback?.analysers;
  for (const track of ['mix', 'vocals', 'instrumental', 'harmony']) {
    const { input } = mixerControls(track);
    let target = 0;
    const analyser = analysers?.[track];
    if (analyser) {
      analyser.getByteTimeDomainData(meterData);
      let sum = 0;
      for (const sample of meterData) {
        const v = (sample - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / meterData.length);
      // -48〜0 dB を 0〜100% に割り当てる
      const db = 20 * Math.log10(rms || 1e-6);
      target = clamp((db + 48) / 48, 0, 1) * 100;
    }
    // ピークを保持しつつ滑らかに落下させる
    meterLevel[track] = Math.max(target, meterLevel[track] * 0.9);
    input.closest('.channel-strip')?.style.setProperty('--level', `${meterLevel[track].toFixed(1)}%`);
  }
}

function setMixer(track, value) {
  const level = Math.round(clamp(Number(value) || 0, 0, 150));
  app.mixer[track] = level;
  const { input, output } = mixerControls(track);
  if (input.value !== String(level)) input.value = String(level);
  output.textContent = formatDb(level);

  const gain = app.playback?.gains?.[track];
  if (gain && app.ctx) {
    gain.gain.setTargetAtTime(channelGainValue(track), app.ctx.currentTime, 0.02);
  }
}

function mixerControls(track) {
  if (track === 'mix') return { input: el.mixFader, output: el.mixFaderOut };
  if (track === 'vocals') return { input: el.vocalFader, output: el.vocalFaderOut };
  if (track === 'harmony') return { input: el.harmonyFader, output: el.harmonyFaderOut };
  return { input: el.instrumentFader, output: el.instrumentFaderOut };
}

/** チャンネルの実際のゲイン（フェーダー値 × ON/OFF）。 */
function channelGainValue(track) {
  const part = track === 'vocals' ? 'lead' : track === 'harmony' ? 'harmony' : track === 'instrumental' ? 'instrumental' : null;
  const on = part ? app.parts[part] : true;
  return on ? mixerGain(app.mixer[track]) : 0;
}

/** パートとミキサーのチャンネルの対応。 */
const PART_TRACKS = { lead: 'vocals', harmony: 'harmony', instrumental: 'instrumental' };

/** 原曲／ボーカル／ハモリ／カラオケの ON/OFF。OFF にしたときのフェーダー位置は覚えておく。 */
function togglePart(part) {
  if (part === 'all') {
    app.parts = { lead: true, harmony: true, instrumental: true };
    for (const [key, track] of Object.entries(PART_TRACKS)) {
      setMixer(track, app.partLevels[key] ?? 100);
    }
  } else {
    const track = PART_TRACKS[part];
    if (app.parts[part]) {
      // OFF: 今の位置を覚えて 0 にする
      if (app.mixer[track] > 0) app.partLevels[part] = app.mixer[track];
      app.parts[part] = false;
      setMixer(track, 0);
    } else {
      // ON: 覚えていた位置に戻す
      app.parts[part] = true;
      setMixer(track, app.partLevels[part] ?? 100);
    }
  }
  updatePartButtons();

  const labels = { lead: 'ボーカル', harmony: 'ハモリ', instrumental: 'カラオケ' };
  setStatus(
    part === 'all'
      ? 'すべてのパートを ON にしました。'
      : `${labels[part]}を ${app.parts[part] ? 'ON' : 'OFF'} にしました。`,
  );
}

/** ON のままフェーダーを動かしたら、その位置を覚え直す。 */
function rememberPartLevel(part, input) {
  const value = Number(input.value);
  if (app.parts[part] && value > 0) app.partLevels[part] = value;
}

function updatePartButtons() {
  const all = app.parts.lead && app.parts.harmony && app.parts.instrumental;
  for (const button of document.querySelectorAll('.track-btn[data-part]')) {
    const part = button.dataset.part;
    const on = part === 'all' ? all : app.parts[part];
    button.classList.toggle('active', !!on);
    button.setAttribute('aria-pressed', String(!!on));
  }
}

// -------------------------------------------------------------------- セッション

function resetSession() {
  app.liveFrames = [];
  app.tracker.reset();
  app.highestMidi = null;
  app.missRun = 0;
  app.lastCompare = null;
  app.jumpBadgeUntil = 0;
  app.smoother.reset();
  resetAutoRange();
}

function switchMode(mode) {
  if (app.mode === mode) return;
  app.mode = mode;
  if (mode === 'free') pausePlayback();
  resetSession();
  app.lastFreeT = 0;
  if (app.ctx) app.micStartCtx = app.ctx.currentTime;
  el.modePractice.classList.toggle('active', mode === 'practice');
  el.modeFree.classList.toggle('active', mode === 'free');
  el.youtubePanel.classList.toggle('hidden', mode !== 'free');
  syncVideoArea();
  if (mode === 'free') {
    el.trackSub.textContent = 'マイクの音程をリアルタイムに表示します。';
  } else if (app.ref) {
    el.trackSub.textContent = `${formatTime(app.ref.duration)} ・ ${app.ref.segments.length} 音符を検出`;
  } else {
    el.trackSub.textContent = '音声ファイルを読み込むと、原曲の音程を解析して基準線を表示します。';
  }
  updateTransport();
}

// ---------------------------------------------------------------------- 再生

async function startPlayback() {
  if (!app.ref || app.playing || app.mode === 'free') return;
  await ensureCtx();
  if (app.playPos >= app.ref.duration - 0.05) app.playPos = 0;

  const startAt = app.ctx.currentTime + 0.03;
  const offset = app.playPos;
  const sources = [];
  const gains = {};
  const analysers = {};
  let leader = null;

  // 原曲（マスター）チャンネル: 全体の音量と実音量メーター
  const masterGain = app.ctx.createGain();
  masterGain.gain.value = mixerGain(app.mixer.mix);
  const masterAnalyser = app.ctx.createAnalyser();
  masterAnalyser.fftSize = 1024;
  masterAnalyser.smoothingTimeConstant = 0.4;
  masterGain.connect(masterAnalyser);
  masterAnalyser.connect(app.ctx.destination);
  gains.mix = masterGain;
  analysers.mix = masterAnalyser;

  if (app.ref.vocalsBuffer && app.ref.instrumentalBuffer) {
    // 分離済み: 各ステムを同時に再生し、ミキサーのゲインで音量を決める
    const addStem = (track, buffer) => {
      const gain = app.ctx.createGain();
      gain.gain.value = channelGainValue(track);

      // ゲイン後の実音量をメーター用に測る
      const analyser = app.ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.4;
      gain.connect(analyser);
      analyser.connect(masterGain);

      const source = app.ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      source.start(startAt, offset);

      sources.push(source);
      gains[track] = gain;
      analysers[track] = analyser;
      leader = source;
    };

    addStem('vocals', app.ref.leadBuffer ?? app.ref.vocalsBuffer);
    addStem('instrumental', app.ref.instrumentalBuffer);
    if (app.ref.backingBuffer) addStem('harmony', app.ref.backingBuffer);
  } else {
    const source = app.ctx.createBufferSource();
    source.buffer = app.ref.buffer;
    source.connect(masterGain);
    source.start(startAt, offset);
    sources.push(source);
    leader = source;
  }

  leader.onended = () => {
    if (app.playback?.leader !== leader) return;
    app.playing = false;
    app.playback = null;
    app.playPos = app.ref.duration;
    updateTransport();
  };
  app.playback = { sources, gains, analysers, leader, startedAt: startAt, offset };
  app.playing = true;
  updateTransport();
}

function pausePlayback() {
  if (!app.playing) return;
  app.playPos = refTimeNow();
  if (app.playback) {
    for (const source of app.playback.sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        /* すでに停止済み */
      }
    }
  }
  app.playback = null;
  app.playing = false;
  updateTransport();
}

function togglePlayback() {
  if (app.playing) pausePlayback();
  else startPlayback();
}

async function seek(t) {
  if (!app.ref) return;
  const target = clamp(t, 0, app.ref.duration);
  app.liveFrames = [];
  app.lastCompare = null;
  app.missRun = 0;
  if (app.playing) {
    pausePlayback();
    app.playPos = target;
    await startPlayback();
  } else {
    app.playPos = target;
    if (el.video.src && Number.isFinite(el.video.duration)) {
      el.video.currentTime = clamp(target, 0, el.video.duration);
    }
  }
}

function updateTransport() {
  const canPlay = !!app.ref && app.mode !== 'free';
  el.playBtn.disabled = !canPlay;
  el.rewBtn.disabled = !canPlay;
  el.ffBtn.disabled = !canPlay;
  el.stopBtn.disabled = !canPlay;
  el.seek.disabled = !canPlay;
  if (app.ref) el.seek.max = String(app.ref.duration);
  el.playBtn.setAttribute('aria-label', app.playing ? '一時停止' : '再生');
  el.micBtn.textContent = 'マイク';
  el.micBtn.setAttribute('aria-label', app.micRunning ? 'マイク停止' : 'マイク開始');
  el.micBtn.classList.toggle('active', app.micRunning);
  el.playBtn.classList.toggle('playing', app.playing);
  const hasStems = !!app.ref?.instrumentalBuffer;
  el.mixFader.disabled = !app.ref;
  el.vocalFader.disabled = !hasStems;
  el.instrumentFader.disabled = !hasStems;
  el.harmonyFader.disabled = !app.ref?.backingBuffer;
  el.harmonyBtn.disabled = !app.ref || !app.harmonyAvailable || app.harmonySeparating;
  el.harmonyBtn.textContent = app.harmonySeparating
    ? '分離中…'
    : app.ref?.backingBuffer
      ? '分離済み'
      : 'ハモリ分離';
  el.separateBtn.disabled = !app.ref || !app.separationAvailable || app.separating;
  el.separateBtn.textContent = app.separating
    ? '分離中…'
    : app.ref?.instrumentalBuffer
      ? '分離済み'
      : 'ボーカル分離';
  el.saveBtn.disabled = !app.ref?.instrumentalBuffer;
  el.cloudSaveBtn.disabled = !app.ref?.instrumentalBuffer;
}

// ------------------------------------------------------------------------ マイク

function rmsThreshold() {
  return 0.01 * Math.pow(0.1, app.sensitivity / 100);
}

async function toggleMic() {
  if (app.micRunning) {
    stopMic();
    return;
  }
  try {
    await ensureCtx();
    setStatus('マイクを準備しています…');
    app.mic = await startMic(app.ctx, {
      onFrame: onMicFrame,
      onError: (error) => setStatus(`音声処理エラー: ${error.message}`, 'error'),
      getRmsThreshold: rmsThreshold,
    });
    app.micRunning = true;
    app.micStartCtx = app.ctx.currentTime;
    app.frameDt = 512 / app.ctx.sampleRate;
    app.smoother.reset();
    updateTransport();
    setStatus(
      app.mode === 'practice'
        ? 'マイク入力中。音程は再生位置に表示されます。「再生」で曲に合わせて流れます。'
        : 'マイク入力中。ヘッドホンで原曲を聞きながら歌うと精度が上がります。',
    );
  } catch (error) {
    console.error(error);
    setStatus(`マイクを使用できません: ${error.message || error.name}`, 'error');
  }
}

// マイク感度チャンネルのメーターには、マイク入力の大きさを表示する
let micMeterLevel = 0;

function updateMicMeter(rms) {
  const db = 20 * Math.log10(rms || 1e-6);
  const target = clamp((db + 48) / 48, 0, 1) * 100;
  micMeterLevel = Math.max(target, micMeterLevel * 0.85);
  el.sensitivity.closest('.channel-strip')?.style.setProperty('--level', `${micMeterLevel.toFixed(1)}%`);
}

function stopMic() {
  app.mic?.stop();
  app.mic = null;
  app.micRunning = false;
  app.lastFreeT = freeTimeNow();
  micMeterLevel = 0;
  refreshMeter(el.sensitivity);
  updateTransport();
}

function onMicFrame(raw) {
  updateMicMeter(raw.rms);
  const processed = app.smoother.push(raw);
  if (!processed) return;

  // マイクフレームの時刻は tCtx（AudioContext の時間）
  const frameTime = processed.tCtx ?? processed.t;
  let t;
  if (app.mode === 'practice') {
    // 再生中は曲の時間、停止中は現在の再生位置に表示する
    t = app.playing && app.playback
      ? frameTime - app.playback.startedAt + app.playback.offset - app.offsetSec
      : app.playPos;
  } else {
    t = frameTime - app.micStartCtx;
    app.lastFreeT = Math.max(app.lastFreeT, t);
  }

  ingestFrame({
    t,
    hz: processed.hz,
    clarity: processed.clarity,
    rms: processed.rms,
    dt: app.frameDt,
  });
}

// ------------------------------------------------------------------- フレーム処理

function ingestFrame(frame) {
  if (!Number.isFinite(frame.t)) return;
  const dt = frame.dt ?? 0.02;

  if (frame.hz && frame.clarity >= 0.7) {
    const midi = hzToMidi(frame.hz);
    if (app.highestMidi == null || midi > app.highestMidi) app.highestMidi = midi;
    // 表示音域を歌った音に合わせて広げる（C5 以上も切れない）
    if (app.rangeAuto && (midi < app.autoLo || midi > app.autoHi)) {
      const expanded = expandRange({ lo: app.autoLo, hi: app.autoHi }, midi);
      app.autoLo = expanded.lo;
      app.autoHi = expanded.hi;
      applyRange();
    }
  }

  if (app.mode === 'practice' && app.ref) {
    frame.t = clamp(frame.t, 0, app.ref.duration);
    const refFrame = frameAt(app.ref, frame.t);
    if (app.playing) {
      if (refFrame?.hz) {
        if (frame.hz) {
          frame.cents = centsBetween(frame.hz, refFrame.hz);
          app.tracker.add(frame.cents, dt);
          app.missRun = 0;
          app.lastCompare = { t: frame.t, cents: frame.cents };
        } else {
          app.missRun += dt;
          // 一瞬の息継ぎは減点しない。0.15 秒以上歌えていない場合だけ減点。
          if (app.missRun > 0.15) app.tracker.addMiss(dt);
          app.lastCompare = { t: frame.t, cents: null };
        }
      }
    } else if (frame.hz) {
      // 停止中は採点せず、現在位置の基準音とのずれだけ色に反映する
      frame.cents = refFrame?.hz ? centsBetween(frame.hz, refFrame.hz) : null;
    }
  }

  const entry = { t: frame.t, hz: frame.hz, clarity: frame.clarity, cents: frame.cents ?? null, rms: frame.rms ?? 0 };
  const last = app.liveFrames.at(-1);
  if (!app.playing && last && Math.abs(last.t - entry.t) < 1e-6) {
    // 停止中は同じ位置に重ねず、最新の 1 フレームだけ表示する
    app.liveFrames[app.liveFrames.length - 1] = entry;
  } else {
    app.liveFrames.push(entry);
  }
  if (app.liveFrames.length > 6000) {
    app.liveFrames.splice(0, app.liveFrames.length - 6000);
  }
}

// ---------------------------------------------------------------------- 表示更新

function lastVoicedFrame() {
  for (let i = app.liveFrames.length - 1; i >= 0; i--) {
    if (app.liveFrames[i].hz) return app.liveFrames[i];
  }
  return null;
}

// ------------------------------------------------------------------ 表示音域

/** 原曲（または現在の状態）に合わせて自動音域をリセットする。 */
function resetAutoRange(analysis = null) {
  if (analysis) {
    app.autoLo = analysis.minMidi;
    app.autoHi = analysis.maxMidi;
  } else if (app.ref) {
    app.autoLo = app.ref.minMidi;
    app.autoHi = app.ref.maxMidi;
  } else {
    app.autoLo = 45;
    app.autoHi = 69;
  }
  applyRange();
}

/** 自動／手動の設定をピアノロールとスライダーに反映する。 */
function applyRange() {
  const range = app.rangeAuto
    ? fitRange(app.autoLo, app.autoHi, { margin: 1 })
    : rangeFromCenterSpan(Number(el.rangeCenter.value), Number(el.rangeSpan.value));
  roll.setRange(range.lo, range.hi);

  const center = (roll.minMidi + roll.maxMidi) / 2;
  const span = (roll.maxMidi - roll.minMidi) / 12;
  el.rangeCenterOut.textContent = midiToNoteName(center);
  el.rangeSpanOut.textContent = `${span.toFixed(1)} oct`;
  el.rangeLabel.textContent = `${midiToNoteName(roll.minMidi)}–${midiToNoteName(roll.maxMidi)}`;
  if (app.rangeAuto) {
    el.rangeCenter.value = String(Math.round(center));
    el.rangeSpan.value = String(Math.round(span * 2) / 2);
  }
  el.rangeCenter.disabled = app.rangeAuto;
  el.rangeSpan.disabled = app.rangeAuto;
  refreshMeter(el.rangeCenter);
  refreshMeter(el.rangeSpan);
}

/** 直近2秒の音程の安定度（0〜100）。 */
function stabilityScore() {
  const now = freeTimeNow();
  const cents = [];
  for (let i = app.liveFrames.length - 1; i >= 0; i--) {
    const frame = app.liveFrames[i];
    if (frame.t < now - 2) break;
    if (frame.hz) cents.push(centsOffPitch(frame.hz));
  }
  if (cents.length < 8) return null;
  const mean = cents.reduce((sum, v) => sum + v, 0) / cents.length;
  const sd = Math.sqrt(cents.reduce((sum, v) => sum + (v - mean) ** 2, 0) / cents.length);
  return Math.max(0, Math.min(100, 100 - sd));
}

/** 直近の音程が半音以上動いているか（Moving 表示用）。 */
function isMoving(now) {
  const recent = [];
  const older = [];
  for (let i = app.liveFrames.length - 1; i >= 0; i--) {
    const frame = app.liveFrames[i];
    if (frame.t < now - 0.55) break;
    if (!frame.hz) continue;
    if (frame.t >= now - 0.25) recent.push(hzToMidi(frame.hz));
    else older.push(hzToMidi(frame.hz));
  }
  if (recent.length < 3 || older.length < 3) return false;
  const average = (list) => list.reduce((sum, value) => sum + value, 0) / list.length;
  return Math.abs(average(recent) - average(older)) >= 0.7;
}

function updateHud(now) {
  const practice = app.mode === 'practice';

  if (practice) {
    const score = app.tracker.score;
    el.scoreLabel.textContent = '音程一致度';
    el.scoreValue.textContent = score == null ? '--' : score.toFixed(1);
    el.scoreSuffix.textContent = '/100';
  } else {
    const stability = stabilityScore();
    el.scoreLabel.textContent = '音程安定スコア';
    el.scoreValue.textContent = stability == null ? '--' : stability.toFixed(0);
    el.scoreSuffix.textContent = stability == null ? '' : '点';
  }

  const latest = lastVoicedFrame();
  const fresh = latest && now - latest.t < 0.5;

  if (fresh) {
    const midi = hzToMidi(latest.hz);
    // 最高音の欄は常に確保しておく（出たり消えたりで幅が変わらないように）
    const peak = app.highestMidi != null ? midiToNoteName(app.highestMidi) : '--';
    el.noteValue.textContent = midiToNoteName(midi) + (practice ? ` (最高 ${peak})` : '');
  } else {
    el.noteValue.textContent = '--';
  }

  const lastFrame = app.liveFrames.at(-1);
  const lastFresh = lastFrame && now - lastFrame.t < 0.4;

  let judge = 'none';
  if (practice) {
    if (app.playing && lastFresh && !lastFrame.hz && lastFrame.rms > rmsThreshold() * 2) {
      // 声ではなく息（無声音）だが入力がある
      judge = 'breath';
    } else if (app.playing && app.lastCompare && now - app.lastCompare.t < 0.4 && app.lastCompare.cents != null) {
      judge = judgeForCents(app.lastCompare.cents);
    }
  } else if (lastFresh && !lastFrame.hz && lastFrame.rms > rmsThreshold() * 2) {
    judge = 'breath';
  } else if (fresh) {
    judge = judgeForCents(centsOffPitch(latest.hz));
  }

  el.judgeValue.textContent = JUDGE_LABELS[judge];
  el.judgeValue.dataset.judge = judge;
  el.rollJudge.textContent = judge === 'none' ? '待機中' : `${JUDGE_LABELS[judge]}!`;
  el.rollJudge.dataset.judge = judge;

  // 半音単位のずれ（VocalScope の "-0.8 st Flat" 相当）
  const offsetCents = practice
    ? (app.lastCompare && now - app.lastCompare.t < 0.4 ? app.lastCompare.cents : null)
    : (fresh ? centsOffPitch(latest.hz) : null);
  if (offsetCents != null && Math.abs(offsetCents) >= 30) {
    const semitones = offsetCents / 100;
    el.pitchOffsetBadge.textContent = `${semitones > 0 ? '+' : ''}${semitones.toFixed(1)} st ${semitones < 0 ? 'Flat' : 'Sharp'}`;
    el.pitchOffsetBadge.classList.remove('hidden');
  } else {
    el.pitchOffsetBadge.classList.add('hidden');
  }

  // ハイトーン（原曲の最高音以上で歌っている）
  const highTone = practice && fresh && app.ref
    && Math.round(hzToMidi(latest.hz)) >= Math.round(app.ref.maxMidi);
  el.toneBadge.textContent = highTone ? 'ハイトーン' : '';
  el.toneBadge.classList.toggle('hidden', !highTone);

  // バッジ（Moving / ビブラート安定 / 音程ジャンプ的中）
  let badge = null;
  if (practice && app.playing) {
    if (isMoving(now)) badge = 'Moving';
    const recent = [];
    for (let i = app.liveFrames.length - 1; i >= 0; i--) {
      const f = app.liveFrames[i];
      if (f.t < now - 0.55) break;
      if (f.cents != null) recent.push(f.cents);
    }
    if (!badge && recent.length >= 8) {
      const mean = recent.reduce((a, b) => a + b, 0) / recent.length;
      const variance = recent.reduce((a, b) => a + (b - mean) ** 2, 0) / recent.length;
      const sd = Math.sqrt(variance);
      if (sd >= 10 && sd <= 70 && Math.abs(mean) <= 55) badge = 'ビブラート安定';
    }
    const seg = app.ref ? segmentAt(app.ref.segments, now) : null;
    if (seg && now - seg.start < 0.25 && app.lastCompare?.cents != null && Math.abs(app.lastCompare.cents) <= 50) {
      app.jumpBadgeUntil = seg.start + 1.2;
    }
    if (!badge && app.jumpBadgeUntil > now) badge = '音程ジャンプ的中';
  }
  el.rollBadge.textContent = badge ?? '';
  el.rollBadge.classList.toggle('hidden', !badge);

  // 時間表示
  if (practice) {
    el.timeLabel.textContent = `${formatTime(now)} / ${formatTime(app.ref?.duration ?? 0)}`;
  } else {
    el.timeLabel.textContent = formatTime(now);
  }
}

// -------------------------------------------------------------------- 描画ループ

function buildView(now) {
  const practice = app.mode === 'practice';
  const windowSec = practice ? 7 : 6;
  const playheadRatio = practice ? 0.38 : 0.92;
  return {
    mode: app.mode,
    now,
    windowSec,
    playheadRatio,
    t0: now - windowSec * playheadRatio,
    showReference: practice && !!app.ref,
    refFrames: practice ? app.ref?.frames ?? null : null,
    hopSec: app.ref?.hopSec ?? 0.01,
    harmonyFrames: practice ? app.ref?.harmonyFrames ?? null : null,
    harmonyHopSec: app.ref?.harmonyHopSec ?? app.ref?.hopSec ?? 0.01,
    liveFrames: app.liveFrames,
  };
}

function syncVideo() {
  const v = el.video;
  if (!v.src || !app.ref || v.readyState < 1) return;
  const t = refTimeNow();
  if (app.playing) {
    const duration = Number.isFinite(v.duration) ? v.duration : t;
    if (v.paused) {
      v.currentTime = clamp(t, 0, duration);
      v.play().catch(() => {});
    } else if (Math.abs(v.currentTime - t) > 0.25) {
      v.currentTime = clamp(t, 0, duration);
    }
  } else if (!v.paused) {
    v.pause();
  }
}

function syncSeek() {
  if (!app.ref || app.seeking) return;
  el.seek.value = String(clamp(refTimeNow(), 0, app.ref.duration));
}

function loop() {
  const now = app.mode === 'practice' ? refTimeNow() : freeTimeNow();
  syncVideo();
  syncSeek();
  updateLiveMeters();
  roll.render(buildView(now));
  updateHud(now);
  requestAnimationFrame(loop);
}

// ------------------------------------------------------------------------ 動画

function setVideoSource(blob) {
  if (app.videoUrl) URL.revokeObjectURL(app.videoUrl);
  app.videoBlob = blob;
  app.videoUrl = URL.createObjectURL(blob);
  el.video.src = app.videoUrl;
  el.videoArea.classList.remove('hidden');
  el.video.load();
}

function loadVideoFile(file) {
  setVideoSource(file);
  syncVideoArea();
  setStatus('動画を読み込みました。原曲の再生に合わせて映像も同期します。');
}

// ---------------------------------------------------------------------- YouTube

/** YouTube の URL（または動画 ID）から動画 ID を取り出す。 */
function parseYouTubeId(input) {
  const text = String(input || '').trim();
  if (!text) return null;
  if (/^[\w-]{11}$/.test(text)) return text;
  try {
    const url = new URL(text);
    if (url.hostname === 'youtu.be') return url.pathname.slice(1, 12) || null;
    if (url.hostname.endsWith('youtube.com') || url.hostname.endsWith('youtube-nocookie.com')) {
      const id = url.searchParams.get('v');
      if (id) return id;
      const match = url.pathname.match(/\/(?:embed|shorts|live)\/([\w-]{11})/);
      if (match) return match[1];
    }
  } catch {
    return null;
  }
  return null;
}

function loadYouTube() {
  const id = parseYouTubeId(el.youtubeUrl.value);
  if (!id) {
    setStatus('YouTube の URL を確認してください。', 'error');
    return;
  }
  el.youtubeFrame.src = `https://www.youtube.com/embed/${id}?rel=0`;
  el.youtubeCloseBtn.classList.remove('hidden');
  syncVideoArea();
  setStatus('YouTube 伴奏を読み込みました。プレイヤーの再生ボタンで開始してください。');
}

function clearYouTube() {
  el.youtubeFrame.src = '';
  el.youtubeCloseBtn.classList.add('hidden');
  el.youtubeUrl.value = '';
  syncVideoArea();
}

/** 動画ウインドウに、動画ファイルと YouTube のどちらを出すか決める。 */
function syncVideoArea() {
  const showYouTube = app.mode === 'free' && !!el.youtubeFrame.getAttribute('src');
  el.youtubeFrame.classList.toggle('hidden', !showYouTube);
  el.video.classList.toggle('hidden', showYouTube);
  if (showYouTube) el.videoArea.classList.remove('hidden');
  else if (!el.video.src) el.videoArea.classList.add('hidden');
}

// ------------------------------------------------------------------------ イベント

el.refFile.addEventListener('change', async () => {
  const file = el.refFile.files?.[0];
  if (file) await loadReferenceFile(file);
});

async function loadReferenceFile(file) {
  // 動画ファイルなら、まず映像として表示できるようにしておく
  if (file.type.startsWith('video/')) loadVideoFile(file);
  try {
    await ensureCtx();
    const array = await file.arrayBuffer();
    // 保存ファイル（.vtvoice）なら、原曲と分離音源をまとめて読み込む
    if (isBundle(array)) {
      await loadBundle(file, array);
      return;
    }
    const buffer = await app.ctx.decodeAudioData(array);
    await loadReference({ name: file.name, buffer });
  } catch (error) {
    console.error(error);
    setStatus(
      'このファイルの音声を読み込めませんでした。ブラウザが対応していない形式かもしれません（mp3 / wav / m4a などに変換してお試しください）。',
      'error',
    );
  }
}

// ファイルを画面にドロップしても読み込める
document.addEventListener('dragover', (event) => event.preventDefault());
document.addEventListener('drop', async (event) => {
  event.preventDefault();
  const file = event.dataTransfer?.files?.[0];
  if (file) await loadReferenceFile(file);
});

el.videoFile.addEventListener('change', () => {
  const file = el.videoFile.files?.[0];
  if (file) loadVideoFile(file);
});
el.leadFile.addEventListener('change', () => loadHarmonyFile(el.leadFile, 'lead'));
el.backingFile.addEventListener('change', () => loadHarmonyFile(el.backingFile, 'backing'));
el.youtubeLoadBtn.addEventListener('click', loadYouTube);
el.youtubeUrl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') loadYouTube();
});
el.youtubeCloseBtn.addEventListener('click', clearYouTube);

el.micBtn.addEventListener('click', toggleMic);
el.playBtn.addEventListener('click', togglePlayback);
el.rewBtn.addEventListener('click', () => seek(refTimeNow() - 5));
el.ffBtn.addEventListener('click', () => seek(refTimeNow() + 5));
el.stopBtn.addEventListener('click', async () => {
  pausePlayback();
  await seek(0);
});
// つまみを動かしている間はループからの位置更新を止め、離した時点でシークする
el.seek.addEventListener('pointerdown', () => { app.seeking = true; });
window.addEventListener('pointerup', () => { app.seeking = false; });
window.addEventListener('pointercancel', () => { app.seeking = false; });
el.seek.addEventListener('input', () => {
  if (!app.ref) return;
  el.timeLabel.textContent = `${formatTime(Number(el.seek.value))} / ${formatTime(app.ref.duration)}`;
});
el.seek.addEventListener('change', () => { seek(Number(el.seek.value)); });
el.separateBtn.addEventListener('click', separateVocals);
el.harmonyBtn.addEventListener('click', separateHarmony);
el.saveBtn.addEventListener('click', () => {
  saveBundle().catch((error) => {
    console.error(error);
    setStatus(`保存に失敗しました: ${error.message}`, 'error');
  });
});
el.saveName.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') el.saveBtn.click();
});
el.apiApplyBtn.addEventListener('click', () => setApiBase(el.apiBase.value));
el.apiBase.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') setApiBase(el.apiBase.value);
});
el.cloudConnectBtn.addEventListener('click', () => {
  applyCloudInputs();
  cloudRefresh();
});
el.cloudRefreshBtn.addEventListener('click', () => {
  applyCloudInputs();
  cloudRefresh();
});
el.cloudSaveBtn.addEventListener('click', cloudSave);
for (const button of document.querySelectorAll('.track-btn')) {
  button.addEventListener('click', () => togglePart(button.dataset.part));
}
el.mixFader.addEventListener('input', () => {
  setMixer('mix', el.mixFader.value);
});
el.vocalFader.addEventListener('input', () => {
  setMixer('vocals', el.vocalFader.value);
  rememberPartLevel('lead', el.vocalFader);
});
el.instrumentFader.addEventListener('input', () => {
  setMixer('instrumental', el.instrumentFader.value);
  rememberPartLevel('instrumental', el.instrumentFader);
});
el.harmonyFader.addEventListener('input', () => {
  setMixer('harmony', el.harmonyFader.value);
  rememberPartLevel('harmony', el.harmonyFader);
});

// フェーダーの初期値（リセットで戻す）
const MIXER_DEFAULTS = { mix: 100, vocals: 100, instrumental: 100, harmony: 100 };

el.resetBtn.addEventListener('click', () => {
  // 再生は止めずに、フェーダーだけ初期値に戻す
  for (const [track, value] of Object.entries(MIXER_DEFAULTS)) setMixer(track, value);
  app.parts = { lead: true, harmony: true, instrumental: true };
  app.partLevels = { lead: 100, harmony: 100, instrumental: 100 };
  updatePartButtons();
  for (const [input, value] of [[el.offset, 0], [el.sensitivity, 55]]) {
    input.value = String(value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  app.rangeAuto = true;
  el.autoRangeBtn.classList.add('active');
  el.autoRangeBtn.setAttribute('aria-pressed', 'true');
  applyRange();

  setStatus('すべてのフェーダーを初期値に戻しました。');
});

el.modePractice.addEventListener('click', () => switchMode('practice'));
el.modeFree.addEventListener('click', () => switchMode('free'));

el.offset.addEventListener('input', () => {
  app.offsetSec = Number(el.offset.value) / 1000;
  const ms = Number(el.offset.value);
  el.offsetOut.textContent = `${ms > 0 ? '+' : ''}${ms} ms`;
});

el.sensitivity.addEventListener('input', () => {
  app.sensitivity = Number(el.sensitivity.value);
  el.sensitivityOut.textContent = String(app.sensitivity);
});

el.melodyPriority.addEventListener('change', async () => {
  app.melodyPriority = el.melodyPriority.checked;
  // 読み込み済みの原曲があれば、同じ音源を新しい設定で解析し直す
  if (app.ref) await loadReference({ name: app.ref.name, buffer: app.ref.buffer });
});

el.rangeCenter.addEventListener('input', applyRange);
el.rangeSpan.addEventListener('input', applyRange);
el.autoRangeBtn.addEventListener('click', () => {
  app.rangeAuto = !app.rangeAuto;
  el.autoRangeBtn.classList.toggle('active', app.rangeAuto);
  el.autoRangeBtn.setAttribute('aria-pressed', String(app.rangeAuto));
  applyRange();
});

document.addEventListener('keydown', (event) => {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
  if (event.code === 'Space') {
    event.preventDefault();
    togglePlayback();
  }
});

// -------------------------------------------------------------------------- 起動

// 開発・動作確認用のフック（コンソールから状態を確認できる）
window.__voiceTrader = { app, roll, ingestFrame, buildBundle };

// ---------------------------------------------------------------- 分離 API の接続先

function apiUrl(path) {
  const base = app.apiBase.replace(/\/+$/, '');
  return base ? base + path : path;
}

function checkSeparation() {
  fetch(apiUrl('/api/separation'))
    .then((response) => response.json())
    .then((info) => {
      app.separationAvailable = !!info.available;
      app.harmonyAvailable = !!info.harmonyAvailable;
      updateTransport();
    })
    .catch(() => {
      app.separationAvailable = false;
      app.harmonyAvailable = false;
      updateTransport();
    });
}

function setApiBase(value) {
  app.apiBase = value.trim();
  el.apiBase.value = app.apiBase;
  try {
    localStorage.setItem('voiceTrader.apiBase', app.apiBase);
  } catch {
    /* 保存できなくても動作に影響はない */
  }
  checkSeparation();
}

// 保存済みの API URL を読み込む（?api=... 付きのリンクでも設定できる）
try {
  const fromUrl = new URLSearchParams(location.search).get('api');
  if (fromUrl) localStorage.setItem('voiceTrader.apiBase', fromUrl.trim());
  app.apiBase = (fromUrl ?? localStorage.getItem('voiceTrader.apiBase') ?? '').trim();
} catch {
  app.apiBase = '';
}
el.apiBase.value = app.apiBase;

loadCloudSettings();
el.cloudApi.value = app.cloudApi;
el.cloudToken.value = app.cloudToken;

// サーバー側の音源分離が使えるか確認する
checkSeparation();
updatePartButtons();

updateTransport();
applyRange();

// すべてのフェーダーでメーターを値に追従させる
// （音量チャンネルは実音量の VU メーターが担当するので除く）
document.querySelectorAll('.fader').forEach((input) => {
  if (input === el.vocalFader || input === el.instrumentFader || input === el.harmonyFader) return;
  input.addEventListener('input', () => refreshMeter(input));
  refreshMeter(input);
});

requestAnimationFrame(loop);
