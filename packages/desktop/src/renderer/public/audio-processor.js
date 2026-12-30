/* global AudioWorkletProcessor, registerProcessor */
const FRAME_SAMPLES = 2048;

class ZenshiAudioCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(FRAME_SAMPLES);
    this.offset = 0;
    this.stopped = false;

    this.port.onmessage = (event) => {
      if (event && event.data === "stop") {
        this.stopped = true;
        if (this.offset > 0) {
          const tail = this.buffer.slice(0, this.offset);
          this.offset = 0;
          this.port.postMessage(tail.buffer, [tail.buffer]);
        }
        this.port.postMessage("done");
      }
    };
  }

  process(inputs) {
    if (this.stopped) return false;
    const channels = inputs && inputs[0];
    if (!channels || channels.length === 0) return true;

    const first = channels[0];
    if (!first || first.length === 0) return true;
    const frameLen = first.length;
    const chCount = channels.length;

    for (let i = 0; i < frameLen; i += 1) {
      let sample = 0;
      if (chCount === 1) {
        sample = first[i];
      } else {
        let valid = 0;
        for (let c = 0; c < chCount; c += 1) {
          const ch = channels[c];
          if (ch && i < ch.length) {
            sample += ch[i];
            valid += 1;
          }
        }
        if (valid > 1) sample /= valid;
      }

      this.buffer[this.offset] = sample;
      this.offset += 1;
      if (this.offset >= FRAME_SAMPLES) {
        const out = this.buffer;
        this.buffer = new Float32Array(FRAME_SAMPLES);
        this.offset = 0;
        this.port.postMessage(out.buffer, [out.buffer]);
      }
    }

    return true;
  }
}

registerProcessor("zenshi-audio-capture", ZenshiAudioCaptureProcessor);
