// マイク入力と YIN 解析のブリッジ。
// AudioWorklet で波形を集め、メインスレッドで detectPitch を適用してコールバックする。

import { detectPitch } from '../lib/pitch.js';

/**
 * @param {AudioContext} ctx
 * @param {{onFrame: (frame: {tCtx: number, hz: number|null, clarity: number, rms: number}) => void,
 *          onError?: (err: Error) => void,
 *          windowSize?: number, hopSize?: number,
 *          minFreq?: number, maxFreq?: number,
 *          getRmsThreshold?: () => number}} options
 */
export async function startMic(ctx, options) {
  const {
    onFrame,
    onError,
    windowSize = 2048,
    hopSize = 512,
    minFreq = 70,
    maxFreq = 1100,
    getRmsThreshold,
  } = options;

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  });

  await ctx.audioWorklet.addModule(new URL('./pitch-worklet.js', import.meta.url));

  const source = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'pitch-capture', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    processorOptions: { windowSize, hopSize },
  });
  // 無音を出力するため、destination へは 0 ゲインでつなぐ（つながないと process が呼ばれない）
  const sink = ctx.createGain();
  sink.gain.value = 0;
  source.connect(node);
  node.connect(sink);
  sink.connect(ctx.destination);

  node.port.onmessage = (event) => {
    const { pcm, t } = event.data;
    const res = detectPitch(pcm, ctx.sampleRate, {
      minFreq,
      maxFreq,
      rmsThreshold: getRmsThreshold ? getRmsThreshold() : 0.004,
    });
    onFrame({
      tCtx: t,
      hz: res?.hz ?? null,
      clarity: res?.clarity ?? 0,
      rms: res?.rms ?? 0,
    });
  };
  node.port.onmessageerror = () => onError?.(new Error('音声データの受け取りに失敗しました'));

  return {
    stop() {
      node.port.onmessage = null;
      source.disconnect();
      node.disconnect();
      sink.disconnect();
      for (const track of stream.getTracks()) track.stop();
    },
  };
}
