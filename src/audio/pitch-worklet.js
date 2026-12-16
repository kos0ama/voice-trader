// AudioWorklet: マイク入力をリングバッファに貯め、一定間隔（hop）ごとに
// 解析用の波形チャンクをメインスレッドへ送る。音の判定はメインスレッドの YIN が行う。

class PitchCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = options.processorOptions ?? {};
    this.window = opts.windowSize ?? 2048;
    this.hop = opts.hopSize ?? 512;
    this.ring = new Float32Array(this.window);
    this.write = 0;
    this.since = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;

    for (let i = 0; i < channel.length; i++) {
      this.ring[this.write] = channel[i];
      this.write = (this.write + 1) % this.window;
      this.since++;
      if (this.since >= this.hop) {
        this.since = 0;
        // リングバッファを古い順に展開したコピーを作る
        const pcm = new Float32Array(this.window);
        pcm.set(this.ring.subarray(this.write), 0);
        pcm.set(this.ring.subarray(0, this.write), this.window - this.write);
        // 窓の中心時刻をタイムスタンプとして送る
        const t = currentTime - this.window / sampleRate / 2;
        this.port.postMessage({ pcm, t }, [pcm.buffer]);
      }
    }
    return true;
  }
}

registerProcessor('pitch-capture', PitchCapture);
