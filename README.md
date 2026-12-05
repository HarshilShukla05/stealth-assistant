# Cuepoint

Cuepoint is a personal interview workspace. It transcribes the audio you select, detects questions in the transcript, and displays a short answer you can say aloud. The assistant uses your preparation and the most recent turns as context. It keeps the session transcript in memory.

## Run on your computer

Install Node.js 22 or newer. Clone the repository once and start Cuepoint:

```sh
git clone https://github.com/HarshilShukla05/stealth-assistant.git
cd stealth-assistant
npm start
```

Open **http://127.0.0.1:4310** in desktop Chrome or Edge. **Load practice example** works immediately. For live answers, connect one answer provider. For live speech, also start a transcription worker. Typing questions works while the speech worker is offline.

To update an existing checkout, stop the app and the worker and run `git pull --ff-only` from the repository. Start both processes again. Keep using the same private `.env` file and Python environment.

### Connect an answer provider

Copy `.env.example` to `.env` and enable one of the following. Restart Cuepoint after editing the file.

| Provider | Configuration |
| --- | --- |
| OpenAI | Set `OPENAI_API_KEY` in your private `.env` or host environment. The **Astra · High** profile requests `gpt-6.2-astra`, high reasoning, and Fast mode. **Sol · Quick** requests `gpt-6.2-sol` with low reasoning. If enabled for your project, set `OPENAI_SERVICE_TIER=ultrafast` for Ultrafast. OpenAI API usage is metered. |
| Codex | Install the official Codex CLI on the Cuepoint host, run `codex login`, and set `CUEPOINT_CODEX=1`. Codex chooses a model available to your account. **Quick · Low reasoning** requests lower reasoning effort. Cuepoint uses a fresh, read-only CLI turn and shows its final output when it arrives. |
| Ollama | Start Ollama and run `ollama pull qwen3:8b`. Set `OLLAMA_URL=http://127.0.0.1:11434` and `OLLAMA_MODEL=qwen3:8b`. Select Ollama in Settings to keep answer generation on that host. If a primary provider fails before sending any text, Cuepoint can switch to the configured Ollama model. |

**Settings → Check connection** checks the selected provider. **Interview prep → Warm context** explicitly runs a short request with your current preparation to warm the OpenAI prompt prefix or Ollama model. OpenAI cache hits depend on the model, eligible prefix length, and request routing. Warming does not guarantee a particular latency. Cuepoint shows the first-text time and completion time for each streamed answer.

[Supported OpenAI models and pricing](https://developers.openai.com/api/docs/models/gpt-6.2-astra) · [Ultrafast availability](https://developers.openai.com/api/docs/guides/ultrafast-mode) · [Codex authentication](https://developers.openai.com/codex/auth) · [Ollama API](https://docs.ollama.com/api/introduction)

### Start transcription

Install Python 3.10–3.12. Use `python` if your system uses that command in place of `python3`.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r transcription/requirements.txt
.venv/bin/python transcription/worker.py --device auto
```

On Windows, use `.venv\Scripts\python.exe` in place of `.venv/bin/python`. The default speech model is Whisper Base on CPU and Whisper Large v3 Turbo on NVIDIA CUDA. First start downloads the model. For an NVIDIA host with CUDA 12 and cuDNN 9 set up, use `--device cuda --model large-v3-turbo`. Add `--language en` when you know every call will be in English. Leave language detection on for multilingual interviews. [faster-whisper setup](https://github.com/SYSTRAN/faster-whisper#gpu)

For a lighter English CPU option, install `transcription/requirements-onnx.txt` in the same Python environment. Extract the official [Sherpa ONNX Whisper Tiny English model](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-whisper-tiny.en.tar.bz2), then launch:

```sh
.venv/bin/python transcription/worker.py --engine onnx --device cpu --model /path/to/sherpa-onnx-whisper-tiny.en
```

### Use it during an interview

1. In **Interview prep**, paste your résumé, role, job description, and examples. **Import prep** accepts a Cuepoint JSON file or a plain-text résumé. **Keep prep on this device** stores it only in the browser profile. Your interview transcript is held in memory and **Clear** discards it.
2. In **Live interview**, choose **Meeting audio** and pick the meeting tab with **Also share tab audio** enabled. You can select **Meeting audio + mic** to include your own answers in context. **Microphone** works for a single microphone input.
3. Leave **Auto-answer questions** on to let your selected model assess recent transcript entries after speech pauses. The model can wait for more context or answer in the same request. You can also select a transcript entry, type a question, or click **Answer latest**. In the workspace, **Alt + Shift + A** also answers the latest entry. **Focus view** shows just the answer panel.
4. When presenting, share the specific meeting window or tab. For full-display shares, place the panel on a separate display. Only audio is sent from the browser to the speech worker. A cloud answer provider receives the question, recent transcript, and the prep you entered.

Chrome shows a local **Sharing this tab to …** bar when Cuepoint captures the Meet tab. This is separate from presenting to the call. If you present your entire display, attendees may see browser controls. Use Meet’s tab-sharing option when you want to present only a page.

### Desktop privacy and compact controls

Run `npm ci` and then `npm run desktop`. The launcher starts its own loopback server on port 4312. On Windows it requests OS-level capture exclusion and can capture system playback audio after confirmation. Verify full-display sharing from a second attendee’s view on your meeting client. On macOS and Linux, share a selected window or tab or keep the assistant on a separate display. Use Chrome or Edge if native Meeting audio capture is unavailable. **Alt + Shift + H** hides or shows the desktop window. **Focus view** makes the desktop panel compact and keeps it on top.

### Run the worker and Codex on a GPU VM

Run the same Node server, speech worker, and, if selected, official Codex CLI on the VM. Keep both ports bound to loopback. With a web browser on your own computer, forward the Node port over SSH:

```sh
ssh -N -L 4310:127.0.0.1:4310 your-user@your-vm
```

Open **http://127.0.0.1:4310** on your computer. The browser captures audio on your computer, and the VM handles transcription. A GPU accelerates local transcription or a local answer model. The Codex CLI and GPT‑6.2 still send model requests to OpenAI.

To keep the Node app on your computer while offloading just speech, forward port 4311 over SSH instead. Alternatively, configure `TRANSCRIPTION_URL` and a matching `TRANSCRIPTION_TOKEN` on both ends over a private network. Keep the speech worker off the public internet.

## Verification

Run `npm test` for request validation, voice activity handling, provider streaming, and fallback tests. With the speech dependencies installed, run `.venv/bin/python -m unittest discover -s test -p test_transcription.py` to check the Faster-Whisper audio input. To check a new installation, try a sample question with the worker and your selected answer provider, then join a test call to verify audio source selection and what the recipient can see during sharing.

## Chalo interview practice and technical writing

Select **Practice Chalo questions** for Kotlin problem solving and Android design examples. These practice answers run without an AI provider. The optional personal prep file adds the Chalo role and résumé facts to live answers.

Cuepoint's engineering prompt begins with the simplest mechanism, constraint, or invariant. It uses DDIA concepts where they explain a design choice. Its English answers use plain verbs, short active sentences, and consistent terminology. The repository includes the [ASD-STE100 writing skill](https://github.com/danyuchn/asd-ste100-skill) and its license in `.agents/skills/asd-ste100`.

### Screen-share acceptance test

The Windows launcher creates the window hidden. It checks the Windows capture affinity before the first reveal and every shortcut reveal. If Windows does not report exclusion, the launcher keeps the panel hidden. Focus view resizes the same window without an animation.

To verify what an actual attendee sees, open **Settings → Screen sharing → Show test marker**. First record a short baseline where a receiver can deliberately see the marker, such as sharing the browser window during a test call. Then take a second recording on the receiver while sharing the full display from the protected Windows app. Reveal and hide Cuepoint repeatedly. Include session start, focus changes, minimize and restore, and a switch between full-display and window sharing.

```sh
python tools/check_capture.py baseline.mp4 --expect-visible
python tools/check_capture.py receiver.mp4
```

The checker scans each decoded frame for the color pattern. Keep the marker fully visible on the sender during the protected test. Use the first recording to validate detection at the same share dimensions and recording settings. Test on the same Windows build and meeting app you plan to use. A recording checks the frames that reach the receiver at the recording rate.
