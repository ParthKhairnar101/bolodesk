import assert from 'node:assert/strict';
import test from 'node:test';
import { runVoiceInputStartSequence, type VoiceGreetingMessage } from './voiceTurnFlow.ts';

function makeGreeting(id: string, language: VoiceGreetingMessage['language'] = 'en'): VoiceGreetingMessage {
  return {
    id,
    content: 'Welcome to Arogya Care Dental & Diagnostics.',
    language,
  };
}

test('Initial greeting plays only once per conversation and ordering is mic -> greeting end -> MediaRecorder -> timer', async () => {
  const events: string[] = [];
  const playedMessageIds = new Set<string>();
  const greetingHandledSessions = new Set<string>();
  const greeting = makeGreeting('msg_greet_1', 'hi');

  let resolvePlayback!: () => void;
  const playbackPromise = new Promise<void>((resolve) => {
    resolvePlayback = resolve;
  });

  const firstAttempt = runVoiceInputStartSequence({
    sessionId: 'conv_1',
    greetingMessage: greeting,
    playedMessageIds,
    greetingHandledSessions,
    requestMicrophone: async () => {
      events.push('mic_granted');
      return { id: 'stream_1' };
    },
    playGreeting: async (msg) => {
      events.push(`greeting_play_start:${msg.id}:${msg.language}`);
      await playbackPromise;
      events.push(`greeting_play_end:${msg.id}`);
    },
    startMediaRecorder: () => {
      events.push('recorder_started');
    },
    startRecordingTimer: () => {
      events.push('timer_started');
    },
    onPlayingGreetingChange: (playing) => {
      events.push(`ui_playing_greeting:${playing}`);
    },
    onGreetingError: (msg) => {
      events.push(`greeting_error:${msg}`);
    },
  });

  // Allow microtasks to reach greeting playback wait
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(events, [
    'mic_granted',
    'ui_playing_greeting:true',
    'greeting_play_start:msg_greet_1:hi',
  ]);
  // Recorder & timer MUST NOT start while greeting is still playing
  assert.equal(events.includes('recorder_started'), false);
  assert.equal(events.includes('timer_started'), false);

  resolvePlayback();
  const res1 = await firstAttempt;

  assert.equal(res1.started, true);
  assert.equal(res1.playedGreeting, true);
  assert.deepEqual(events, [
    'mic_granted',
    'ui_playing_greeting:true',
    'greeting_play_start:msg_greet_1:hi',
    'greeting_play_end:msg_greet_1',
    'ui_playing_greeting:false',
    'recorder_started',
    'timer_started',
  ]);

  // Second recording attempt in the same conversation must NOT replay the greeting
  events.length = 0;
  const res2 = await runVoiceInputStartSequence({
    sessionId: 'conv_1',
    greetingMessage: greeting,
    playedMessageIds,
    greetingHandledSessions,
    requestMicrophone: async () => {
      events.push('mic_granted');
      return { id: 'stream_2' };
    },
    playGreeting: async () => {
      events.push('greeting_should_not_play');
    },
    startMediaRecorder: () => {
      events.push('recorder_started');
    },
    startRecordingTimer: () => {
      events.push('timer_started');
    },
    onPlayingGreetingChange: (playing) => {
      events.push(`ui_playing_greeting:${playing}`);
    },
    onGreetingError: (msg) => {
      events.push(`greeting_error:${msg}`);
    },
  });

  assert.equal(res2.started, true);
  assert.equal(res2.playedGreeting, false);
  assert.deepEqual(events, ['mic_granted', 'recorder_started', 'timer_started']);
});

test('Manually listening to the initial greeting prevents duplicate playback on first recording', async () => {
  const events: string[] = [];
  const playedMessageIds = new Set<string>(['msg_greet_listen']);
  const greetingHandledSessions = new Set<string>();

  const res = await runVoiceInputStartSequence({
    sessionId: 'conv_listen',
    greetingMessage: makeGreeting('msg_greet_listen'),
    playedMessageIds,
    greetingHandledSessions,
    requestMicrophone: async () => {
      events.push('mic_granted');
      return { id: 'stream' };
    },
    playGreeting: async () => {
      events.push('greeting_played');
    },
    startMediaRecorder: () => {
      events.push('recorder_started');
    },
    startRecordingTimer: () => {
      events.push('timer_started');
    },
    onPlayingGreetingChange: (playing) => {
      events.push(`ui_playing_greeting:${playing}`);
    },
    onGreetingError: () => {
      events.push('greeting_error');
    },
  });

  assert.equal(res.started, true);
  assert.equal(res.playedGreeting, false);
  assert.deepEqual(events, ['mic_granted', 'recorder_started', 'timer_started']);
});

test('Reset Chat / New Conversation creates a fresh one-time greeting playback opportunity', async () => {
  const playedMessageIds = new Set<string>();
  const greetingHandledSessions = new Set<string>();
  const playedIds: string[] = [];

  // Conversation 1
  await runVoiceInputStartSequence({
    sessionId: 'conv_old',
    greetingMessage: makeGreeting('msg_old'),
    playedMessageIds,
    greetingHandledSessions,
    requestMicrophone: async () => ({}),
    playGreeting: async (m) => {
      playedIds.push(m.id);
    },
    startMediaRecorder: () => {},
    startRecordingTimer: () => {},
    onPlayingGreetingChange: () => {},
    onGreetingError: () => {},
  });

  // Conversation 2 after Reset Chat / New Conversation
  const resNew = await runVoiceInputStartSequence({
    sessionId: 'conv_new',
    greetingMessage: makeGreeting('msg_new'),
    playedMessageIds,
    greetingHandledSessions,
    requestMicrophone: async () => ({}),
    playGreeting: async (m) => {
      playedIds.push(m.id);
    },
    startMediaRecorder: () => {},
    startRecordingTimer: () => {},
    onPlayingGreetingChange: () => {},
    onGreetingError: () => {},
  });

  assert.equal(resNew.started, true);
  assert.equal(resNew.playedGreeting, true);
  assert.deepEqual(playedIds, ['msg_old', 'msg_new']);
});

test('TTS failure during initial greeting reports error and still starts MediaRecorder and timer', async () => {
  const events: string[] = [];
  const errors: string[] = [];
  const playedMessageIds = new Set<string>();
  const greetingHandledSessions = new Set<string>();

  const res = await runVoiceInputStartSequence({
    sessionId: 'conv_tts_fail',
    greetingMessage: makeGreeting('msg_tts_fail'),
    playedMessageIds,
    greetingHandledSessions,
    requestMicrophone: async () => {
      events.push('mic_granted');
      return { id: 'stream' };
    },
    playGreeting: async () => {
      throw new Error('Unable to reach speech synthesis service.');
    },
    startMediaRecorder: () => {
      events.push('recorder_started');
    },
    startRecordingTimer: () => {
      events.push('timer_started');
    },
    onPlayingGreetingChange: (playing) => {
      events.push(`ui_playing_greeting:${playing}`);
    },
    onGreetingError: (message) => {
      errors.push(message);
    },
  });

  assert.equal(res.started, true);
  assert.equal(res.playedGreeting, false);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Unable to reach speech synthesis service/);
  assert.deepEqual(events, [
    'mic_granted',
    'ui_playing_greeting:true',
    'ui_playing_greeting:false',
    'recorder_started',
    'timer_started',
  ]);
  // Failed greeting was not recorded as successfully played
  assert.equal(playedMessageIds.has('msg_tts_fail'), false);
  // Subsequent recording attempt does not re-attempt greeting for the same session
  assert.equal(greetingHandledSessions.has('conv_tts_fail'), true);
});
