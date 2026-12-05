import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createProviders, check } from './providers.mjs';
import { prepareInterview } from './interview.mjs';

const web = fileURLToPath(new URL('./web/', import.meta.url));
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/audio.js', ['audio.js', 'text/javascript; charset=utf-8']],
  ['/pcm-worklet.js', ['pcm-worklet.js', 'text/javascript; charset=utf-8']],
  ['/practice.js', ['practice.js', 'text/javascript; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
]);

export function createServer({ env = process.env, providers = createProviders(env), fetcher = fetch } = {}) {
  const transcription = (env.TRANSCRIPTION_URL || 'http://127.0.0.1:4311').replace(/\/+$/, '');
  const asrHeaders = env.TRANSCRIPTION_TOKEN ? { Authorization: 'Bearer ' + env.TRANSCRIPTION_TOKEN } : {};
  const source = env.HOST || '127.0.0.1';
  const providerList = Object.entries(providers).map(([id, { label, model }]) => ({ id, label, model }));
  let active = 0;

  return http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; media-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const localBinding = ['127.0.0.1', 'localhost', '::1'].includes(source);
    const hostname = req.headers.host?.replace(/:\d+$/, '');
    if (localBinding && !['127.0.0.1', 'localhost', '[::1]'].includes(hostname)) {
      json(res, 403, { error: 'Open Cuepoint using localhost.' });
      return;
    }
    const path = req.url?.split('?')[0];
    if (req.method === 'GET' && assets.has(path)) {
      const [file, type] = assets.get(path);
      try {
        const contents = await readFile(join(web, file));
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
        res.end(contents);
      } catch { json(res, 404, { error: 'The application file is missing.' }); }
      return;
    }
    if (req.method === 'GET' && path === '/api/status') {
      let audio = { ready: false };
      try {
        const response = await fetcher(transcription + '/health', {
          headers: asrHeaders, signal: AbortSignal.timeout(1600),
        });
        if (response.ok) audio = await response.json();
      } catch {
        // The text interview workspace can run without a transcription worker.
      }
      json(res, 200, { providers: providerList, audio });
      return;
    }
    if (req.method !== 'POST' || !['/api/answer', '/api/transcribe', '/api/prepare'].includes(path)) {
      json(res, 404, { error: 'This route does not exist.' });
      return;
    }

    const browserOrigin = req.headers.origin;
    const permittedOrigin = env.CUEPOINT_ORIGIN;
    const sameHost = browserOrigin === 'https://' + req.headers.host || browserOrigin === 'http://' + req.headers.host;
    const requestedFromSite = req.headers['sec-fetch-site'];
    if ((requestedFromSite && !['same-origin', 'none'].includes(requestedFromSite)) ||
        (browserOrigin && !sameHost && browserOrigin !== permittedOrigin && requestedFromSite !== 'same-origin')) {
      json(res, 403, { error: 'Use this feature from the Cuepoint workspace.' });
      return;
    }

    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(path === '/api/answer' ? 65000 : 25000)]);

    try {
      if (path === '/api/transcribe') {
        if (req.headers['content-type'] !== 'audio/wav') {
          json(res, 415, { error: 'Transcription expects WAV audio.' });
          return;
        }
        const audio = await body(req, 600_000);
        const response = await fetcher(transcription + '/transcribe', {
          method: 'POST', headers: { ...asrHeaders, 'Content-Type': 'audio/wav' }, signal, body: audio,
        });
        await check(response);
        const { text, latencyMs } = await response.json();
        json(res, 200, { text, latencyMs });
        return;
      }

      const request = JSON.parse((await body(req, 96_000)).toString());
      if (!request || typeof request !== 'object' || Array.isArray(request)) {
        json(res, 400, { error: 'Send a JSON object.' });
        return;
      }
      const used = (Object.hasOwn(providers, request?.provider) && request.provider) || providerList[0]?.id;
      if (!used) {
        json(res, 503, { error: 'Connect OpenAI, Codex, or Ollama in your server configuration.' });
        return;
      }
      const provider = providers[used];
      if (path === '/api/prepare') {
        if (request.warmContext === true) {
          if (used === 'codex') {
            json(res, 409, { error: 'Codex starts a fresh CLI turn per question. Choose OpenAI or Ollama to warm a model here.' });
            return;
          }
          const interview = prepareInterview({
            ...request, automatic: false, history: [], question: 'How are you? Answer in one short sentence.',
          });
          if (used === 'openai') {
            for await (const _ of provider.answer({ ...interview, warming: true }, signal)) {
              // Read the response to completion so the request can populate the prefix cache.
            }
          } else {
            await provider.warm?.(signal, interview);
          }
        } else {
          await provider.warm?.(signal);
        }
        json(res, 200, { ready: true, checked: Boolean(provider.warm) });
        return;
      }

      let interview;
      try {
        interview = prepareInterview(request);
      } catch (error) {
        json(res, 400, { error: error.message });
        return;
      }
      if (active >= 4) {
        json(res, 429, { error: 'The assistant is finishing other answers. Try again in a moment.' });
        return;
      }
      active++;
      try {
        await streamAnswer(res, providers, used, interview, signal);
      } finally { active--; }
    } catch (error) {
      if (res.destroyed) return;
      const status = error.code === 'BODY_SIZE' ? 413 : error instanceof SyntaxError ? 400 : 502;
      const message = signal.aborted ? 'The request timed out.' :
        error instanceof SyntaxError ? 'The request is not valid JSON.' :
        error.message === 'fetch failed' && path === '/api/transcribe' ?
          'The transcription worker is unreachable. Start it or enter a question manually.' : error.message;
      json(res, status, { error: message });
    }
  });
}

async function streamAnswer(res, providers, provider, interview, signal) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
    Connection: 'keep-alive',
  });
  res.flushHeaders();
  const started = performance.now();
  const emit = (type, data) => {
    if (!res.destroyed) res.write('event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n');
  };
  const heartbeat = setInterval(() => { if (!res.destroyed) res.write(': keepalive\n\n'); }, 10000);
  const fallback = provider !== 'ollama' && providers.ollama ? [provider, 'ollama'] : [provider];
  try {
    for (const selected of fallback) {
      let wrote = false;
      let waiting = false;
      emit('source', { provider: selected, label: providers[selected].label });
      try {
        const primarySignal = selected !== 'ollama' && fallback.length > 1 ?
          AbortSignal.any([signal, AbortSignal.timeout(22000)]) : signal;
        const chunks = providers[selected].answer(interview, primarySignal);
        for await (const part of answerParts(chunks, interview.automatic)) {
          primarySignal.throwIfAborted();
          if (part.waiting) {
            waiting = true;
            emit('waiting', {});
            continue;
          }
          if (part.question) {
            emit('question', { text: part.question });
            continue;
          }
          if (!wrote) emit('first-token', { ms: Math.round(performance.now() - started) });
          wrote = true;
          emit('delta', { text: part.text });
        }
        if (!wrote && !waiting) throw new Error('The model returned an empty answer.');
        emit('done', { ms: Math.round(performance.now() - started) });
        break;
      } catch (error) {
        if (wrote || selected === fallback.at(-1) || signal.aborted) {
          emit('failure', { error: signal.aborted ? 'The answer timed out.' : error.message });
          break;
        }
        emit('fallback', { label: providers.ollama.label });
      }
    }
  } finally {
    clearInterval(heartbeat);
    if (!res.destroyed) res.end();
  }
}

async function* answerParts(chunks, automatic) {
  if (!automatic) {
    for await (const text of chunks) {
      if (text) yield { text };
    }
    return;
  }

  let buffer = '';
  let decision;
  let question;
  for await (const text of chunks) {
    if (question) {
      if (text) yield { text };
      continue;
    }
    buffer += text;
    if (!decision) {
      const boundary = buffer.trimStart().indexOf('\n');
      buffer = buffer.trimStart();
      if (boundary === -1 && buffer.length <= 16) continue;
      decision = buffer.slice(0, boundary === -1 ? undefined : boundary).trim().toUpperCase();
      if (decision === 'WAIT') {
        yield { waiting: true };
        return;
      }
      if (decision !== 'ANSWER') throw new Error('The model did not return an automatic decision.');
      buffer = buffer.slice(boundary + 1);
    }
    buffer = buffer.trimStart();
    const boundary = buffer.indexOf('\n');
    if (boundary === -1 && buffer.length <= 500) continue;
    question = boundary === -1 ? '' : buffer.slice(0, boundary).trim();
    if (!question || question.length > 500) throw new Error('The model did not return a complete question.');
    yield { question };
    buffer = buffer.slice(boundary + 1);
    if (buffer.trim()) yield { text: buffer };
  }
  if (!decision && buffer.trim().toUpperCase() === 'WAIT') {
    yield { waiting: true };
    return;
  }
  if (!question) throw new Error('The model did not finish its automatic decision.');
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function body(req, limit) {
  const chunks = [];
  let size = 0;
  const length = Number(req.headers['content-length']);
  if (Number.isFinite(length) && length > limit) {
    req.resume();
    throw Object.assign(new Error('The request is too large.'), { code: 'BODY_SIZE' });
  }
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      throw Object.assign(new Error('The request is too large.'), { code: 'BODY_SIZE' });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 4310);
  createServer().listen(port, host, () => console.log('Cuepoint listening on http://' + host + ':' + port));
}
