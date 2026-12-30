# LLM Thing

Pebble watchapp that sends dictated prompts through the phone to an
OpenAI-compatible API and displays responses on the watch. Phone-side tools
support geolocation, Pebble Timeline, Pebble Health, read-only Pebble plugin
sources, and remote MCP servers.

## Requirements

- Pebble SDK 4.44 or newer, `pebble` 5.1.0 or newer, and a current Pebble
  mobile app with bundled `configPage` and PKJS `configmessage` support
- Node.js `^20.19.0`, `^22.13.0`, or `>=24.0.0` for building settings and running tests
- A host C compiler such as Clang or GCC for watch-core unit tests

Install the test dependency once with:

```sh
npm install
```

## Build And Install

```sh
pebble build
pebble install --cloudpebble
```

Other install targets:

```sh
pebble install --emulator emery
pebble install --emulator emery --logs
pebble install --phone <ip>
```

`pebble build` compiles every target listed in `package.json`: `basalt`,
`chalk`, `diorite`, `emery`, `flint`, and `gabbro`.

## Tests

Run JavaScript, contract, DOM, and host-C unit tests:

```sh
npm test
```

Run individual suites:

```sh
npm run test:js
npm run test:c
npm run test:coverage
```

The built-bundle smoke test must run after `pebble build`:

```sh
pebble build
npm run test:bundle
```

Tests never use live API credentials, MCP servers, geolocation, Timeline, or
health data. JavaScript tests use deterministic fakes. C tests compile
`src/c/llm_core.c` on the host with warnings as errors and UndefinedBehavior
Sanitizer.

GitHub Actions and Forgejo Actions both run `npm test` and the tracked
built-bundle smoke test on each push and pull request. Known regressions should
be recorded as `test.todo` cases until fixed; the current suite has no TODO
cases.

## Settings

The settings page ships inside the PBW. It talks directly to PebbleKit JS
on your phone. Update the Pebble mobile app if the page won't open. There
is no hosted page or fallback to the old URL-based settings flow.

Open **Providers** to set up a connection, then choose **Model**. Tap a
section to expand it. Closing a section keeps your edits. Tap **Save Settings**
to apply them.

Updates reuse the phone's saved settings. If the main record is missing
or unreadable JSON, the app checks for the old Clay form on the same phone.
It keeps that copy until you save successfully. Clearing the app's phone
storage can remove both copies. Backups omit credentials.

- **Conversation**: edit the system prompt, show thinking and token counts, or manage chat history.
- **Watch**: change text size, colors, scrolling, alerts and Quick Launch.
- **Tools & memory**: choose built-in tools, manage memories, connect plugins and add MCP servers.
- **Advanced**: set API mode, token limits, reasoning effort, timeouts, streaming and diagnostics.
- **Backup**: export or restore settings.
- **Experimental**: configure microphone input and spoken replies. Turn on a feature to see its model and playback options.

With LLM Thing open on your watch, preview font size, colors and response
buzz before saving. The watch restores its previous appearance after 15
seconds, even if the phone disconnects. Saving during a preview applies
your settings immediately.

## Model Providers

The initial saved provider uses the OpenCode Go API base URL
(`https://opencode.ai/zen/go/v1`). Use **Providers** in settings to save
multiple named providers once. Each provider stores its endpoint URL, API key,
optional **Extra Request Headers**, and a comma-separated model list. Tap
**Refresh Models** on a provider to fetch its model list using that provider's
key and headers. The phone makes requests while the page stays open. Testing
a connection or refreshing a list does not save the draft. A successful
model list request does not guarantee that a model can answer chat requests.
Use **Add header** for any name and value; remove rows to stop sending them.
Headers do not use provider presets.

Saved keys, tokens and header values appear as empty fields with a saved
value hint. Leave them untouched to keep them. Enter replacements when
changing a provider's origin or an MCP server's URL. **Test MCP** checks
the connection and lists allowed tools without running them. **Refresh
Plugins** updates the local catalogue without saving.

Choose a model from any saved provider under **Model** for normal requests.
**Experimental** settings are off by default: normal dictation and the selected
model work without audio. Under **Experimental**, enable **Direct
Audio** and optionally choose a different saved provider and model for
recordings. Legacy single-provider settings migrate automatically when settings
are opened. API Mode controls request shape:

- `Auto` infers the protocol from the configured endpoint suffix:
  `/responses` uses Responses, `/chat/completions` uses Chat Completions, and
  `/messages` uses Messages. For versioned base URLs such as
  `https://opencode.ai/zen/go/v1`, Auto appends `/chat/completions`.
  An explicit mode appends its corresponding path to a versioned base.
  Other custom paths default to Responses and are never
  rewritten to a guessed endpoint.
- `Responses`, `Chat Completions`, and `Messages` pin one request format for
  compatible providers and disable auto rotation.
- `Messages` sends the Anthropic Messages body (`system`, `messages`,
  `max_tokens`, Anthropic-shaped tools) authenticated with `x-api-key` and an
  `anthropic-version` header; it expects a compatible `/v1/messages`-style
  endpoint.
- In `Auto`, explicit evidence of an unsupported endpoint can trigger a switch
  between the three known paths. The phone remembers a validated route for
  that provider and model. Tool calls and results use the same protocol
  throughout the turn. HTTP 500 retries the original endpoint once.
- `Max Output Tokens` sends the provider-specific output limit when nonzero.
- `Reasoning Effort` sends a Responses reasoning-effort hint. Thinking display
  remains controlled separately.
- Web Fetch exposes phone-side `web_fetch` for bounded HTTP(S) page reading.
  It returns normalized Markdown by character offset and limit.
  The phone checks literal destinations and rejects unsafe final URLs when
  XHR reports them. XHR may follow redirects before the app can inspect them
  and does not expose resolved IP addresses. This is not network isolation.
- Sleep exposes phone-side `sleep` for bounded waits of up to 60 seconds per
  call, useful when a task needs time to finish before the next tool call.

**Stream Responses** is experimental and off by default. It can send plain
text to the watch during generation on tool-free Chat Completions and Responses requests with
Show Thinking disabled. Other requests use buffered HTTP. The phone checks
for incremental XHR support, skips reasoning events and waits for the final
response when markup appears. It resumes delivery from the acknowledged
prefix when possible. A rejected stream option or incomplete stream can
cause one additional buffered model request.

The phone retries network errors, timeouts, HTTP 408, HTTP 429, and HTTP 5xx
once. `Retry-After` accepts seconds or an HTTP date, capped at five seconds.
Ordinary HTTP 4xx errors end the request. A specific rejection of native
function tools enables text fallback for five minutes for that endpoint,
API mode and model. An unrelated bad request leaves tool support unchanged.

The phone can ask for one more answer when a model returns only reasoning,
no text, or a partial answer at its output limit. This recovery request has
no tools. If generation still falls short, check the output limit and the
model's reasoning settings.

Official OpenAI Responses requests use `store: false`. Reasoning requests also
request encrypted reasoning content so tool-loop replay remains stateless.
Compatible third-party endpoints do not receive these OpenAI-specific fields.

Provider credentials, headers and model lists stay on the phone. Neither they
nor legacy header fields are included in settings backups or watch settings.
The automatic OpenCode session header remains separate.

### Context and smaller models

The phone budgets the system prompt, conversation, tool schemas and results
together and reserves space for generation. It estimates token counts from
text length. Actual counts vary by language and tokenizer. A model's reported
context length takes precedence over the default estimate.

| Model compatibility | When the model reports no context length | Text estimate |
| --- | ---: | --- |
| Auto | 8,192 tokens | 3 characters per token for unknown or small windows, 4 above 4,096 tokens |
| Compact | 8,192 tokens | 3 characters per token |
| Standard | 8,192 tokens | 4 characters per token |

Auto and Compact use the same budget when the context length is unknown.
For reported windows above 4,096 tokens, Compact allows less history than Auto.

The phone drops oldest turns first, keeping the current question together
with its tool calls and results. This affects outgoing requests only. If the
question and enabled tools alone exceed the budget, disable unnecessary
tools or reduce **Max Output Tokens**. A smaller tool catalogue also gives
the model fewer choices on each round.

Saving a different main provider starts a fresh conversation. Saved chats
remain available. Opening a saved chat explicitly restores its context for
the selected provider. Turning off **Preserve Chats** stops saving new turns;
the current conversation can still use them until you start a new chat.

Chat history is limited by message count, per-message length, and a 12,000
character total. Tool output is also capped per result and across each request.
Structured tool results remain valid JSON when capped; plain-text results may be
truncated with a marker.

New saved chats preserve the same 3,000-character-per-message content as live
history. Up to 20 whole chats fit within a 256 KiB serialized UTF-8 storage
budget. A failed write leaves the previous archive intact. The phone caches
list summaries until the archive changes. Content truncated in earlier saves
cannot be recovered.

Memory search and the Timeline pin list return `{items, hasMore, nextCursor}`
pages. Memory search defaults to four items, and Timeline listing defaults to
five; callers may request larger bounded pages. Pass `nextCursor` unchanged on
the next call, keeping memory query unchanged. Cursors expire after 30 minutes
and are rejected when their query or underlying dataset changes. Each serialized
page stays within 6,000 characters. Legacy Timeline titles and times over field
limits are explicitly shortened with `titleTruncated` or `timeTruncated`.

## Tools And MCP

**Code Mode (experimental)** is off by default. Open **Built-in Tools**, enable
**Code Mode**, leave **Max Tool Calls** above zero, and save. On supported phones
the model gets an `execute` tool. Scripts run locally in a Psychoscript worker.
They can search enabled tool schemas with `search("term", offset)` and call
`await tools["exact_name"]({...})` sequentially. Only the returned value or
error goes back to the model. If worker startup fails, ordinary tools remain
available for that request.

Each script uses at least one tool slot. Two calls in one script use two slots.
Existing per-server limits, input validation and watch approvals still apply.
Scripts have a 4,000-character source limit, 250 ms of interpreter time and
6,000 bytes of output. BACK stops the worker but cannot undo completed actions.

The generated worker in `src/pkjs/code_worker.json` includes dependency licenses.
After editing `scripts/code-worker.mjs` or updating Psychoscript, run
`npm run build:worker` with Node 24 or later, then `pebble build`.

Enabled phone tools execute automatically without confirmation prompts, except
plugin actions configured to ask first.
Web Fetch, Geolocation, Timeline, Health, Sleep, Pebble Memory, and each MCP
server remain disabled until enabled in settings. Plugin sources and actions
are independently opt-in. Sources are selected by plugin UUID, category, and
item. Actions are selected by plugin UUID and action name. Use each MCP server's
allowed-tool list and per-request call limit to constrain automatic execution.

In native mode the phone accepts structured calls only. Text fallback
requires a complete JSON object containing `tool_calls`. Examples embedded
in prose cannot invoke tools. Incomplete generations cannot authorize
actions. Keep confirmation enabled for plugin actions that change data.

Within a model tool batch, up to two independent reads can run together.
This includes `web_fetch` and MCP tools explicitly listed in **Independent
Read-Only Tools** on their server. Enter comma-separated original tool names
in `readOnlyTools`. This does not grant access or override call limits.
Only list tools that never change data and can run independently. Other
calls run serially and block later reads. Results retain model call order.

### Pebble plugins

The **Plugins** dropdown shows one entry per installed plugin UUID, initially
collapsed. Expand an entry to see its read-only sources first, followed by its
actions. A 2px gray line separates plugins; when an entry has both, a 1px gray
divider separates sources from actions. Source-only and action-only plugins
still appear as one entry. Each plugin heading shows gray selected/total counts
for sources and actions, reflecting current selections. Totals include listed
entries plus saved unavailable choices, which remain visible and removable when
expanded. Plugin metadata enumeration does not read personal data. Sources and
actions have separate opt-ins, are off by default, and each has a limit of 16.
Enabled reads and actions count toward the existing global `MaxToolCalls` limit.

To use a source, install and configure its plugin in the latest Pebble mobile
app, reopen LLM Thing settings, select the source, save, then ask a relevant
question. Reads use one-shot, short-lived subscriptions with a 15-second timeout.
Results are bounded to 6,000 characters of JSON scalar or series data, with
per-source instance/property filters and paged instance offset/limit. Bitmap
payloads are not returned. Data read from a plugin is sent to the configured LLM
provider as tool output. If access needs permission, approve it in the Pebble
app and retry. A missing plugin never silently falls back to another source.
On an older phone without the plugin API, settings show unsupported status and
retain saved selections.

Actions execute serially. By default, an enabled action executes automatically,
preserving existing behavior. Turn on its **Ask first** switch to require watch
approval before each native call. The switch appears only for enabled actions.
The watch displays plugin, action, and arguments as key: value lines. Press
SELECT to confirm, BACK to deny, and UP or DOWN to scroll when details
overflow. Approval requests expire after 60 seconds; denial, cancellation,
timeout, or transport failure means the action is not run.
Denied actions cannot be requested again during the same model request.

The watch approval inbox is limited to 1,024 bytes. The full approval detail is
limited to 600 UTF-8 bytes. Oversized arguments are not partially shown or
approved; the tool returns an error asking for a shorter request. Only after
approval does the native action's 30-second deadline begin.

Each call pins `Pebble.invokeAction` to the selected plugin UUID and exact action
name. It never falls back to another plugin or action. Plugin actions can change
external state or send data outside the phone. Arguments and results are sent to
the configured model provider. Pebble may require OS permission approval or
plugin authentication in the Pebble app or plugin setup.

After an action starts, cancellation cannot undo its side effects. A native
timeout or rejection may have an unknown outcome, so the action is blocked for
the rest of the current request to prevent duplicate execution. The existing
Retry flow after tool execution requests a final answer only; it does not repeat
actions. There is no automatic retry.

Unsupported or unsafe action JSON Schemas are omitted with a visible warning.
Common Hue and Todoist action schemas are supported.

Pebble's plugin guide: <https://developer.repebble.com/guides/plugins/preview/>

MCP uses Streamable HTTP and protocol version `2025-06-18`. The client supports
JSON and multi-event SSE responses, session IDs, negotiated capabilities,
paginated tool discovery, structured tool errors, bounded schemas/results, and
one reinitialization after an expired-session HTTP 404. Each server's successful
session and sanitized tool definitions are cached independently in memory for five
minutes, with bounded cache and pending-discovery sizes. Cache identity includes
server URL, credentials, custom headers, label, allowed tools, and call limit;
changing those settings starts a fresh discovery. The app warms enabled MCP
servers after startup and settings saves, and overlapping warmup and foreground
discovery share pending work. Phone settings below MCP servers include a global
**MCP Discovery Timeout (ms)**, defaulting to 3000 and bounded from 1000 to
30000. This timeout is shared across discovery for each foreground request; it
does not change background warmup or tool-execution deadlines. When it expires,
built-in tools and available servers proceed, while watch progress identifies
unavailable server labels. Warmup may finish for later requests. A successful
server with no tools is not a failure, and a failed server does not discard
successful results from other servers. Remote servers require HTTPS; HTTP is
accepted only for localhost development.

MCP text blocks are joined with blank lines. Text-only results stay plain text;
structured-only results stay JSON. Mixed results use a bounded JSON envelope
with `mcpResult: true`, `text`, and `structuredContent`, so both are available to
every model provider. Embedded resource text is included; image, audio, resource
references, and unknown blocks receive explicit summaries without copying binary
payloads. Each result is capped at 6,000 characters and all results share a
12,000-character model-context budget. When a mixed result exceeds its available
space, fitting structured content is kept before text is shortened; oversized
structured content becomes an explicit omission object. MCP `isError` results
remain tool errors.

Timeline pins are validated against Pebble's supported range of at most two
days in the past and one year in the future. When available, the app uses
`Pebble.insertTimelinePin(pin)` and `Pebble.deleteTimelinePin(id)` directly,
without a Timeline token or HTTP request. Pins belong to the originating phone,
which syncs them to its paired watch. The methods return no delivery
acknowledgement, so tool results report that the local call completed without
claiming that the pin reached the watch. If the matching direct method is
unavailable, the app falls back to the Timeline HTTP API; those idempotent
requests retry once after transient network, timeout, HTTP 408, HTTP 429, or
HTTP 5xx failures.

Local pins support reminders, but ignore `createNotification`,
`updateNotification`, `actions`, `primaryColor`, `secondaryColor`, and
`backgroundColor`. Successful LLM-created pins are persisted phone-side (up to
64). Use `pebble_timeline_create_pin` or `pebble_timeline_create_reminder` only
to create new pins; both generate ids and reject supplied ids. To edit an
existing app-created pin, call `pebble_timeline_list_pins`, then pass a listed
id to `pebble_timeline_edit_pin`. Edits change only supplied fields and preserve
all other stored fields; the API receives the complete updated pin under its
existing id.

`pebble_timeline_create_reminder` creates a scheduled Pebble Timeline reminder
notification attached to a pin; it does not create an OS/system alarm. Supply
`reminderTime` for an exact notification time, `remindMinutesBefore` for relative
timing, or neither to use the pin's `time`. Local pin acceptance has no watch
delivery acknowledgement, so it does not confirm that a reminder notification
was delivered.

For edits, empty strings clear supported optional text fields such as `subtitle`
and `body`; `locationName` is required for weather pins. Empty strings cannot
clear integer or enum fields. Empty icon strings reset icons to defaults; an
empty reminder title resets to the pin title. To remove scheduled reminders,
set `clearReminder: true`; do not combine it with `reminderTime` or
`remindMinutesBefore`. Either reminder mode replaces the other (`0` means pin
time). `clearReminder: false` does not restore a removed reminder; supply a
reminder mode to add one again.

## Request Controls And Recovery

While a request runs, the watch shows `Finding tools`, `Running <tool>`, or
`Writing reply`, along with compact tool history. Visible tool arguments appear
as `key: value` lines above the elapsed timer. Press **BACK** to cancel.
**SELECT** is ignored while work is active, except at an approval prompt. After
an eligible error, the watch shows `SELECT retry`.
Errors appear under a labeled **Error** heading. Cancellation stops remaining
work but cannot undo a side effect already completed by a phone-side tool.

Retry reuses the failed prompt and existing conversation history. Setup errors
can be retried after correcting phone settings. If a model request fails before
any tool runs, retry starts the model request again. If a failure happens after
tool execution begins, retry sends recorded bounded tool results to the model
for a final answer only; it does not execute tools again or expose further tools.
When the tool-call cap is reached, the final model request can use recorded
results but receives no further tools. A failed watch delivery retries the
already prepared response without another model or tool request. Retry capsules
are capped at 64 KiB, 4,096 nodes, and 32 levels; retry
is disabled when complete recovery data cannot fit. Canceled requests and stale
retry actions are rejected.

## Watch Transport

Phone responses are limited to 6,000 characters or fewer at larger font sizes.
With **Show Thinking** enabled, the phone shortens reasoning first to make
room for the answer. Formatted text has a separate 7,500-byte budget before style closers and
the truncation notice, leaving room for the prompt. Chunks contain at most
400 UTF-8 bytes without splitting surrogate pairs. The phone waits up to five
seconds for each AppMessage acknowledgement and makes up to three attempts.
Response chunks carry sequence indexes so the watch ignores
duplicates caused by retries, and transfer failures terminate the request with
an error instead of leaving progress active. The watch debounces full text
measurement while chunks arrive and performs a final layout when the response
is complete. The first chunk appears immediately. Later chunks preserve the
scroll position. Only the latest pending progress snapshot is kept.

Saved chats use transfer IDs and packet indexes. The phone sends up to six
titles per packet. BACK cancels a load. After 15 seconds without a packet,
the watch reports failure instead of waiting indefinitely.

Enable **Performance Diagnostics** to log model and tool timings, effective
protocol, tool mode, usage reported by the provider, MCP cache hits, queue
depth, message counts and watch text measurements. If the provider omits a
token count, the log shows zero. `firstChunkAckMs` measures time to the first
watch acknowledgement. Screen rendering can take longer. With streaming, transfer time includes
generation after the first chunk.

### Comparing models

1. Check the selected provider and model. Start a new chat and pin the API
   mode supported by the server. Set **Max Tool Calls** to zero. Turn off
   streaming, thinking display and speech. Ask a short question with a
   known answer.
2. Repeat with the same prompt and a fresh chat. Change only one setting
   at a time. Try Memory alone, then Timeline alone, before enabling a
   larger catalogue. Compare input tokens and model time.
3. Switch back to Auto and check the effective protocol. If a tool was
   used, check that the next round consumed its result. Compare the finish
   reason with the truncation notice on the watch.
4. Enable streaming or speech last. Compare model time with first chunk
   acknowledgement and transfer time to locate delays.

Use synthetic prompts for comparisons. Keep logs local and remove sensitive
details before sharing them.

## Direct audio and spoken replies (experimental)

Under **Experimental**, enable **Direct Audio**, select a provider and model and grant
**Microphone** on the app's Pebble permission page. Leave the audio provider as
None and Direct Audio off to keep normal dictation and the top-level model.
Use current firmware and a companion with `mic_stream_to_phone_start` support.
Each provider has its own endpoint, key and headers.

Press SELECT, wait for **Listening**, speak, then press SELECT again to send.
BACK or a 30-second timeout discards the recording. The phone first transcribes each recording using the audio provider's
`/v1/audio/transcriptions` endpoint, then sends the WAV as base64 `input_audio`
with chat context and tool definitions. The transcript becomes the user turn in
conversation history so follow-up questions retain what was said. If
transcription is unavailable, the app still continues with `[Voice message]` as
the history placeholder. History stores the transcript (or placeholder) and the
text answer or reply transcript. The endpoint and model must support audio input
and tool calling for tools to work. A transcription-only endpoint cannot answer
these requests.

**Spoken Replies** requests `modalities: ["text", "audio"]` and WAV output
from the audio model. Modes that return inline
`choices[0].message.audio.data` play directly. For llama.cpp models such as
LFM3-Audio, where Chat Completions returns text, the app requests WAV speech
from the same provider's `/v1/audio/speech` endpoint using the returned text.
Leave **Reply voice** blank for the provider default. **Load Voices** asks
the selected model's `/props` endpoint for voice IDs. If the provider
doesn't list voices, enter an exact ID manually. For example, Zonos 3 Mini
accepts `Wyatt_en-American_M_1` and rejects `male`. Playback
supports 16-bit PCM WAV or explicit `pcm16` (24 kHz mono by default). The phone
converts up to 30 seconds to 8 kHz mono ADPCM for the watch. Playback requires
`emery` or `flint`.

**Confirm Before Playing** applies to all spoken replies. SELECT plays and
BACK skips; after 45 seconds the prompt dismisses without playing. With
confirmation off, spoken replies play automatically. BACK stops playback.
**Speaker Volume** selects the playback volume for spoken replies and Custom
Text-to-Speech: 15%, 30%, 45% (medium, the previous default), 60%, 75%, 90%, or
100%. Quiet Time and system mute apply. Direct Audio, Spoken Replies and
confirmation all default to off.

**Custom Text-to-Speech** sends final text replies through a saved provider's
`/v1/audio/speech` endpoint and plays the returned WAV on the watch speaker.
Enable it under **Experimental** and choose the provider and
model with the same selector used for the audio and transcription providers.
**Reply voice** is sent when set; blank leaves the provider default. **Confirm
Before Playing** and **Speaker Volume** apply to these replies too. **Custom
speech prompt** is
appended to the system prompt while Custom Text-to-Speech is on, for example to
ask for short replies suited to speech. Text delivery proceeds without
waiting for synthesis. Only the answer goes to the speech provider, even
when the watch displays reasoning. Speech synthesis times out after at most
30 seconds. Starting another request cancels pending synthesis.

Experimental features are mutually exclusive where they would conflict:

- **Direct Audio** and **Custom Transcription** are exclusive recording modes.
- **Direct Audio** and **Custom Text-to-Speech** are exclusive.
- **Spoken Replies** requires Direct Audio and is exclusive with Custom Text-to-Speech.
- **Custom Transcription** and **Custom Text-to-Speech** can be combined for a
  full voice loop using the top-level text model.
- Custom Text-to-Speech can also speak replies while normal dictation is used.

With all experimental toggles off and no audio/transcription/speech provider
selected, normal dictation, text replies, and the top-level model work as
before.

**Custom Transcription** replaces Pebble dictation with a recording sent to a
saved provider and model. Enable it under **Experimental** and
choose the provider/model with the same selector used for the audio provider.
When Direct Audio is off, SELECT records from the watch microphone, the phone
uploads WAV to that provider's `/v1/audio/transcriptions` endpoint, and the
resulting transcript is sent as a normal text prompt to the top-level model.
Microphone permission and current firmware are required. Direct Audio takes
precedence if both are enabled. If transcription is unavailable or empty, the
watch shows an error and does not call the top-level model. With Custom
Transcription and Direct Audio off, normal Pebble dictation is unchanged.

## Response Sound

Enable **Response Sound** under **Watch Display** in the app's settings to play
Herdr's completion sound when a successful response finishes. The toggle is
off by default and is saved on both the phone and watch. Playback respects
Quiet Time and system speaker mute, and stops when dictation starts or the app
closes. Duplicate or stale response messages do not replay the sound.

Speaker playback is supported on `emery` and `flint`. The 1.08-second sound is
bundled as a raw PCM resource and streamed through a small buffer. Its source,
conversion instructions, and upstream license are in `resources/audio/`.

## Health Info

The optional Health Info tool lets the model request only health data relevant
to a question. It supports totals, hourly or daily values, personal baselines,
heart-rate statistics, and recorded activity or sleep sessions for ranges up
to seven days. Heart-rate minimum and maximum values depend on recent data the
Pebble Health API makes available.

Health Info stays disabled by default. Enabling it allows requested health data
to be sent to the configured model provider. Raw per-minute movement,
orientation, and light records are not exposed.

## Settings Backup

**Backup** in the app settings copies non-secret settings to the
clipboard as JSON and can import a pasted backup. API keys, saved providers,
MCP authorization tokens, custom header values, and Pebble Memory notes are not
exported. Import
fills the configuration form; tap **Save Settings** to apply it. Imported API
keys are ignored, and existing MCP credentials are kept for servers with a
matching URL when the imported values are blank. Endpoint URLs are exported as
entered, so do not embed credentials in them.

## Data Storage

Settings, API keys, MCP authorization values, custom headers, optional saved
chats, and LLM-created timeline pin records (for editable same-ID replacement)
are stored by PebbleKit JS in phone `localStorage`. That storage is not an
encrypted secrets vault. Do not configure credentials on an untrusted phone,
and scope API/MCP credentials to the minimum permissions needed.

## Architecture

- `src/c/llm_thing2.c`: watch UI, dictation, persistence, scrolling, health,
  saved-chat menus, vibration, and AppMessage handling.
- `src/c/llm_core.c`: Pebble-independent watch algorithms shared with host-C
  unit tests.
- `src/c/speaker_feedback.c`: optional completion sound playback and cleanup.
- `src/pkjs/index.js`: Pebble event and configuration entrypoint.
- `src/pkjs/model.js`: completion lifecycle, cancellation, retries and tool rounds.
- `src/pkjs/provider_routes.js`, `model_transport.js`, `model_request.js` and
  `model_response.js`: endpoint selection, compatibility, wire formats and
  provider response handling.
- `src/pkjs/context_budget.js`, `conversation.js` and `retry_state.js`:
  request limits, history and bounded recovery snapshots.
- `src/pkjs/tool_loop.js`, `tool_validation.js` and `tool_results.js`:
  dispatch policy, argument validation, result budgets and replay.
- `src/pkjs/tools.js`: MCP, plugin and built-in tool implementations.
- `src/pkjs/response_stream.js`: incremental text events.
- `src/pkjs/audio_input.js`, `audio_codec.js` and `speech.js`: recording,
  transcription, audio conversion and speech synthesis.
- `src/pkjs/watch.js`: request lifecycle, response formatting, progress, and
  AppMessage queueing/chunking.
- `src/pkjs/settings.js`: defaults, normalization, and settings persistence.
- `src/pkjs/chat_store.js`: saved-chat persistence and limits.
- `src/pkjs/timeline_store.js`: LLM-created timeline pin persistence for
  full-replacement edits.
- `src/config/`: settings page HTML, CSS and browser JavaScript.
- `src/pkjs/config.js`: static field definitions used by the settings page.
- `scripts/build-config.js`: produces `config.html` for the PBW during
  `pebble build`. Regenerate it separately with `npm run build:config`.
- `src/pkjs/config_bridge.js`: PKJS message routing, preview and saving.
- `src/pkjs/config_drafts.js`: credential handling and backup compatibility.
- `src/pkjs/config_checks.js`: provider, voice and MCP discovery.
- `tests/legacy/`: old Clay fixtures for regression tests. Clay is a
  development dependency and stays out of the PBW.
- `tests/js/`: phone-side unit, regression, contract, and DOM tests.
- `tests/c/`: host-C unit tests.
- `tests/integration/`: generated PebbleKit bundle smoke test.
- `.github/workflows/ci.yml` and `.forgejo/workflows/ci.yml`: host JavaScript, C, and tracked-bundle CI on GitHub Actions and Forgejo Actions.

## Documentation

Pebble SDK documentation: <https://developer.repebble.com/docs/>
