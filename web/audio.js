const frameMs = 40;

export class TurnDetector {
  constructor(onTurn, clock = () => performance.now(), onSpeech = () => {}) {
    this.onTurn = onTurn;
    this.clock = clock;
    this.onSpeech = onSpeech;
    this.speaking = false;
    this.noise = 0.003;
    this.prefix = [];
    this.frames = [];
    this.voiced = 0;
    this.silent = 0;
    this.pendingSpeech = 0;
    this.sinceSplit = 0;
    this.started = 0;
    this.continuation = false;
  }

  add(frame) {
    let power = 0;
    for (const sample of frame) power += sample * sample;
    const level = Math.sqrt(power / frame.length);
    const speaking = level > Math.min(0.025, Math.max(0.004, this.noise * 3.2));
    if (!this.frames.length) {
      this.prefix.push(frame);
      if (this.prefix.length > 7) this.prefix.shift();
      this.pendingSpeech = speaking ? this.pendingSpeech + 1 : 0;
      if (!speaking) this.noise = this.noise * 0.95 + level * 0.05;
      if (this.continuation && ++this.sinceSplit >= 14 && this.pendingSpeech === 0) this.flush();
      if (this.pendingSpeech < 2) return;
      this.started = this.continuation ? this.started : this.clock() - this.pendingSpeech * frameMs;
      this.frames = this.prefix;
      this.prefix = [];
      this.voiced = this.pendingSpeech;
      if (!this.speaking) {
        this.speaking = true;
        this.onSpeech(true);
      }
      return;
    }
    this.frames.push(frame);
    if (speaking) {
      this.voiced++;
      this.silent = 0;
    } else {
      this.silent++;
    }
    if (this.silent >= 14 || this.frames.length >= 300) {
      this.flush(this.silent < 14);
    }
  }

  flush(continuing = false) {
    const frames = this.frames;
    const valid = this.voiced >= 5;
    const tail = !continuing ? Math.max(0, this.silent - 3) : 0;
    if (valid) this.onTurn({ wav: makeWav(frames.slice(0, frames.length - tail)), started: this.started, continuing });
    if (!valid && this.continuation && !continuing) {
      this.onTurn({ wav: null, started: this.started, continuing: false });
    }
    this.continuation = valid && continuing;
    this.frames = [];
    this.prefix = [];
    this.voiced = 0;
    this.silent = 0;
    this.pendingSpeech = 0;
    this.sinceSplit = 0;
    if (!continuing && this.speaking) {
      this.speaking = false;
      this.onSpeech(false);
    }
    return valid;
  }
}

export function makeWav(frames) {
  const bytes = frames.reduce((sum, frame) => sum + frame.length * 2, 0);
  const wave = new DataView(new ArrayBuffer(44 + bytes));
  const ascii = (offset, value) => {
    for (const [i, char] of [...value].entries()) wave.setUint8(offset + i, char.charCodeAt(0));
  };
  ascii(0, 'RIFF');
  wave.setUint32(4, bytes + 36, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  wave.setUint32(16, 16, true);
  wave.setUint16(20, 1, true);
  wave.setUint16(22, 1, true);
  wave.setUint32(24, 16000, true);
  wave.setUint32(28, 32000, true);
  wave.setUint16(32, 2, true);
  wave.setUint16(34, 16, true);
  ascii(36, 'data');
  wave.setUint32(40, bytes, true);
  let offset = 44;
  for (const frame of frames) {
    for (const sample of frame) {
      const clamped = Math.max(-1, Math.min(1, sample));
      wave.setInt16(offset, clamped * (clamped < 0 ? 32768 : 32767), true);
      offset += 2;
    }
  }
  return new Blob([wave.buffer], { type: 'audio/wav' });
}

export async function captureAudio(mode, onTurn, onEnd, onSpeech = () => {}) {
  if (!navigator.mediaDevices || !window.AudioContext || !window.AudioWorkletNode) {
    throw new Error('Use a recent version of desktop Chrome or Edge, or the Cuepoint desktop app.');
  }
  const context = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' });
  const sources = [];
  const nodes = [];
  let stopped = false;
  const stop = ({ flush = true } = {}) => {
    if (stopped) return;
    stopped = true;
    for (const { source, worklet, detector } of nodes) {
      if (flush) detector.flush();
      source.disconnect();
      worklet.disconnect();
      worklet.port.close();
    }
    for (const source of sources) source.stream.getTracks().forEach(track => track.stop());
    void context.close();
  };

  try {
    if (mode !== 'mic') {
      if (!navigator.mediaDevices.getDisplayMedia) {
        throw new Error('Meeting audio capture requires desktop Chrome, Edge, or the Cuepoint desktop app.');
      }
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: { suppressLocalAudioPlayback: false },
        selfBrowserSurface: 'exclude',
        systemAudio: 'include',
        surfaceSwitching: 'exclude',
      });
      sources.push({ stream, speaker: 'interviewer' });
      if (!stream.getAudioTracks().length) {
        throw new Error('The selected source has no audio. Pick the meeting tab and enable tab audio.');
      }
    }
    if (mode !== 'tab') {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      sources.push({ stream, speaker: mode === 'both' ? 'candidate' : 'microphone' });
    }
    await context.audioWorklet.addModule('/pcm-worklet.js');
    await context.resume();

    for (const { stream, speaker } of sources) {
      const audio = new MediaStream(stream.getAudioTracks());
      const source = context.createMediaStreamSource(audio);
      const worklet = new AudioWorkletNode(context, 'interview-pcm');
      const detector = new TurnDetector(turn => onTurn({ ...turn, speaker }), undefined,
        active => onSpeech(speaker, active));
      worklet.port.onmessage = ({ data }) => { if (!stopped) detector.add(data); };
      source.connect(worklet);
      worklet.connect(context.destination);
      nodes.push({ source, worklet, detector });
      for (const track of stream.getTracks()) {
        track.addEventListener('ended', () => { if (!stopped) onEnd(speaker); }, { once: true });
      }
      if (stream.getTracks().some(track => track.readyState === 'ended')) {
        throw new Error('The selected audio source ended before capture started.');
      }
    }
    return { stop };
  } catch (error) {
    stop({ flush: false });
    throw error;
  }
}
