import type express from 'express';
import type {
  ChatMessage,
  ConversationSession,
  DemoSSEEvent,
  DemoSSEEventType,
  DemoWorkspace,
  ServiceRequestRecord,
} from './types.ts';

interface DemoChannelState {
  nextSeq: number;
  history: DemoSSEEvent[];
  subscribers: Set<express.Response>;
}

const MAX_HISTORY_PER_TOKEN = 50;
const HEARTBEAT_INTERVAL_MS = 15_000;

const channels = new Map<string, DemoChannelState>();

function getOrCreateChannel(token: string): DemoChannelState {
  let channel = channels.get(token);
  if (!channel) {
    channel = {
      nextSeq: 1,
      history: [],
      subscribers: new Set(),
    };
    channels.set(token, channel);
  }
  return channel;
}

function writeSseFrame(res: express.Response, event: DemoSSEEvent): boolean {
  if (res.writableEnded || res.destroyed) {
    return false;
  }
  try {
    res.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    return true;
  } catch {
    return false;
  }
}

export interface DemoSnapshotPayload {
  workspace: DemoWorkspace;
  session: ConversationSession | null;
  requests: ServiceRequestRecord[];
}

export function publishDemoEvent(
  token: string,
  input: {
    type: DemoSSEEventType;
    workspace: DemoWorkspace;
    session: ConversationSession | null;
    requests: ServiceRequestRecord[];
    latestMessage?: ChatMessage | null;
    request?: ServiceRequestRecord | null;
  }
): DemoSSEEvent {
  const channel = getOrCreateChannel(token);
  const seq = channel.nextSeq;
  channel.nextSeq += 1;

  const event: DemoSSEEvent = {
    seq,
    type: input.type,
    token,
    timestamp: new Date().toISOString(),
    workspace: input.workspace,
    session: input.session,
    requests: input.requests,
    ...(input.latestMessage !== undefined ? { latestMessage: input.latestMessage } : {}),
    ...(input.request !== undefined ? { request: input.request } : {}),
  };

  channel.history.push(event);
  if (channel.history.length > MAX_HISTORY_PER_TOKEN) {
    channel.history.splice(0, channel.history.length - MAX_HISTORY_PER_TOKEN);
  }

  for (const sub of Array.from(channel.subscribers)) {
    const ok = writeSseFrame(sub, event);
    if (!ok) {
      channel.subscribers.delete(sub);
    }
  }

  return event;
}

export function subscribeDemoEvents(
  token: string,
  res: express.Response,
  buildSnapshot: () => DemoSnapshotPayload,
  lastEventIdHeader?: string | string[]
): void {
  const channel = getOrCreateChannel(token);

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.socket?.setNoDelay?.(true);
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  res.write('retry: 2000\n: connected\n\n');

  const rawLastId = Array.isArray(lastEventIdHeader)
    ? lastEventIdHeader[0]
    : lastEventIdHeader;
  const parsedLastSeq = rawLastId ? Number.parseInt(rawLastId.trim(), 10) : Number.NaN;

  let replayedEvents = false;
  if (Number.isFinite(parsedLastSeq) && parsedLastSeq > 0 && channel.history.length > 0) {
    const oldestBufferedSeq = channel.history[0].seq;
    const latestBufferedSeq = channel.history[channel.history.length - 1].seq;
    if (parsedLastSeq >= oldestBufferedSeq - 1 && parsedLastSeq <= latestBufferedSeq) {
      const missed = channel.history.filter((ev) => ev.seq > parsedLastSeq);
      if (missed.length > 0) {
        for (const ev of missed) {
          writeSseFrame(res, ev);
        }
        replayedEvents = true;
      }
    }
  }

  if (!replayedEvents) {
    const snap = buildSnapshot();
    const snapshotEvent: DemoSSEEvent = {
      seq: channel.nextSeq,
      type: 'snapshot',
      token,
      timestamp: new Date().toISOString(),
      workspace: snap.workspace,
      session: snap.session,
      requests: snap.requests,
    };
    channel.nextSeq += 1;
    channel.history.push(snapshotEvent);
    if (channel.history.length > MAX_HISTORY_PER_TOKEN) {
      channel.history.splice(0, channel.history.length - MAX_HISTORY_PER_TOKEN);
    }
    writeSseFrame(res, snapshotEvent);
  }

  channel.subscribers.add(res);

  const heartbeat = setInterval(() => {
    if (res.writableEnded || res.destroyed) {
      clearInterval(heartbeat);
      channel.subscribers.delete(res);
      return;
    }
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
      channel.subscribers.delete(res);
    }
  }, HEARTBEAT_INTERVAL_MS);
  if (typeof heartbeat.unref === 'function') {
    heartbeat.unref();
  }

  res.on('close', () => {
    clearInterval(heartbeat);
    channel.subscribers.delete(res);
  });
}

export function closeDemoStream(token: string): void {
  const channel = channels.get(token);
  if (!channel) {
    return;
  }
  for (const sub of Array.from(channel.subscribers)) {
    try {
      if (!sub.writableEnded && !sub.destroyed) {
        sub.end();
      }
    } catch {
      // Ignore socket close error during cleanup
    }
  }
  channel.subscribers.clear();
  channels.delete(token);
}

export function resetAllDemoStreamsForTests(): void {
  for (const token of Array.from(channels.keys())) {
    closeDemoStream(token);
  }
}
