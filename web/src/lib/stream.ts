import type { ChatMessage, ProgressEvent, StreamEvent } from './types';
import { ApiError } from './api';

// POST + fetch streaming: EventSource cannot send a body, so SSE frames are parsed by hand.
export async function streamSearch(messages: ChatMessage[], signal: AbortSignal, onEvent: (event: StreamEvent) => void) {
  const response = await fetch('/api/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'model', messages }),
    signal,
  });
  if (!response.ok) {
    let code = 'http_error';
    try { code = ((await response.json()) as { error?: string }).error ?? code; } catch { /* keep http_error */ }
    throw new ApiError(response.status, code);
  }
  if (!response.body) throw new ApiError(500, 'no_body');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let pending = '';
  while (true) {
    const { value, done } = await reader.read();
    pending += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    const blocks = pending.split('\n\n');
    pending = blocks.pop() ?? '';
    for (const block of blocks) {
      const type = block.split('\n').find(line => line.startsWith('event: '))?.slice(7);
      const data = block.split('\n').find(line => line.startsWith('data: '))?.slice(6);
      if (!type || !data) continue;
      let parsed: unknown;
      try { parsed = JSON.parse(data); } catch { continue; }
      if (type === 'progress') onEvent({ type: 'progress', data: parsed as ProgressEvent });
      else if (type === 'result') onEvent({ type: 'result', data: parsed as Extract<StreamEvent, { type: 'result' }>['data'] });
      else if (type === 'error') throw new ApiError(500, ((parsed as { error?: string })?.error) ?? 'search_failed');
    }
    if (done) break;
  }
}
