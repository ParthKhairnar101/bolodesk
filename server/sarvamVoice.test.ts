import assert from 'node:assert/strict';
import test from 'node:test';
import { getVoiceStatus, synthesizeWithSarvam, transcribeWithSarvam } from './sarvamVoice.ts';

function createValidTestWavBuffer(durationSeconds = 1): Buffer {
  const sampleRate = 16000;
  const numSamples = Math.floor(sampleRate * durationSeconds);
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  return buf;
}

test('synthesizeWithSarvam sends language_code (not target_language_code) for English, Hindi, Hinglish, and Marathi', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.SARVAM_API_KEY;

  const capturedCalls: Array<{
    url: string;
    headers: Record<string, string>;
    body: Record<string, unknown>;
  }> = [];

  process.env.SARVAM_API_KEY = 'test_sarvam_key_mock';

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const headers = (init?.headers || {}) as Record<string, string>;
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    capturedCalls.push({ url, headers, body });

    return new Response(
      JSON.stringify({
        request_id: 'mock_req_123',
        audios: ['UklGRiQAAABXQVZFZm10IBAAAAABAAEA'],
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }) as typeof fetch;

  try {
    const enRes = await synthesizeWithSarvam('Welcome to Arogya Care.', 'en');
    const hiRes = await synthesizeWithSarvam('नमस्ते, आपका स्वागत है।', 'hi');
    const hinglishRes = await synthesizeWithSarvam('Namaste, aapki appointment confirm hai.', 'hinglish');
    const mrRes = await synthesizeWithSarvam('नमस्कार, आरोग्य केअर मध्ये तुमचे स्वागत आहे.', 'mr');

    assert.equal(capturedCalls.length, 4);

    const expected = [
      { language_code: 'en-IN', speaker: 'simran_en_customer', res: enRes },
      { language_code: 'hi-IN', speaker: 'kavya_hi_conversational', res: hiRes },
      { language_code: 'hi-IN', speaker: 'ishita_enhi_companion', res: hinglishRes },
      { language_code: 'mr-IN', speaker: 'ishita_mr_conversational', res: mrRes },
    ];

    capturedCalls.forEach((call, idx) => {
      const exp = expected[idx];
      assert.equal(call.url, 'https://api.sarvam.ai/text-to-speech');
      assert.equal(call.headers['api-subscription-key'], 'test_sarvam_key_mock');
      assert.equal(call.headers['Content-Type'], 'application/json');

      assert.equal(call.body.language_code, exp.language_code);
      assert.equal('target_language_code' in call.body, false);
      assert.equal(call.body.model, 'bulbul:v4-flash');
      assert.equal(call.body.speaker, exp.speaker);
      assert.equal(call.body.speech_sample_rate, 24000);

      assert.equal(exp.res.audioBase64, 'UklGRiQAAABXQVZFZm10IBAAAAABAAEA');
      assert.equal(exp.res.model, 'bulbul:v4-flash');
      assert.equal(exp.res.speaker, exp.speaker);
    });

    assert.deepEqual(getVoiceStatus().supportedLanguages, ['en', 'hi', 'hinglish', 'mr']);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) {
      delete process.env.SARVAM_API_KEY;
    } else {
      process.env.SARVAM_API_KEY = originalKey;
    }
  }
});

test('transcribeWithSarvam sends mr-IN for Marathi hint and preserves Marathi with English loanwords', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.SARVAM_API_KEY;

  const capturedFormEntries: Array<Record<string, string>> = [];
  process.env.SARVAM_API_KEY = 'test_sarvam_key_mock';

  let callIndex = 0;
  const mockResponses = [
    {
      transcript: 'मला उद्या सकाळी appointment हवी आहे',
      language_code: 'mr-IN',
    },
    {
      transcript: 'Kal subah appointment chahiye',
      language_code: 'hi-IN',
    },
  ];

  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const fd = init?.body as FormData;
    const entries: Record<string, string> = {};
    for (const [k, v] of fd.entries()) {
      entries[k] = typeof v === 'string' ? v : '[file]';
    }
    capturedFormEntries.push(entries);
    const payload = mockResponses[callIndex] || mockResponses[0];
    callIndex += 1;

    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const wav = createValidTestWavBuffer(1);

    const mrResult = await transcribeWithSarvam(wav, 'mr', ['en', 'hi', 'hinglish', 'mr']);
    assert.equal(capturedFormEntries[0].model, 'saaras:v4');
    assert.equal(capturedFormEntries[0].language_code, 'mr-IN');
    assert.equal(capturedFormEntries[0].mode, 'transcribe');
    assert.equal(mrResult.detectedLanguage, 'mr');
    assert.equal(mrResult.sarvamLanguageCode, 'mr-IN');

    const hinglishResult = await transcribeWithSarvam(wav, 'hinglish', ['en', 'hi', 'hinglish', 'mr']);
    assert.equal(capturedFormEntries[1].language_code, 'unknown');
    assert.equal(capturedFormEntries[1].mode, 'codemix');
    assert.equal(hinglishResult.detectedLanguage, 'hinglish');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) {
      delete process.env.SARVAM_API_KEY;
    } else {
      process.env.SARVAM_API_KEY = originalKey;
    }
  }
});

test('transcribeWithSarvam honors explicit en/hi hints and preserves English when Sarvam returns hi-IN for Latin speech', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.SARVAM_API_KEY;

  const capturedFormEntries: Array<Record<string, string>> = [];
  process.env.SARVAM_API_KEY = 'test_sarvam_key_mock';

  let callIndex = 0;
  const mockResponses = [
    {
      transcript: 'I would like to book an appointment for Friday',
      language_code: 'hi-IN',
    },
    {
      transcript: 'नमस्ते मुझे कल की अपॉइंटमेंट चाहिए',
      language_code: 'hi-IN',
    },
  ];

  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const fd = init?.body as FormData;
    const entries: Record<string, string> = {};
    for (const [k, v] of fd.entries()) {
      entries[k] = typeof v === 'string' ? v : '[file]';
    }
    capturedFormEntries.push(entries);
    const payload = mockResponses[callIndex] || mockResponses[0];
    callIndex += 1;

    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const wav = createValidTestWavBuffer(1);

    const enResult = await transcribeWithSarvam(wav, 'en', ['en', 'hi', 'hinglish', 'mr']);
    assert.equal(capturedFormEntries[0].language_code, 'en-IN');
    assert.equal(capturedFormEntries[0].mode, 'transcribe');
    assert.equal(enResult.detectedLanguage, 'en');

    const hiResult = await transcribeWithSarvam(wav, 'hi', ['en', 'hi', 'hinglish', 'mr']);
    assert.equal(capturedFormEntries[1].language_code, 'hi-IN');
    assert.equal(capturedFormEntries[1].mode, 'transcribe');
    assert.equal(hiResult.detectedLanguage, 'hi');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) {
      delete process.env.SARVAM_API_KEY;
    } else {
      process.env.SARVAM_API_KEY = originalKey;
    }
  }
});
