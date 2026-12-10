import type { SupportedLanguage } from '../types';

export const MAX_RECORDING_SECONDS = 25;
export const TARGET_SAMPLE_RATE = 16000;

export type VoicePipelineStage =
  | 'voice_ready'
  | 'microphone_unavailable';

export interface VoiceCaptureCapabilities {
  hasMediaDevices: boolean;
  hasMediaRecorder: boolean;
  stage: VoicePipelineStage;
  notice: string;
}

export interface RecordedWavResult {
  wavBlob: Blob;
  durationSeconds: number;
  sampleRate: number;
  channels: number;
}

export function inspectBrowserVoiceCapabilities(): VoiceCaptureCapabilities {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      hasMediaDevices: false,
      hasMediaRecorder: false,
      stage: 'microphone_unavailable',
      notice: 'Microphone capture is only available in the browser.',
    };
  }

  const hasMediaDevices = Boolean(
    navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function'
  );
  const hasMediaRecorder = typeof window.MediaRecorder !== 'undefined';

  return {
    hasMediaDevices,
    hasMediaRecorder,
    stage: hasMediaDevices && hasMediaRecorder ? 'voice_ready' : 'microphone_unavailable',
    notice:
      hasMediaDevices && hasMediaRecorder
        ? 'Browser microphone capture is supported.'
        : 'Audio recording is unavailable in this browser context. Please use text input below.',
  };
}

export function pickSupportedRecordingMimeType(): string | undefined {
  if (typeof window === 'undefined' || typeof window.MediaRecorder === 'undefined') {
    return undefined;
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const mime of candidates) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return undefined;
}

export function formatMicrophoneError(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      return 'Microphone permission was denied. Allow microphone access in your browser settings or type your message below.';
    }
    if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
      return 'No microphone was found on this device. Connect a microphone or use text input below.';
    }
    if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
      return 'Your microphone is currently busy in another application.';
    }
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'Unable to access the microphone. Please use text input below.';
}

export const MAX_WAV_BYTES = 2 * 1024 * 1024;
export const MAX_VAD_SEGMENT_SECONDS = 28;
export const MIN_VAD_SEGMENT_SECONDS = 0.25;

export function encodeMono16BitWav(
  samples: Float32Array,
  sampleRate = TARGET_SAMPLE_RATE
): ArrayBuffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk length
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return buffer;
}

export class VadAudioSegmentError extends Error {
  readonly code: 'empty' | 'too_short' | 'silent' | 'too_long' | 'invalid_size';

  constructor(
    code: 'empty' | 'too_short' | 'silent' | 'too_long' | 'invalid_size',
    message: string
  ) {
    super(message);
    this.name = 'VadAudioSegmentError';
    this.code = code;
  }
}

/**
 * Converts a 16 kHz mono Float32Array speech segment from @ricky0123/vad-web directly
 * into a 16 kHz mono 16-bit PCM WAV Blob without extra resampling.
 */
export function convertFloat32ToMono16kWav(
  samples: Float32Array,
  sampleRate = TARGET_SAMPLE_RATE
): RecordedWavResult {
  if (!samples || samples.length === 0) {
    throw new VadAudioSegmentError('empty', 'Speech segment was empty.');
  }
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new VadAudioSegmentError('invalid_size', 'Invalid audio sample rate.');
  }

  const durationSeconds = samples.length / sampleRate;
  if (!Number.isFinite(durationSeconds) || durationSeconds < MIN_VAD_SEGMENT_SECONDS) {
    throw new VadAudioSegmentError(
      'too_short',
      'Speech segment was too brief. Please continue speaking.'
    );
  }
  if (durationSeconds > MAX_VAD_SEGMENT_SECONDS) {
    throw new VadAudioSegmentError(
      'too_long',
      `Speech segment exceeded ${MAX_RECORDING_SECONDS}s limit. Please pause briefly between turns.`
    );
  }

  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const abs = Math.abs(samples[i]);
    if (abs > peak) peak = abs;
  }

  if (peak < 0.0015) {
    throw new VadAudioSegmentError(
      'silent',
      'No clear voice signal detected. Please speak closer to the microphone.'
    );
  }

  const wavBuffer = encodeMono16BitWav(samples, sampleRate);
  if (wavBuffer.byteLength <= 44 || wavBuffer.byteLength > MAX_WAV_BYTES) {
    throw new VadAudioSegmentError(
      'invalid_size',
      'Speech segment exceeded upload size limit (2 MB).'
    );
  }

  const wavBlob = new Blob([wavBuffer], { type: 'audio/wav' });
  return {
    wavBlob,
    durationSeconds: Number(durationSeconds.toFixed(2)),
    sampleRate,
    channels: 1,
  };
}

export async function convertBlobToMono16kWav(blob: Blob): Promise<RecordedWavResult> {
  if (!blob || blob.size === 0) {
    throw new Error('Recorded audio is empty. Please try recording again.');
  }

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

  if (!AudioCtx) {
    throw new Error('Web Audio decoding is not supported in this browser.');
  }

  const audioCtx = new AudioCtx();
  try {
    const arrayBuffer = await blob.arrayBuffer();
    if (arrayBuffer.byteLength === 0) {
      throw new Error('Recorded audio buffer is empty.');
    }

    const decoded = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
    const durationSeconds = decoded.duration;

    if (!Number.isFinite(durationSeconds) || durationSeconds < 0.35) {
      throw new Error('Recording was too short. Please speak for at least 1 second.');
    }
    if (durationSeconds > 28) {
      throw new Error('Recording exceeded maximum synchronous duration (25 seconds).');
    }

    const targetLength = Math.max(1, Math.ceil(durationSeconds * TARGET_SAMPLE_RATE));
    const offlineCtx = new OfflineAudioContext(1, targetLength, TARGET_SAMPLE_RATE);
    const source = offlineCtx.createBufferSource();
    source.buffer = decoded;
    source.connect(offlineCtx.destination);
    source.start(0);

    const rendered = await offlineCtx.startRendering();
    const channelData = rendered.getChannelData(0);

    let peak = 0;
    for (let i = 0; i < channelData.length; i += 1) {
      const abs = Math.abs(channelData[i]);
      if (abs > peak) peak = abs;
    }

    if (peak < 0.0015) {
      throw new Error(
        'No clear sound was captured. Check that your microphone is unmuted and try again.'
      );
    }

    const wavBuffer = encodeMono16BitWav(channelData, TARGET_SAMPLE_RATE);
    const wavBlob = new Blob([wavBuffer], { type: 'audio/wav' });

    if (wavBlob.size <= 44 || wavBlob.size > 2 * 1024 * 1024) {
      throw new Error('Converted WAV recording size is invalid.');
    }

    return {
      wavBlob,
      durationSeconds: Number(durationSeconds.toFixed(2)),
      sampleRate: TARGET_SAMPLE_RATE,
      channels: 1,
    };
  } finally {
    await audioCtx.close().catch(() => {});
  }
}

export function base64AudioToBlob(audioBase64: string, mimeType = 'audio/wav'): Blob {
  const binary = atob(audioBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

export function mapLanguageToDisplayLabel(lang: SupportedLanguage): string {
  if (lang === 'hi') return 'हिन्दी';
  if (lang === 'hinglish') return 'Hinglish';
  return 'English';
}
