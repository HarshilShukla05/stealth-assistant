import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareInterview } from '../interview.mjs';
import { createProviders } from '../providers.mjs';
import { createServer } from '../server.mjs';
import { TurnDetector } from '../web/audio.js';

function openaiStream(...events) {
  const chunks = events.map(event => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join('');
  const contents = new TextEncoder().encode(chunks);
  return new Response(new ReadableStream({
    start(controller) {
      for (let at = 0; at < contents.length; at += 7) controller.enqueue(contents.slice(at, at + 7));
      controller.close();
    },
  }));
}

async function listen(t, providers, fetcher) {
  const server = createServer({ env: {}, providers, fetcher });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

const ask = (base, data, headers = {}) => fetch(base + '/api/answer', {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data),
});

test('preparation is stable across turns, bounded, and distinct from candidate history', () => {
  const prep = { resume: 'Built a webhook pipeline', language: 'Korean' };
  const first = prepareInterview({ question: 'How?', prep, history: [{ speaker: 'candidate', text: 'I chose Redis.' }] });
  const second = prepareInterview({ question: 'Why?', prep, history: Array.from({ length: 15 }, () => null) });
  assert.equal(first.cacheKey, second.cacheKey);
  assert.notEqual(first.cacheKey, prepareInterview({ question: 'How?', prep: { ...prep, language: 'English' } }).cacheKey);
  assert.match(first.input, /"speaker":"candidate","text":"I chose Redis."/);
  assert.match(second.input, /LATEST QUESTION\n"Why\?"/);
  assert.throws(() => prepareInterview({ question: '  ' }), /Enter or select/);
});

test('OpenAI streams split UTF-8 deltas and uses high/fast with nonpersistent responses', async () => {
  let body;
  const providers = createProviders({ OPENAI_API_KEY: 'fixture' }, async (url, options) => {
    assert.match(url, /\/responses$/);
    body = JSON.parse(options.body);
    return openaiStream(
      { type: 'response.output_text.delta', delta: '정확하게' },
      { type: 'response.output_text.delta', delta: ' 답합니다.' },
      { type: 'response.completed' },
    );
  });
  const interview = prepareInterview({ question: '왜요?', prep: { language: 'Korean' } });
  let answer = '';
  for await (const delta of providers.openai.answer(interview, new AbortController().signal)) answer += delta;
  assert.equal(answer, '정확하게 답합니다.');
  assert.equal(body.model, 'gpt-6.2-astra');
  assert.equal(body.reasoning.effort, 'high');
  assert.equal(body.service_tier, 'fast');
  assert.equal(body.store, false);
  assert.equal(body.prompt_cache_key, interview.cacheKey);
});

test('API falls back before first text and reports timing without mixing two answers', async t => {
  const providers = {
    openai: { label: 'OpenAI', async *answer() { throw new Error('Rate limit'); } },
    ollama: { label: 'Ollama', async *answer() { yield 'Transactions keep the update atomic.'; } },
  };
  const base = await listen(t, providers);
  const result = await ask(base, { question: 'Why use a transaction?' });
  assert.match(result.headers.get('content-type'), /event-stream/);
  const content = await result.text();
  assert.match(content, /event: fallback\ndata: \{"label":"Ollama"\}/);
  assert.match(content, /event: first-token/);
  assert.match(content, /Transactions keep the update atomic\./);
  assert.match(content, /event: done/);
});

test('API reports mid-answer disconnects without appending an unrelated fallback', async t => {
  const base = await listen(t, {
    openai: { label: 'OpenAI', async *answer() { yield 'A partial answer.'; throw new Error('Disconnected'); } },
    ollama: { label: 'Ollama', async *answer() { yield 'Different answer'; } },
  });
  const result = await (await ask(base, { question: 'What happened?' })).text();
  assert.match(result, /A partial answer/);
  assert.match(result, /event: failure\ndata: \{"error":"Disconnected"\}/);
  assert.doesNotMatch(result, /Different answer|event: done/);
});

test('API rejects cross-origin posts and handles absent capabilities without fake answers', async t => {
  const base = await listen(t, {});
  assert.equal((await ask(base, { question: 'Anything' }, { Origin: 'https://elsewhere.example' })).status, 403);
  assert.equal((await ask(base, null)).status, 400);
  const result = await ask(base, { question: 'Anything' });
  assert.equal(result.status, 503);
  assert.match((await result.json()).error, /Connect OpenAI/);
});

test('voice gate produces 16 kHz WAV and completes a long utterance after a break', async () => {
  const parts = [];
  const detector = new TurnDetector(part => parts.push(part), () => 7000);
  const voiced = new Float32Array(640).fill(0.04);
  const silence = new Float32Array(640);
  for (let i = 0; i < 302; i++) detector.add(voiced);
  for (let i = 0; i < 14; i++) detector.add(silence);
  assert.equal(parts.length, 2);
  assert.equal(parts[0].continuing, true);
  assert.equal(parts[1].continuing, false);
  assert.equal(parts[1].started, parts[0].started);
  const wav = new DataView(await parts[0].wav.arrayBuffer());
  assert.equal(wav.getUint32(24, true), 16000);
  assert.equal(wav.getUint16(22, true), 1);
});
