// Runs in the audio thread (tap.ts loads it as text): copies what its input plays and posts it in pieces of
// PIECE frames, each with the frame of the context it begins at. An input nothing plays into arrives with no
// channels: its frames are silence, and they count. Any message asks for what is left, and null answers that
// nothing more comes.
/* global AudioWorkletProcessor, registerProcessor, currentFrame */
const PIECE = 1024;

class Tap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.left = new Float32Array(PIECE);
    this.right = new Float32Array(PIECE);
    this.filled = 0;
    this.first = 0;
    this.ended = false;
    this.port.onmessage = () => {
      this.ended = true;
      this.send();
      this.port.postMessage(null);
    };
  }

  send() {
    if (!this.filled) return;
    const left = this.left.slice(0, this.filled);
    const right = this.right.slice(0, this.filled);
    this.port.postMessage({ left, right, frame: this.first }, [left.buffer, right.buffer]);
    this.filled = 0;
  }

  process(inputs) {
    if (this.ended) return false;
    const left = inputs[0]?.[0];
    const right = inputs[0]?.[1] ?? left;
    const frames = left ? left.length : 128;
    if (this.filled + frames > PIECE) this.send();
    if (!this.filled) this.first = currentFrame;
    if (left) {
      this.left.set(left, this.filled);
      this.right.set(right, this.filled);
    } else {
      this.left.fill(0, this.filled, this.filled + frames);
      this.right.fill(0, this.filled, this.filled + frames);
    }
    this.filled += frames;
    if (this.filled >= PIECE) this.send();
    return true;
  }
}

registerProcessor('den-kit-tap', Tap);
