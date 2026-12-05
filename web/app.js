import { captureAudio } from './audio.js';
import { chaloPractice, practice } from './practice.js';

const byId = id => document.getElementById(id);
const stages = ['live', 'prep', 'settings'];
const prepFields = ['role', 'company', 'job', 'resume', 'stories', 'language'];
const sourceNames = { interviewer: 'Interviewer', candidate: 'You', microphone: 'Microphone', manual: 'Typed question' };
const desktop = window.cuepointDesktop;
let turns = [];
let status = { audio: { ready: false }, providers: [] };
let speechSession;
let activeAnswer;
let startedAt = performance.now();
let selectedTurn;
let serial = 0;
let epoch = 0;
let audioQueue = {};
let pendingAudio = new Map();
let pendingRequests = 0;
let draft = '';
let demoMode = false;
let autoTimer;
let quietUntil = 0;
let lastReviewedTurn;
let lastSuggestedQuestion = '';
let waitingForQuestion = false;
const speaking = new Set();

const el = {
  capture: byId('capture'), source: byId('source'), profile: byId('profile'),
  turns: byId('turns'), timing: byId('timing'), answer: byId('answer-words'),
  question: byId('question'), notice: byId('notice'), provider: byId('provider'),
};

function readLocal(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

function writeLocal(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch { return false; }
}

function prepValues() {
  return Object.fromEntries(prepFields.map(key => [key, byId(key).value.trim()]));
}

function fillPrep(values) {
  for (const field of prepFields) {
    if (typeof values?.[field] === 'string') {
      const input = byId(field);
      input.value = input.maxLength > 0 ? values[field].slice(0, input.maxLength) : values[field];
    }
  }
  if (!byId('language').value) byId('language').value = 'auto';
}

const savedPrep = readLocal('cuepoint-prep');
if (savedPrep) {
  fillPrep(savedPrep);
  byId('remember').checked = true;
}

const prefs = readLocal('cuepoint-options') || {};
if (['tab', 'mic', 'both'].includes(prefs.source)) el.source.value = prefs.source;
if (['astra', 'quick'].includes(prefs.profile)) el.profile.value = prefs.profile;
byId('auto-answer').checked = prefs.auto !== false;

function saveOptions() {
  writeLocal('cuepoint-options', {
    source: el.source.value, profile: el.profile.value,
    auto: byId('auto-answer').checked, provider: el.provider.value,
  });
}

async function refreshStatus() {
  try {
    status = await call('/api/status');
  } catch {
    status = { audio: { ready: false }, providers: [] };
  }
  const preferred = el.provider.value !== 'auto' ? el.provider.value : prefs.provider;
  el.provider.replaceChildren(new Option('Automatic', 'auto'));
  for (const provider of status.providers) {
    el.provider.add(new Option(provider.label + ' · ' + provider.model, provider.id));
  }
  if (status.providers.some(provider => provider.id === preferred)) el.provider.value = preferred;
  updateProfile();
  byId('engine-state').textContent = status.audio.ready ?
    'Speech worker ready · ' + status.audio.device.toUpperCase() : 'Speech worker offline · typing available';
  byId('transcription-info').textContent = status.audio.ready ?
    status.audio.model + ' is loaded on ' + status.audio.device.toUpperCase() + '.' :
    'Start the speech worker on this computer or a private GPU VM to capture live audio.';
  byId('connection-status').textContent = status.providers.length ?
    '' : 'No provider configured. Practice examples are available.';
  scheduleAutoAnswer();
  return status;
}

function updateProfile() {
  const active = status.providers.find(provider => provider.id === el.provider.value) || status.providers[0];
  const local = active?.id === 'ollama';
  const codex = active?.id === 'codex';
  el.profile.disabled = local;
  el.profile.options[0].textContent = local || codex ? active.model : 'Astra · High';
  el.profile.options[1].textContent = codex ? 'Quick · Low reasoning' : 'Sol · Quick';
  if (local) el.profile.value = 'astra';
}

async function call(path, options) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'The request failed.');
  return data;
}

function request(data, signal) {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal };
}

function showNotice(message = '') {
  el.notice.hidden = !message;
  el.notice.textContent = message;
}

function changePage() {
  const destination = stages.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'live';
  if (destination !== 'live') setFocus(false);
  for (const stage of stages) {
    byId(stage).hidden = destination !== stage;
    const link = document.querySelector('[data-page="' + stage + '"]');
    if (destination === stage) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (destination === 'settings') void refreshStatus();
}

function setFocus(enabled) {
  document.body.classList.toggle('focus', enabled);
  byId('focus').setAttribute('aria-pressed', String(enabled));
  byId('focus').querySelector('span').textContent = enabled ? 'Exit focus' : 'Focus view';
  desktop?.setFocus(enabled);
}

function emptyTranscript() {
  const empty = document.createElement('div');
  empty.className = 'empty';
  const icon = document.createElement('span');
  icon.className = 'empty-icon';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  use.setAttribute('href', '#logo');
  svg.append(use);
  icon.append(svg);
  const heading = document.createElement('strong');
  heading.textContent = 'No conversation yet';
  const description = document.createElement('p');
  description.textContent = 'Spoken questions appear here as the interview progresses.';
  empty.append(icon, heading, description);
  return empty;
}

function displayTime(time) {
  const secs = Math.max(0, Math.floor((time - startedAt) / 1000));
  return [Math.floor(secs / 60), secs % 60].map(value => String(value).padStart(2, '0')).join(':');
}

function renderTurns(scroll = false) {
  byId('answer-latest').disabled = !latestAnswerableTurn();
  if (!turns.length) {
    el.turns.replaceChildren(emptyTranscript());
    return;
  }
  el.turns.replaceChildren(...turns.map(turn => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'turn ' + turn.speaker + (turn.id === selectedTurn ? ' selected' : '');
    button.dataset.turn = turn.id;
    const header = document.createElement('span');
    header.className = 'turn-top';
    const name = document.createElement('span');
    name.textContent = sourceNames[turn.speaker] || 'Interviewer';
    const time = document.createElement('time');
    time.textContent = turn.time || displayTime(turn.started);
    time.hidden = turn.example && !turn.time;
    const text = document.createElement('span');
    text.className = 'turn-text';
    text.textContent = turn.text;
    header.append(name, time);
    button.append(header, text);
    if (turn.id === selectedTurn) button.setAttribute('aria-current', 'true');
    return button;
  }));
  if (scroll) el.turns.scrollTop = el.turns.scrollHeight;
}

function addTurn(turn) {
  const value = { ...turn, id: ++serial };
  turns.push(value);
  turns.sort((a, b) => a.started - b.started || a.id - b.id);
  if (turns.length > 120) turns.shift();
  renderTurns(true);
  return value;
}

function timing(message, style = '') {
  el.timing.className = 'timing' + (style ? ' ' + style : '');
  el.timing.replaceChildren(Object.assign(document.createElement('span'), { className: 'dot' }), message);
}

function presentAnswer(turn) {
  selectedTurn = turn.id;
  renderTurns();
  byId('answer-empty').hidden = true;
  byId('answer-result').hidden = false;
  byId('answer-question').textContent = turn.text;
  byId('answer-error').hidden = true;
  byId('answer-content').scrollTop = 0;
  draft = '';
  renderAnswer();
}

function renderAnswer() {
  const split = draft.split(/\n\s*(?:\*\*|#{1,5}\s*)?(?:CUES|Talking points)(?:\*\*)?\s*:?\s*\n/i);
  el.answer.textContent = split[0].trim().replace(/\*\*([^*]+)\*\*/g, '$1');
  const cues = (split[1] || '').split('\n').map(cue => cue.replace(/^\s*[-*•]\s*/, '').trim()).filter(Boolean).slice(0, 3);
  byId('answer-cues').hidden = !cues.length;
  byId('cue-list').replaceChildren(...cues.map(cue => Object.assign(document.createElement('li'), { textContent: cue })));
  byId('copy').disabled = !draft.trim();
}

function exampleAnswer(turn) {
  activeAnswer?.controller.abort();
  presentAnswer(turn);
  draft = turn.answer + '\n\nCUES\n' + turn.cues.map(cue => '- ' + cue).join('\n');
  byId('answer-source').textContent = turn.pack || 'Practice example';
  renderAnswer();
  timing('Example', 'complete');
}

function failAnswer(text) {
  byId('answer-error').textContent = text;
  byId('answer-error').hidden = false;
  timing(draft ? 'Interrupted · partial answer' : 'Answer unavailable');
}

function latestSpokenTurn() {
  return turns.findLast(turn => !turn.example && ['interviewer', 'microphone'].includes(turn.speaker));
}

function latestAnswerableTurn() {
  return turns.findLast(turn => turn.speaker !== 'candidate');
}

function scheduleAutoAnswer() {
  clearTimeout(autoTimer);
  const latest = latestSpokenTurn();
  if (!byId('auto-answer').checked || !status.providers.length || !latest ||
      latest.id === lastReviewedTurn || pendingRequests || speaking.size || activeAnswer) return;
  autoTimer = setTimeout(() => {
    lastReviewedTurn = latest.id;
    void answer(latest, true);
  }, Math.max(0, quietUntil - performance.now()));
}

async function answer(turn, automatic = false) {
  clearTimeout(autoTimer);
  if (turn.answer) {
    exampleAnswer(turn);
    return;
  }
  activeAnswer?.controller.abort();
  if (!automatic) lastReviewedTurn = latestSpokenTurn()?.id;
  const controller = new AbortController();
  const running = { controller, automatic, shown: !automatic };
  activeAnswer = running;
  let question = turn.text;
  let source = 'Preparing response';
  if (!automatic) {
    presentAnswer(turn);
    byId('answer-source').textContent = source;
    timing('Thinking…', 'active');
  }
  updateTranscriptStatus();
  const context = turns.filter(item => !item.example && item.id !== turn.id && (automatic || item.started <= turn.started))
    .slice(-12).map(item => ({ speaker: item.speaker, text: item.text }));
  const payload = {
    question: turn.text, history: context, prep: prepValues(),
    profile: el.profile.value, provider: el.provider.value,
    automatic, speaker: turn.speaker, previousQuestion: lastSuggestedQuestion,
  };
  let done = false;
  try {
    const response = await fetch('/api/answer', request(payload, controller.signal));
    if (!response.ok) throw new Error((await response.json()).error);
    const stream = response.body.pipeThrough(new TextDecoderStream());
    let buffer = '';
    let first = null;
    for await (const chunk of stream) {
      if (controller.signal.aborted) return;
      buffer += chunk;
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const event = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const type = event.match(/^event: (.+)/m)?.[1];
        if (!type) continue;
        const data = JSON.parse(event.match(/^data: (.+)/m)[1]);
        if (type === 'source') {
          source = data.label;
          if (running.shown) byId('answer-source').textContent = source;
        }
        if (type === 'question') question = data.text;
        if (type === 'waiting') waitingForQuestion = true;
        if (type === 'first-token') {
          if (['interviewer', 'microphone'].includes(turn.speaker)) lastSuggestedQuestion = question;
          if (!running.shown) {
            running.shown = true;
            waitingForQuestion = false;
            presentAnswer({ ...turn, text: question });
            byId('answer-source').textContent = source;
            updateTranscriptStatus();
          }
          first = (data.ms / 1000).toFixed(1);
          timing('First text ' + first + ' s · writing…', 'active');
        }
        if (type === 'delta') {
          draft += data.text;
          renderAnswer();
        }
        if (type === 'fallback' && running.shown) timing('Switching to ' + data.label + '…', 'active');
        if (type === 'failure') throw new Error(data.error);
        if (type === 'done') {
          done = true;
          if (running.shown) {
            timing((first !== null ? 'First text ' + first + ' s · ' : '') + 'Complete ' + (data.ms / 1000).toFixed(1) + ' s', 'complete');
          }
        }
      }
    }
    if (!done && !controller.signal.aborted) throw new Error('The answer stream closed early. Select the question to retry.');
  } catch (error) {
    if (!controller.signal.aborted) {
      if (running.shown) failAnswer(error.message);
      else showNotice('Automatic answer: ' + error.message);
    }
  } finally {
    if (activeAnswer === running) {
      activeAnswer = undefined;
      updateTranscriptStatus();
      scheduleAutoAnswer();
    }
  }
}

function updateTranscriptStatus() {
  byId('transcript-status').textContent = pendingRequests ? 'Transcribing speech…' :
    demoMode ? 'Practice conversation' :
      activeAnswer?.automatic && !activeAnswer.shown ? 'Reading the latest turn…' :
      speechSession && waitingForQuestion ? 'Waiting for a complete question' :
      speechSession && byId('auto-answer').checked && !status.providers.length ? 'Listening · answer provider offline' :
      speechSession ? 'Listening' :
      turns.length ? 'Session paused' : 'Waiting for audio';
}

function handleSpeech(speaker, active, captureEpoch) {
  if (captureEpoch !== epoch || speaker === 'candidate') return;
  if (active) {
    speaking.add(speaker);
    waitingForQuestion = false;
    if (activeAnswer?.automatic && !activeAnswer.shown) activeAnswer.controller.abort();
  } else {
    speaking.delete(speaker);
    quietUntil = performance.now() + 650;
  }
  updateTranscriptStatus();
  scheduleAutoAnswer();
}

function handleAudio({ wav, started, continuing, speaker }, captureEpoch) {
  pendingRequests++;
  updateTranscriptStatus();
  scheduleAutoAnswer();
  audioQueue[speaker] = (audioQueue[speaker] || Promise.resolve()).then(async () => {
    try {
      if (captureEpoch !== epoch) return;
      const { text } = wav ? await call('/api/transcribe', {
        method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav,
      }) : { text: '' };
      if (captureEpoch !== epoch) return;
      const gathered = [pendingAudio.get(speaker), text].filter(Boolean).join(' ');
      if (continuing) {
        pendingAudio.set(speaker, gathered);
        return;
      }
      pendingAudio.delete(speaker);
      if (!gathered) return;
      addTurn({ text: gathered, started, speaker });
    } catch (error) {
      if (captureEpoch === epoch) {
        pendingAudio.delete(speaker);
        showNotice(error.message);
      }
    } finally {
      if (captureEpoch === epoch) {
        pendingRequests--;
        updateTranscriptStatus();
        scheduleAutoAnswer();
      }
    }
  });
}

function setListening(on) {
  el.capture.querySelector('span').textContent = on ? 'Stop listening' : 'Start listening';
  el.capture.querySelector('use').setAttribute('href', on ? '#stop-icon' : '#live-icon');
  document.querySelector('.toolbar').classList.toggle('listening', on);
  byId('session-state').textContent = on ? 'Listening now' : 'Ready to start';
  el.source.disabled = on;
  updateTranscriptStatus();
}

function stopListening(message) {
  speechSession?.stop();
  speechSession = undefined;
  setListening(false);
  scheduleAutoAnswer();
  if (message) showNotice(message);
}

function resetSession() {
  epoch++;
  clearTimeout(autoTimer);
  activeAnswer?.controller.abort();
  activeAnswer = undefined;
  speechSession?.stop({ flush: false });
  speechSession = undefined;
  pendingAudio.clear();
  pendingRequests = 0;
  speaking.clear();
  quietUntil = 0;
  lastReviewedTurn = undefined;
  lastSuggestedQuestion = '';
  waitingForQuestion = false;
  audioQueue = {};
  demoMode = false;
  draft = '';
  turns = [];
  selectedTurn = undefined;
  startedAt = performance.now();
  byId('answer-empty').hidden = false;
  byId('answer-result').hidden = true;
  byId('answer-source').textContent = 'Speak in your own words';
  showNotice();
  setListening(false);
  timing('Ready');
  renderTurns();
  renderAnswer();
}

el.capture.addEventListener('click', async () => {
  if (speechSession) {
    stopListening();
    return;
  }
  if (!status.audio.ready) {
    void refreshStatus();
    showNotice('The speech worker is offline. Start it, then try again. You can type a question meanwhile.');
    return;
  }
  if (demoMode) resetSession();
  else showNotice();
  if (!turns.length) startedAt = performance.now();
  const run = epoch;
  el.capture.disabled = true;
  try {
    const ready = await captureAudio(el.source.value, turn => handleAudio(turn, run), () => {
      stopListening('The audio source stopped. Select it again to resume listening.');
    }, (speaker, active) => handleSpeech(speaker, active, run));
    if (run !== epoch) ready.stop({ flush: false });
    else {
      speechSession = ready;
      setListening(true);
    }
  } catch (error) {
    if (run === epoch) {
      showNotice(error.name === 'NotAllowedError' ? 'Audio access was canceled or denied. You can try again.' : error.message);
    }
  } finally {
    el.capture.disabled = false;
  }
});

byId('manual').addEventListener('submit', event => {
  event.preventDefault();
  const text = el.question.value.trim();
  if (!text) return;
  el.question.value = '';
  void answer(addTurn({ text, started: performance.now(), speaker: 'manual' }));
});

el.question.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    byId('manual').requestSubmit();
  }
});

el.turns.addEventListener('click', event => {
  const button = event.target.closest('button[data-turn]');
  const turn = turns.find(item => item.id === Number(button?.dataset.turn));
  if (turn) void answer(turn);
});

function loadPractice(entries, pack) {
  resetSession();
  demoMode = true;
  turns = entries.map((item, index) => ({
    speaker: 'interviewer', ...item, pack, id: ++serial, example: true, started: startedAt + index,
  }));
  updateTranscriptStatus();
  exampleAnswer(pack ? turns[0] : turns.at(-1));
}

byId('practice').addEventListener('click', () => loadPractice(practice));
byId('practice-chalo').addEventListener('click', () => loadPractice(chaloPractice, 'Chalo practice'));

byId('clear').addEventListener('click', resetSession);
byId('answer-latest').addEventListener('click', () => {
  const turn = latestAnswerableTurn();
  if (turn) void answer(turn);
});
byId('focus').addEventListener('click', () => setFocus(!document.body.classList.contains('focus')));
byId('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(draft);
    const copy = byId('copy');
    const text = copy.lastChild;
    text.textContent = 'Copied';
    setTimeout(() => { text.textContent = 'Copy'; }, 1400);
  } catch {
    showNotice('Clipboard access is unavailable. Select the answer text to copy it.');
  }
});

byId('prep-form').addEventListener('submit', event => {
  event.preventDefault();
  const remember = byId('remember').checked;
  const stored = writeLocal('cuepoint-prep', remember ? prepValues() : null);
  byId('prep-notice').textContent = !stored ? 'Prep is ready for this tab. Browser storage is unavailable.' :
    remember ? 'Prep saved on this device.' : 'Prep is ready for this tab.';
});

byId('prep-import').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  const notice = byId('prep-notice');
  try {
    if (file.size > 30000) throw new Error('Choose a prep file under 30 KB.');
    const text = await file.text();
    const imported = file.name.toLowerCase().endsWith('.json') ? JSON.parse(text) : { resume: text };
    if (!imported || !prepFields.some(field => typeof imported[field] === 'string')) {
      throw new Error('Choose a Cuepoint prep JSON file or résumé text file.');
    }
    fillPrep(imported);
    notice.textContent = 'Prep loaded for this tab.';
  } catch (error) { notice.textContent = error.message; }
  event.target.value = '';
});

byId('prepare').addEventListener('click', async () => {
  const button = byId('prepare');
  const notice = byId('connection-status');
  button.disabled = true;
  try {
    notice.textContent = 'Checking…';
    const result = await call('/api/prepare', request({ provider: el.provider.value }));
    notice.textContent = result.checked ? 'Provider reachable.' : 'Codex selected. Its sign-in is checked when you request an answer.';
  } catch (error) {
    notice.textContent = error.message;
  } finally { button.disabled = false; }
});

byId('warm-context').addEventListener('click', async () => {
  const button = byId('warm-context');
  const notice = byId('prep-notice');
  button.disabled = true;
  try {
    notice.textContent = 'Warming the selected model…';
    await call('/api/prepare', request({ provider: el.provider.value, profile: el.profile.value, prep: prepValues(), warmContext: true }));
    notice.textContent = 'Model warmed for the current prep and answer profile.';
  } catch (error) {
    notice.textContent = error.message;
  } finally { button.disabled = false; }
});

byId('check-worker').addEventListener('click', refreshStatus);
byId('privacy-test').addEventListener('click', () => {
  const marker = byId('privacy-marker');
  marker.hidden = !marker.hidden;
  byId('privacy-test').textContent = marker.hidden ? 'Show test marker' : 'Hide test marker';
  byId('privacy-test').setAttribute('aria-pressed', String(!marker.hidden));
});
el.provider.addEventListener('change', () => { prefs.provider = el.provider.value; updateProfile(); saveOptions(); });
el.source.addEventListener('change', saveOptions);
el.profile.addEventListener('change', saveOptions);
byId('auto-answer').addEventListener('change', () => {
  saveOptions();
  if (!byId('auto-answer').checked && activeAnswer?.automatic && !activeAnswer.shown) {
    activeAnswer.controller.abort();
  }
  scheduleAutoAnswer();
  updateTranscriptStatus();
});
window.addEventListener('hashchange', changePage);
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && document.body.classList.contains('focus')) setFocus(false);
  if (event.altKey && event.shiftKey && event.code === 'KeyA' && !byId('live').hidden) {
    event.preventDefault();
    const turn = latestAnswerableTurn();
    if (turn) void answer(turn);
  }
});

if (desktop) {
  byId('desktop-shortcut').hidden = false;
  if (desktop.platform === 'win32') {
    byId('privacy-title').textContent = 'Stealth Mode';
    byId('privacy-badge').textContent = 'Stealth Mode';
    byId('privacy-status').textContent = 'Windows capture exclusion';
    byId('privacy-info').textContent = 'Cuepoint checks Windows capture exclusion before revealing this window. Test what an attendee sees in your meeting app.';
  }
}

changePage();
renderTurns();
void refreshStatus();
