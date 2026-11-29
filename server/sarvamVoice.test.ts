import assert from 'node:assert/strict';
import test from 'node:test';
import { synthesizeWithSarvam } from './sarvamVoice.ts';

test('synthesizeWithSarvam sends language_code (not target_language_code) for English, Hindi, and Hinglish', async () => {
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

    assert.equal(capturedCalls.length, 3);

    const expected = [
      { language_code: 'en-IN', speaker: 'simran_en_customer', res: enRes },
      { language_code: 'hi-IN', speaker: 'kavya_hi_conversational', res: hiRes },
      { language_code: 'hi-IN', speaker: 'ishita_enhi_companion', res: hinglishRes },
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
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) {
      delete process.env.SARVAM_API_KEY;
    } else {
      process.env.SARVAM_API_KEY = originalKey;
    }
  }
});
