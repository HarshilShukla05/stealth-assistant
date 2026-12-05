import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { automaticInstructions, instructions } from './interview.mjs';

const stripSlash = url => url.replace(/\/+$/, '');
const promptFor = interview => interview.automatic ? automaticInstructions : instructions;

export function createProviders(env = process.env, fetcher = fetch) {
  const providers = {};
  const openaiBase = stripSlash(env.OPENAI_BASE_URL || 'https://api.openai.com/v1');
  const astra = env.OPENAI_MODEL || 'gpt-6.2-astra';
  const quick = env.OPENAI_QUICK_MODEL || 'gpt-6.2-sol';

  if (env.OPENAI_API_KEY) {
    const headers = { Authorization: 'Bearer ' + env.OPENAI_API_KEY };
    providers.openai = {
      label: 'OpenAI',
      model: astra,
      warm: signal => fetcher(openaiBase + '/models/' + encodeURIComponent(astra), { headers, signal }).then(check),
      async *answer(interview, signal) {
        const fast = interview.profile === 'quick';
        const response = await fetcher(openaiBase + '/responses', {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
          signal,
          body: JSON.stringify({
            model: fast ? quick : astra,
            reasoning: { effort: interview.warming ? 'low' :
              fast ? env.OPENAI_QUICK_REASONING || 'low' : env.OPENAI_REASONING || 'high' },
            service_tier: env.OPENAI_SERVICE_TIER || 'fast',
            max_output_tokens: interview.warming ? 500 : fast ? 1200 : 2500,
            prompt_cache_key: interview.cacheKey,
            store: false,
            stream: true,
            instructions: promptFor(interview),
            input: [{ role: 'user', content: interview.input }],
          }),
        });
        await check(response);
        let completed = false;
        for await (const frame of frames(response.body, '\n\n')) {
          const data = frame.split('\n').filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).trim()).join('\n');
          if (!data || data === '[DONE]') continue;
          const event = JSON.parse(data);
          if (event.type === 'response.output_text.delta' && event.delta) yield event.delta;
          if (event.type === 'response.completed') completed = true;
          if (['error', 'response.failed', 'response.incomplete'].includes(event.type)) {
            throw new Error(event.response?.error?.message || event.message ||
              'OpenAI ended the answer before completion.');
          }
        }
        if (!completed) throw new Error('The OpenAI stream disconnected.');
      },
    };
  }

  if (env.CUEPOINT_CODEX === '1') {
    providers.codex = {
      label: 'Codex',
      model: env.CODEX_MODEL || 'Account default',
      answer: (interview, signal) => codexAnswer(env, interview, signal),
    };
  }

  if (env.OLLAMA_URL) {
    const url = stripSlash(env.OLLAMA_URL);
    const model = env.OLLAMA_MODEL || 'qwen3:8b';
    const chat = (body, signal) => fetcher(url + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({ model, keep_alive: '30m', ...body }),
    });
    providers.ollama = {
      label: 'Ollama',
      model,
      async warm(signal, interview) {
        const messages = interview ?
          [{ role: 'system', content: instructions }, { role: 'user', content: interview.input }] : [];
        const response = await chat({
          messages, stream: false, think: false, options: { num_predict: 20 },
        }, signal);
        await check(response);
        await response.body?.cancel();
      },
      async *answer(interview, signal) {
        const response = await chat({
          messages: [{ role: 'system', content: promptFor(interview) }, { role: 'user', content: interview.input }],
          stream: true,
          think: false,
          options: { num_predict: 520 },
        }, signal);
        await check(response);
        let completed = false;
        for await (const line of frames(response.body, '\n')) {
          if (!line.trim()) continue;
          const event = JSON.parse(line);
          if (event.error) throw new Error(event.error);
          if (event.message?.content) yield event.message.content;
          if (event.done) completed = true;
        }
        if (!completed) throw new Error('The Ollama stream disconnected.');
      },
    };
  }
  return providers;
}

export async function check(response) {
  if (response.ok) return response;
  let explanation = '';
  const text = await response.text();
  try {
    const data = JSON.parse(text);
    explanation = typeof data.error === 'string' ? data.error : data.error?.message || '';
  } catch {
    // Non-JSON responses often come from a proxy and need only the status.
  }
  throw new Error(explanation.slice(0, 350) || 'The provider returned HTTP ' + response.status + '.');
}

export async function* frames(body, separator) {
  if (!body) throw new Error('The provider returned an empty stream.');
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer = (buffer + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, '\n');
    if (buffer.length > 1024 * 1024) throw new Error('The provider returned a frame larger than expected.');
    let boundary;
    while ((boundary = buffer.indexOf(separator)) !== -1) {
      yield buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + separator.length);
    }
  }
  buffer += decoder.decode();
  if (buffer) yield buffer;
}

async function* codexAnswer(env, interview, signal) {
  const quick = interview.profile === 'quick';
  const model = quick ? env.CODEX_QUICK_MODEL : env.CODEX_MODEL;
  const reasoning = quick ? env.CODEX_QUICK_REASONING || 'low' : env.CODEX_REASONING;
  const tier = env.CODEX_SERVICE_TIER;
  const options = [
    ...(model ? ['--model', model] : []),
    ...(reasoning ? ['-c', 'model_reasoning_effort=' + JSON.stringify(reasoning)] : []),
    ...(tier ? ['-c', 'service_tier=' + JSON.stringify(tier)] : []),
  ];
  let answer;
  try {
    answer = await runCodex(env, interview, signal, options);
  } catch (error) {
    if (!options.length || error.code !== 'CODEX_OPTION_UNAVAILABLE' || signal.aborted) throw error;
    answer = await runCodex(env, interview, signal, []);
  }
  yield answer;
}

async function runCodex(env, interview, signal, options) {
  const directory = await mkdtemp(join(tmpdir(), 'cuepoint-codex-'));
  const args = [
    'exec', '--ephemeral', '--json', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules',
    '--sandbox', 'read-only', '--disable', 'shell_tool', '--disable', 'unified_exec', '--disable', 'plugins',
    '-c', 'web_search="disabled"', '-c', 'approval_policy="never"',
    ...options, '-',
  ];
  const child = spawn(env.CODEX_BIN || 'codex', args, {
    cwd: directory,
    stdio: ['pipe', 'pipe', 'pipe'],
    signal,
    windowsHide: true,
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      ['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'APPDATA', 'LOCALAPPDATA', 'TMPDIR', 'TMP', 'TEMP',
        'CODEX_HOME', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY',
        'http_proxy', 'https_proxy', 'no_proxy'].includes(key))),
  });
  let startupError;
  let errorOutput = '';
  const completion = new Promise(resolve => {
    child.once('error', error => { startupError = error; });
    child.once('close', resolve);
  });
  child.stderr.on('data', chunk => { errorOutput = (errorOutput + chunk).slice(-1500); });
  child.stdin.on('error', () => {});
  child.stdin.end(promptFor(interview) + '\n\n' + interview.input);
  try {
    const messages = [];
    let eventError;
    for await (const line of createInterface({ input: child.stdout })) {
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (event.type === 'error' || event.type === 'turn.failed') {
        eventError = event.error?.message || event.message;
      }
      if (event.type === 'item.completed' && event.item?.type === 'agent_message' && event.item.text) {
        messages.push(event.item.text);
      }
    }
    const code = await completion;
    if (signal.aborted) throw signal.reason;
    if (startupError || code !== 0 || !messages.length) {
      const raw = eventError || errorOutput;
      let reason = raw;
      try {
        const packet = JSON.parse(raw);
        if (typeof packet.error?.message === 'string') reason = packet.error.message;
      } catch {
        // Some Codex versions report errors as plain text.
      }
      const requiresLogin = /unauthorized|sign in|login|authentication/i.test(reason);
      const missing = startupError?.code === 'ENOENT';
      const optionUnavailable = /model_not_found|model_not_in_accessible_catalog|model (?:is )?not supported|unsupported.{0,20}(?:model|reasoning|service tier)|(?:reasoning|service tier).{0,50}(?:not supported|is invalid)/i.test(raw);
      if (optionUnavailable) {
        throw Object.assign(new Error(reason.slice(0, 350)), { code: 'CODEX_OPTION_UNAVAILABLE' });
      }
      throw new Error(missing ? 'The Codex CLI was not found.' : requiresLogin ?
        'Codex needs an active account. Run codex login on the Cuepoint host.' :
        (eventError ? reason : 'Codex did not return an answer. Check codex login status and the configured model.').slice(0, 350));
    }
    return messages.at(-1);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await completion;
    await rm(directory, { recursive: true, force: true });
  }
}
