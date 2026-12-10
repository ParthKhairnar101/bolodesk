import assert from 'node:assert/strict';
import test from 'node:test';
import {
  convertFloat32ToMono16kWav,
  encodeMono16BitWav,
  TARGET_SAMPLE_RATE,
  VadAudioSegmentError,
} from './voiceAdapter.ts';

function readAscii(view: DataView, start: number, len: number): string {
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += String.fromCharCode(view.getUint8(start + i));
  }
  return out;
}

function makeSpeechSignal(durationSeconds: number, amplitude = 0.25, sampleRate = TARGET_SAMPLE_RATE): Float32Array {
  const length = Math.round(durationSeconds * sampleRate);
  const samples = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    samples[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
  }
  return samples;
}

test('convertFloat32ToMono16kWav outputs valid 16 kHz mono 16-bit PCM WAV', async () => {
  const samples = makeSpeechSignal(1.0, 0.35);
  const res = convertFloat32ToMono16kWav(samples, TARGET_SAMPLE_RATE);

  assert.equal(res.sampleRate, 16000);
  assert.equal(res.channels, 1);
  assert.equal(res.durationSeconds, 1);
  assert.equal(res.wavBlob.type, 'audio/wav');

  const buf = await res.wavBlob.arrayBuffer();
  assert.equal(buf.byteLength, 44 + 16000 * 2);

  const view = new DataView(buf);
  assert.equal(readAscii(view, 0, 4), 'RIFF');
  assert.equal(view.getUint32(4, true), 36 + 16000 * 2);
  assert.equal(readAscii(view, 8, 4), 'WAVE');
  assert.equal(readAscii(view, 12, 4), 'fmt ');
  assert.equal(view.getUint32(16, true), 16); // PCM chunk size
  assert.equal(view.getUint16(20, true), 1); // PCM format
  assert.equal(view.getUint16(22, true), 1); // mono
  assert.equal(view.getUint32(24, true), 16000); // sample rate
  assert.equal(view.getUint32(28, true), 32000); // byte rate = 16000 * 1 * 2
  assert.equal(view.getUint16(32, true), 2); // block align
  assert.equal(view.getUint16(34, true), 16); // 16-bit
  assert.equal(readAscii(view, 36, 4), 'data');
  assert.equal(view.getUint32(40, true), 16000 * 2);
});

test('encodeMono16BitWav clamps out-of-range float samples safely', () => {
  const buf = encodeMono16BitWav(new Float32Array([-1.8, 0, 1.8]), 16000);
  const view = new DataView(buf);
  assert.equal(view.getInt16(44, true), -32768);
  assert.equal(view.getInt16(46, true), 0);
  assert.equal(view.getInt16(48, true), 32767);
});

test('convertFloat32ToMono16kWav rejects empty, too-short, silent, and oversized segments', () => {
  assert.throws(
    () => convertFloat32ToMono16kWav(new Float32Array(0)),
    (err: unknown) => err instanceof VadAudioSegmentError && err.code === 'empty'
  );

  assert.throws(
    () => convertFloat32ToMono16kWav(makeSpeechSignal(0.1)),
    (err: unknown) => err instanceof VadAudioSegmentError && err.code === 'too_short'
  );

  assert.throws(
    () => convertFloat32ToMono16kWav(new Float32Array(16000)),
    (err: unknown) => err instanceof VadAudioSegmentError && err.code === 'silent'
  );

  assert.throws(
    () => convertFloat32ToMono16kWav(makeSpeechSignal(30)),
    (err: unknown) => err instanceof VadAudioSegmentError && err.code === 'too_long'
  );
});
