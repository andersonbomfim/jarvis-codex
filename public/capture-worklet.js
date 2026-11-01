// Microphone capture on the audio thread: fixed-size blocks, never dropped when the page is busy.
class JarvisCapture extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.size = (options.processorOptions && options.processorOptions.size) || 512
    this.buffer = new Float32Array(this.size)
    this.filled = 0
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (!channel) return true
    for (let i = 0; i < channel.length; i++) {
      this.buffer[this.filled++] = channel[i]
      if (this.filled === this.size) {
        this.port.postMessage(this.buffer, [this.buffer.buffer])
        this.buffer = new Float32Array(this.size)
        this.filled = 0
      }
    }
    return true
  }
}
registerProcessor('jarvis-capture', JarvisCapture)
