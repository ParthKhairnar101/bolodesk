import type { SupportedLanguage } from '../types';

/**
 * Architectural contracts for Stage 2 voice recording, speech-to-text (ASR),
 * and text-to-speech (TTS) integration (e.g., Sarvam AI / Web Audio MediaRecorder).
 *
 * Foundation Stage Policy:
 * - Never simulate a successful audio recording or fake a speech transcription.
 * - Expose honest hardware/browser capability inspection and clear integration hooks.
 */

export type VoicePipelineStage =
  | 'text_demo_active'
  | 'microphone_ready'
  | 'microphone_unavailable';

export interface VoiceCaptureCapabilities {
  hasMediaDevices: boolean;
  hasMediaRecorder: boolean;
  hasBrowserSpeechApi: boolean;
  stage: VoicePipelineStage;
  notice: string;
}

export interface SpeechRecognitionResult {
  transcript: string;
  detectedLanguage: SupportedLanguage;
  confidence: number;
  provider: string;
}

export interface SpeechRecognitionAdapter {
  readonly providerName: string;
  readonly isConnected: boolean;
  startRecording(languageHint: SupportedLanguage): Promise<void>;
  stopAndTranscribe(): Promise<SpeechRecognitionResult>;
}

export interface TextToSpeechAdapter {
  readonly providerName: string;
  readonly isConnected: boolean;
  speak(text: string, language: SupportedLanguage): Promise<void>;
  stop(): void;
}

export function inspectBrowserVoiceCapabilities(): VoiceCaptureCapabilities {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      hasMediaDevices: false,
      hasMediaRecorder: false,
      hasBrowserSpeechApi: false,
      stage: 'microphone_unavailable',
      notice: 'Audio capture checks run only in the browser.',
    };
  }

  const hasMediaDevices = Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');
  const hasMediaRecorder = typeof window.MediaRecorder !== 'undefined';
  const win = window as unknown as Record<string, unknown>;
  const hasBrowserSpeechApi = Boolean(win.SpeechRecognition || win.webkitSpeechRecognition);

  return {
    hasMediaDevices,
    hasMediaRecorder,
    hasBrowserSpeechApi,
    stage: hasMediaDevices && hasMediaRecorder ? 'text_demo_active' : 'microphone_unavailable',
    notice:
      hasMediaDevices && hasMediaRecorder
        ? 'Browser microphone API is supported. Speech recognition provider connects in Stage 2 — use text conversation below for this demo.'
        : 'Audio recording is unavailable in this browser context. Use the text conversation desk below.',
  };
}

/**
 * Placeholder Stage 2 adapter contract — throws explicitly if invoked before
 * a real speech recognition backend is wired, preventing simulated transcripts.
 */
export class UnconnectedVoiceAdapter implements SpeechRecognitionAdapter {
  public readonly providerName = 'Stage 2 Speech Provider (Unconfigured)';
  public readonly isConnected = false;

  async startRecording(_languageHint: SupportedLanguage): Promise<void> {
    throw new Error(
      'Speech recognition provider is not connected yet. Use text input in the foundation release.'
    );
  }

  async stopAndTranscribe(): Promise<SpeechRecognitionResult> {
    throw new Error(
      'Speech transcription is not connected yet. No simulated transcripts are generated.'
    );
  }
}
