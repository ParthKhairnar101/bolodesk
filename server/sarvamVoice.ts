import type { SupportedLanguage } from './types.ts';
import { detectLanguageFromText } from './workflowEngine.ts';

const SARVAM_STT_ENDPOINT = 'https://api.sarvam.ai/speech-to-text';
const SARVAM_TTS_ENDPOINT = 'https://api.sarvam.ai/text-to-speech';

export const MAX_RECORDING_SECONDS = 25;
export const MAX_AUDIO_DURATION_SECONDS = 28;
export const MIN_AUDIO_DURATION_SECONDS = 0.25;
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024; // 2 MB in-memory cap
const SARVAM_TIMEOUT_MS = 25_000;

export class VoiceServiceError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'VoiceServiceError';
    this.statusCode = statusCode;
  }
}

export function getSarvamApiKey(): string {
  return (process.env.SARVAM_API_KEY || '').trim();
}

export function isSarvamConfigured(): boolean {
  return getSarvamApiKey().length > 0;
}

export interface VoiceStatusPayload {
  configured: boolean;
  provider: string;
  sttModel: string;
  ttsModel: string;
  maxRecordingSeconds: number;
  supportedLanguages: SupportedLanguage[];
}

export function getVoiceStatus(): VoiceStatusPayload {
  return {
    configured: isSarvamConfigured(),
    provider: 'Sarvam AI',
    sttModel: 'saaras:v4',
    ttsModel: 'bulbul:v4-flash',
    maxRecordingSeconds: MAX_RECORDING_SECONDS,
    supportedLanguages: ['en', 'hi', 'hinglish', 'mr'],
  };
}

export interface WavMetadata {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  dataBytes: number;
  durationSeconds: number;
}

export function validateWavBuffer(buffer: Buffer): WavMetadata {
  if (!Buffer.isBuffer(buffer) || buffer.length < 44) {
    throw new VoiceServiceError('Audio upload is empty or too short to be a valid WAV recording.', 400);
  }
  if (buffer.length > MAX_AUDIO_BYTES) {
    throw new VoiceServiceError('Audio recording exceeds maximum allowed size (2 MB).', 413);
  }

  const riff = buffer.toString('ascii', 0, 4);
  const wave = buffer.toString('ascii', 8, 12);
  if (riff !== 'RIFF' || wave !== 'WAVE') {
    throw new VoiceServiceError('Unsupported audio container. Expected mono 16 kHz PCM WAV audio.', 400);
  }

  let offset = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataBytes = 0;
  let foundFmt = false;
  let foundData = false;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;

    if (chunkId === 'fmt ' && dataStart + 16 <= buffer.length) {
      audioFormat = buffer.readUInt16LE(dataStart);
      channels = buffer.readUInt16LE(dataStart + 2);
      sampleRate = buffer.readUInt32LE(dataStart + 4);
      bitsPerSample = buffer.readUInt16LE(dataStart + 14);
      foundFmt = true;
    } else if (chunkId === 'data') {
      dataBytes = Math.min(chunkSize, Math.max(0, buffer.length - dataStart));
      foundData = true;
      break;
    }

    offset = dataStart + chunkSize + (chunkSize % 2);
  }

  if (!foundFmt || !foundData) {
    throw new VoiceServiceError('Malformed WAV audio header.', 400);
  }
  if (audioFormat !== 1) {
    throw new VoiceServiceError('Unsupported WAV encoding. Expected uncompressed PCM audio.', 400);
  }
  if (channels < 1 || channels > 2) {
    throw new VoiceServiceError('Unsupported channel count. Expected mono or stereo WAV audio.', 400);
  }
  if (sampleRate < 8000 || sampleRate > 48000) {
    throw new VoiceServiceError('Unsupported audio sample rate.', 400);
  }
  if (bitsPerSample !== 16) {
    throw new VoiceServiceError('Unsupported bit depth. Expected 16-bit PCM WAV audio.', 400);
  }

  const bytesPerSecond = sampleRate * channels * (bitsPerSample / 8);
  const durationSeconds = bytesPerSecond > 0 ? dataBytes / bytesPerSecond : 0;

  if (durationSeconds < MIN_AUDIO_DURATION_SECONDS) {
    throw new VoiceServiceError('Recording is too short. Please hold or speak for at least 1 second.', 400);
  }
  if (durationSeconds > MAX_AUDIO_DURATION_SECONDS) {
    throw new VoiceServiceError(
      `Recording exceeds the ${MAX_RECORDING_SECONDS}-second limit for synchronous voice processing.`,
      400
    );
  }

  return {
    sampleRate,
    channels,
    bitsPerSample,
    dataBytes,
    durationSeconds: Number(durationSeconds.toFixed(2)),
  };
}

export type SttLanguageHint = SupportedLanguage | 'auto';

export interface TranscribeResult {
  transcript: string;
  detectedLanguage: SupportedLanguage;
  sarvamLanguageCode: string | null;
  durationSeconds: number;
  modeUsed: 'transcribe' | 'codemix';
}

function mapSarvamLangCode(
  sarvamCode: string | null | undefined,
  transcript: string,
  supportedLanguages: SupportedLanguage[],
  fallbackHint: SttLanguageHint
): SupportedLanguage {
  const baseFallback: SupportedLanguage =
    sarvamCode === 'mr-IN' && supportedLanguages.includes('mr')
      ? 'mr'
      : fallbackHint === 'auto'
        ? supportedLanguages[0] || 'en'
        : fallbackHint;

  // Text-aware check resolves Marathi, Hindi, Hinglish, and English reliably
  const detectedFromText = detectLanguageFromText(transcript, baseFallback, supportedLanguages);
  if (detectedFromText === 'mr' && supportedLanguages.includes('mr')) {
    return 'mr';
  }
  if (detectedFromText === 'hinglish') {
    return 'hinglish';
  }
  if (detectedFromText === 'en' && supportedLanguages.includes('en')) {
    // Keep explicit English / Latin English transcripts from being misclassified as hi-IN on short phrases
    if (fallbackHint === 'en' || sarvamCode === 'en-IN' || !/[\u0900-\u097F]/.test(transcript)) {
      if (fallbackHint === 'en' || sarvamCode === 'en-IN') {
        return 'en';
      }
    }
  }

  if (sarvamCode === 'mr-IN' && supportedLanguages.includes('mr')) {
    return 'mr';
  }

  if (sarvamCode === 'hi-IN') {
    if (detectedFromText === 'hi' && supportedLanguages.includes('hi')) return 'hi';
    if (supportedLanguages.includes('hinglish') && fallbackHint === 'hinglish') return 'hinglish';
    if (detectedFromText === 'en' && fallbackHint === 'en' && supportedLanguages.includes('en')) return 'en';
    if (supportedLanguages.includes('hi')) return 'hi';
  }

  if (sarvamCode === 'en-IN' && supportedLanguages.includes('en')) {
    return 'en';
  }

  return detectedFromText;
}

export async function transcribeWithSarvam(
  wavBuffer: Buffer,
  languageHint: SttLanguageHint,
  supportedLanguages: SupportedLanguage[]
): Promise<TranscribeResult> {
  const apiKey = getSarvamApiKey();
  if (!apiKey) {
    throw new VoiceServiceError(
      'Voice transcription is not configured. Set SARVAM_API_KEY on the server or use text input.',
      503
    );
  }

  const wavMeta = validateWavBuffer(wavBuffer);
  const modeUsed: 'transcribe' | 'codemix' =
    languageHint === 'hinglish' || languageHint === 'auto' ? 'codemix' : 'transcribe';
  const sarvamLanguageCodeParam =
    languageHint === 'mr'
      ? 'mr-IN'
      : languageHint === 'hi'
        ? 'hi-IN'
        : languageHint === 'en'
          ? 'en-IN'
          : 'unknown';

  const formData = new FormData();
  const audioBytes = new Uint8Array(wavBuffer);
  formData.append('file', new Blob([audioBytes], { type: 'audio/wav' }), 'recording.wav');
  formData.append('model', 'saaras:v4');
  formData.append('language_code', sarvamLanguageCodeParam);
  formData.append('mode', modeUsed);

  let response: Response;
  try {
    response = await fetch(SARVAM_STT_ENDPOINT, {
      method: 'POST',
      headers: {
        'api-subscription-key': apiKey,
      },
      body: formData,
      signal: AbortSignal.timeout(SARVAM_TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new VoiceServiceError(
        'Voice transcription timed out. Please try a shorter recording or use text input.',
        504
      );
    }
    throw new VoiceServiceError('Unable to reach Sarvam speech recognition service.', 502);
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new VoiceServiceError('Sarvam API credentials were rejected. Verify SARVAM_API_KEY.', 502);
    }
    if (response.status === 429) {
      throw new VoiceServiceError(
        'Sarvam voice rate limit reached. Please wait a moment and try again.',
        429
      );
    }
    if (response.status >= 400 && response.status < 500) {
      throw new VoiceServiceError('Audio could not be transcribed. Please record clearly and retry.', 400);
    }
    throw new VoiceServiceError('Sarvam speech recognition service is temporarily unavailable.', 502);
  }

  const data = (await response.json().catch(() => null)) as {
    transcript?: unknown;
    language_code?: unknown;
  } | null;

  const transcript = typeof data?.transcript === 'string' ? data.transcript.trim() : '';
  if (!transcript) {
    throw new VoiceServiceError(
      'No clear speech was detected in the recording. Please try speaking again or type your message.',
      422
    );
  }

  const sarvamLanguageCode = typeof data?.language_code === 'string' ? data.language_code : null;
  const detectedLanguage = mapSarvamLangCode(
    sarvamLanguageCode,
    transcript,
    supportedLanguages,
    languageHint
  );

  return {
    transcript,
    detectedLanguage,
    sarvamLanguageCode,
    durationSeconds: wavMeta.durationSeconds,
    modeUsed,
  };
}

export interface SynthesizeResult {
  audioBase64: string;
  mimeType: string;
  language: SupportedLanguage;
  targetLanguageCode: 'en-IN' | 'hi-IN' | 'mr-IN';
  speaker: string;
  model: string;
}

const TTS_VOICE_BY_LANGUAGE: Record<
  SupportedLanguage,
  { targetLanguageCode: 'en-IN' | 'hi-IN' | 'mr-IN'; speaker: string }
> = {
  en: {
    targetLanguageCode: 'en-IN',
    speaker: 'simran_en_customer',
  },
  hi: {
    targetLanguageCode: 'hi-IN',
    speaker: 'kavya_hi_conversational',
  },
  hinglish: {
    targetLanguageCode: 'hi-IN',
    speaker: 'ishita_enhi_companion',
  },
  mr: {
    targetLanguageCode: 'mr-IN',
    speaker: 'ishita_mr_conversational',
  },
};

export function prepareTextForSpeech(rawText: string): string {
  const cleaned = rawText
    .replace(/[•*]+/g, '')
    .replace(/\n{2,}/g, '. ')
    .replace(/\n/g, ', ')
    .replace(/\s{2,}/g, ' ')
    .replace(/\bRs\.\s*/gi, 'Rupees ')
    .trim();

  if (cleaned.length <= 1200) {
    return cleaned;
  }
  return `${cleaned.slice(0, 1197).trimEnd()}...`;
}

export async function synthesizeWithSarvam(
  rawText: string,
  language: SupportedLanguage
): Promise<SynthesizeResult> {
  const apiKey = getSarvamApiKey();
  if (!apiKey) {
    throw new VoiceServiceError(
      'Voice output is not configured. Set SARVAM_API_KEY on the server.',
      503
    );
  }

  const text = prepareTextForSpeech(rawText);
  if (!text) {
    throw new VoiceServiceError('Text to synthesize cannot be empty.', 400);
  }

  const voiceConfig = TTS_VOICE_BY_LANGUAGE[language] || TTS_VOICE_BY_LANGUAGE.en;

  let response: Response;
  try {
    response = await fetch(SARVAM_TTS_ENDPOINT, {
      method: 'POST',
      headers: {
        'api-subscription-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        text,
        language_code: voiceConfig.targetLanguageCode,
        model: 'bulbul:v4-flash',
        speaker: voiceConfig.speaker,
        pace: 1.0,
        speech_sample_rate: 24000,
      }),
      signal: AbortSignal.timeout(SARVAM_TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new VoiceServiceError('Speech synthesis timed out.', 504);
    }
    throw new VoiceServiceError('Unable to reach Sarvam text-to-speech service.', 502);
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new VoiceServiceError('Sarvam API credentials were rejected. Verify SARVAM_API_KEY.', 502);
    }
    if (response.status === 429) {
      throw new VoiceServiceError('Sarvam voice rate limit reached. Please wait a moment.', 429);
    }
    if (response.status >= 400 && response.status < 500) {
      throw new VoiceServiceError('Speech synthesis request was rejected by Sarvam.', 400);
    }
    throw new VoiceServiceError('Sarvam text-to-speech service is temporarily unavailable.', 502);
  }

  const data = (await response.json().catch(() => null)) as {
    audios?: unknown;
  } | null;

  const audioBase64 =
    Array.isArray(data?.audios) && typeof data.audios[0] === 'string'
      ? data.audios[0].trim()
      : '';

  if (!audioBase64) {
    throw new VoiceServiceError('Sarvam text-to-speech returned an empty audio response.', 502);
  }

  return {
    audioBase64,
    mimeType: 'audio/wav',
    language,
    targetLanguageCode: voiceConfig.targetLanguageCode,
    speaker: voiceConfig.speaker,
    model: 'bulbul:v4-flash',
  };
}
