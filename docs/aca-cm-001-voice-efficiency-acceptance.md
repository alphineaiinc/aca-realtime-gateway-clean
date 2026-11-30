# ACA-CM-001 voice performance and runtime efficiency

Git verified that inherited tested runtime `a59647999833232c6351f693e66a2ae868577b53` is an ancestor of starting commit `2c764562cf9fbfbd3c98846ba0f010881230e0ee`. The exact tested successor source is [`7d7a0c7a7c4ee5e96ba024cdc6c94b9cd949baf4`](https://github.com/alphineaiinc/aca-realtime-gateway-clean/commit/7d7a0c7a7c4ee5e96ba024cdc6c94b9cd949baf4). This evidence record follows it as a documentation-only commit.

## Original story evidence

| Story | Demonstrated runtime gap and change | Focused synthetic result |
| --- | --- | --- |
| ACA-012 | Workflow model calls lacked a voice-specific bound. The existing response metric ran before WebSocket delivery. Bound opt-in model stages and record the existing metric on acceptance of the current owner's first outbound media frame. | An unresponsive model released its turn at the synthetic deadline. Cancellation was isolated to the superseded tenant turn. Delaying the send callback produced no sample until acceptance, then exactly one sample. An unmatched Twilio mark did not advance playback. |
| ACA-048 | Interrupted or hung speech synthesis could retain the dispatch and continue provider work. Send the cancellation signal through TTS adapters and release stale work at the existing speech-ownership boundary. | One deliberately hanging synthesis was abandoned. The next reply arrived intact, including the price, date, time and reference. The hanging synthesis produced zero media or mark frames. |
| ACA-088 | A retired STT fallback stream could still emit events. An opt-in bound now stops writes after backpressure. A stalled send callback or missing playback mark could retain an admitted stream. Use existing stream failure and cleanup. Skip per-packet audio energy analysis when playback cannot be interrupted. | Fallback destroyed the original stream and ignored its stale events. Backpressure allowed one write and stopped further writes for that stream while another remained active. Stalled send and missing mark fixtures each closed their stream with no fabricated playback completion and released their STT session. |

## Verification and defaults

On the tested source, ran `node --test --test-isolation=none --test-name-pattern='ACA012 bounds|ACA048 interrupts|ACA012 observes|ACA088 releases|ACA088 bounds' test/voice-routing.test.js` from an isolated export with the previously installed locked dependencies. **Five passed, zero failed, zero skipped**. All eight changed JavaScript files passed `node --check`. `git diff --check` passed. Synthetic wall time was about 5.8 seconds, including the deliberate five-second playback watchdog. The model and stalled-send fixtures used shortened synthetic deadlines. Test wall time and resource counts are local fixture measurements.

`ACA_VOICE_RUNTIME_BOUNDS_ENABLED` defaults to inactive. With explicit activation, each workflow model stage has a five-second bound. Synthesis through frame delivery has a twelve-second bound. A missing matching playback mark fails the stream after the encoded audio duration plus five seconds. Opt-in OpenAI speech calls use no SDK retries and STT backpressure uses the existing guarded stream-failure path. Barge-in, superseding input and cleanup cancel the applicable speech work. The existing STT model fallback retires the replaced stream and ignores callbacks from stale stream owners in either mode.

The existing `aca_voice_response_ms` metric name and aggregate shape are retained. On Twilio it measures accepted caller turn processing to local acceptance of the first current outbound media frame. The sample excludes STT capture and playback completion. Matching playback marks still control completion and quoted-booking confirmation. The change adds no provider calls, leaves usage metering and admission controls in place, and applies no model deadline to scheduling mutations or durable request writes.

## Operational disposition

Operational HOLD remains for all three stories. Hosted STT, LLM and TTS latency, caller-perceived playback latency, speech quality, provider expenditure, backpressure tolerances, production concurrency and regional capacity remain unverified. Mixed-version monitoring should account for the Twilio metric observation moving from speech start to local frame acceptance. Validate the opt-in bounds with approved hosted workloads and provider cancellation semantics before enabling them.

Original89 plus ACA052, matrix **R18 P49 H22 U0**, CAP001 CAD0, frozen candidates, separate **407/326/396/5/5** inherited execution inventories, 23 SARIF artifacts, historical 2597/2641 and the December 5/12/31 targets remain in place. The five focused tests in this record form a separate result. No live providers were activated.

## Changed files

| File | Change |
| --- | --- |
| `src/brain/utils/sttGoogle.js` | Retire replaced streams, reject stale events and stop opted-in writes at backpressure. |
| `src/routes/twilio.js` | Connect cancellation, frame acceptance observation, speech deadlines and guarded playback cleanup. |
| `src/voice/boundedVoiceStage.js` | Settle a caller-facing speech stage when its abort signal fires. |
| `src/voice/sessionController.js` | Bound speech-model work and record first-frame delivery through existing speech ownership. |
| `src/voice/workflowExtractor.js` | Forward the model stage signal through the OpenAI request. |
| `src/voice/workflowReplyComposer.js` | Forward the model stage signal through the OpenAI reply request. |
| `tts.js` | Forward cancellation to both existing TTS adapters and drop cancelled results. |
| `test/voice-routing.test.js` | Add five focused voice runtime cases with synthetic transports. |
| `docs/aca-cm-001-original-story-acceptance-matrix.md` | Link the three existing story rows to this evidence. |
| `docs/aca-cm-001-voice-efficiency-acceptance.md` | Record source, focused results, defaults, inventory and remaining gates. |
