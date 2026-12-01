# Coordinated offline language and localization engineering

Source `671a57db1510ed3c216d062aa178d589102b3a10` is the direct child of frozen PR225 evidence head `ab2d5c991ff54c103d51a8d31a7884804de4eadf`. Verified ancestor chain includes ACA052 source `a266bc2e7b30b1a6c9a86f19d4ca9416d376b2a7` and ACA087 source `6812f51e1a8dab7b6043bc2df502035fc291b01d`. The original inventory blob hashes were verified for the registry, loader, locale helper, root entrypoint, TTS wrapper, workflow extractor and composer, and session controller. The root entrypoint, retriever, WhatsApp modules and inactive onboarding modules are unchanged. No ACA052 or ACA087 tests were rerun. Frozen PR215, PR224 and PR225 were preserved.

## Demonstrated defects and changes

The pinned registry writer was executed inside a VM using a disposable in-memory filesystem. Registering a synthetic entry removed both `voiceEvaluationOnly` and a synthetic unknown top-level policy field. The runtime registry is now versioned and read-only. Registration checks return false for an existing canonical entry and reject new entries and malformed identifiers. There is no write path that can remove metadata or damage the registry, including during a write failure. The loader uses frozen null-prototype maps and treats missing required policy or malformed content as an empty, non-admitting registry. Startup catalogue loading requires no network or provider. The registry contains 117 configured entries after explicitly listing the existing en-CA pilot configuration, which was absent from the 116-entry catalogue.

The original policy helper returned false on malformed inputs, and callers used that as a speech admission test. The successor separates valid syntax, canonical catalogue membership, evaluation-only policy, offline evaluation, recognition admission and synthesis admission. Malformed, unregistered and unverified values fail before provider use. Existing casing can canonicalize to an admitted tag. Extensions and script variants cannot inherit a provider entitlement. The legacy alias `tl-PH` canonicalizes to `fil-PH` without speech admission. Nigerian English and Pidgin retain protection even across script and extension variants, with Pidgin restricted across regions. The production profile lookup may validate the pinned route locale but cannot replace it. Tenant and session binding originate in verified Twilio routing. A tenant with no persisted preference keeps the existing en-US default. An empty or malformed explicit preference fails closed.

Mounted call path: Twilio verified grants connect to the tenant resolver, then the Twilio WebSocket uses the immutable locale for 8 kHz μ-law Google streaming configuration and TTS. The session controller now passes this same locale into extraction and reply-composition payloads. The mounted workflow uses the verified schema path. It does not invoke the legacy root retrieval callback. The root `FORCE_LANG` / module-level `sessionLang` state belongs to exported legacy callbacks. No mounted caller for those exports was found. The shared conversation helper in the root has a separate caller-supplied locale and was left unchanged. No mounted cross-session leak was attributed to the legacy functions. The speech wrapper checks both streaming and batch recognition entry points before creating a Google client. Synthesis checks admission before provider work, and the OpenAI TTS client now initializes lazily.

| Locale or group | Registry | Offline text evaluation | Recognition admission | Synthesis admission | Operational acceptance |
|---|---|---|---|---|---|
| en-NG | Canonical | Simulated transcript objects | Denied | Denied | HOLD |
| pcm-NG | Canonical | Synthetic text and simulated extraction | Denied | Denied | HOLD |
| en-US, en-CA, en-GB, fr-CA | Canonical | Outside this evaluation | Configured continuity | Configured continuity | HOLD |
| en-IN, ta-IN, fr-FR, es-ES, hi-IN | Canonical | Outside this evaluation | Unverified and denied | Existing explicit synthesis mappings | HOLD |
| Other catalogue entries | Catalogue only | Outside this evaluation | Unverified and denied | Unverified and denied | HOLD |
| Malformed or unknown tags | No recognized entry | Denied | Denied | Denied | HOLD |

Provider admission here represents the bounded configuration contract, not newly measured provider capability. Previously unconstrained catalogue-only tags now require explicit reviewed admission. The en-CA listing preserves existing pilot fixture behavior and does not itself establish language expansion.

## Executed verification and limitations

Node 24.22.3, Google Speech SDK 8.2.1, OpenAI SDK 6.16.0, Express 5.2.1 and PGlite 0.5.16 on the unchanged lockfile. Dependencies came from the existing identical-lock checkout. [Main TAP](behavior-and-regressions.tap) · [Locale TAP](evaluation-locale-regression.tap) · [Registry reproduction](registry-reproduction.txt)

```sh
node < docs/evidence/language-localization-671a57db/registry-reproduction-source.txt
timeout 55s node --test --test-reporter=tap test/aca-localization.test.js test/voice-routing.test.js test/voice-logging.test.js test/pilot-readiness.test.js test/aca-tts-model-boundary.test.js test/aca-tts-native-remaining.test.js test/voice-preview-errors.test.js test/workflow-corrections.test.js
node --test --test-reporter=tap --test-name-pattern='locale|language' test/final-gap-recovery.test.js
```

The main command passed 91 cases. The filtered command passed one case. Final totals were 92 passing, zero failed or skipped: eight new cases and 84 affected regressions. The new cases comprise five configuration/policy checks, one simulated Nigerian English transcript case, and two Pidgin/session text cases. Regression scope was the mounted voice and session path, the now capability-gated pilot readiness contract, TTS adapters and preview, protected voice logging, correction behavior, and the existing evaluation-only admission check. The initial development pass exposed en-CA continuity and profile-check regressions, corrected before the final commit. Development runs are excluded from the acceptance inventory. The historical 137 plus 92 accepted executions give 229 recorded passing executions across revisions.

Fixtures were authored for this task, with synthetic appointments, dates, Nigerian-format phone number, Ikeja branch, ambiguous times and mixed English/Pidgin turns. Extraction outputs and confidence were supplied explicitly as data to the existing workflow engine. The evaluator has no provider, storage, speech output, worker or dispatch adapter. A mixed-language correction updated the pending time slot, ambiguous confirmation or insufficient detail produced clarification, an explicit fixture decline reset the candidate, and staff escalation yielded review only. Cross-tenant and cross-session attempts did not advance state. The inputs are not a validated corpus. No native-speaker evaluation, learned extraction accuracy, transcription accuracy or synthesis quality was established.

No qualifying Nigerian English audio or installed offline recognizer was found in the repository and workspace. The repository had no tracked WAV, FLAC, MP3 or OGG, and installed command/module checks found no Whisper, Faster Whisper, Vosk or PocketSphinx. FFmpeg is available for media handling. No audio recognition or WER was computed. FIRP-001 left the acoustic gate on HOLD and completed the eligible configuration and simulated-transcript work. Provider recognition executions were prohibited and total zero.

- ACA045 remains H. Configuration and simulated transcript evidence were obtained. Actual acoustic recognition is unavailable.
- ACA046 moves to R for a bounded, provider-free Pidgin evaluation with synthetic extraction inputs. No language accuracy, fluency or speech capability is asserted.
- ACA086 remains H. Admission and locale propagation improved. No additional operational language or independently evaluated speech capability was established.

## ACA052 supplementary external verification

The owner supplied independent rehashing outside Codex for artifact 15514849100 and source `a266bc2e7b30b1a6c9a86f19d4ca9416d376b2a7`. The workspace independently rehashed the existing committed copies and matched those supplied values. ZIP 95,804 bytes, SHA-256 `3546e1a953ea1b913388d3c1cae184c509aeff25045d7467641c8494f32a99c7`. Raw `javascript.sarif` 812,408 bytes, SHA-256 `7a58d074e0beec3e48d3bc6851b01bdc8ecdf2e3f64671734959bb46c7ef276b`. SARIF 2.1.0, one run and zero results. This verification applies to ACA052's exact source and adds zero test executions. [ACA052 receipt](../aca052-integration-a266bc2e/receipt.json)

## Exact-source CodeQL and disposition

Draft PR #226 uses the existing JavaScript/TypeScript security-extended workflow. Its admission change is confined to the same-repository public draft branch pair. Read-only contents permission, standard ubuntu-latest runner and 25-minute limit were preserved. No services, secrets, deployment environments or other jobs ran for the branch. No workflow was dispatched manually. CAP001 additional expenditure was CAD $0.

Run 46705892352, job 142851790340, completed successfully on `671a57db1510ed3c216d062aa178d589102b3a10`. The GitHub connector delivered artifact 15518481114 prior to expiration. The 96,171-byte ZIP independently hashes to `68cd32e148bc63724818f56da1ed06a6b2805b524c4e2ed8b3c5176b1e3f9475`, matching the upload log and artifact metadata. The extracted 813,833-byte `javascript.sarif` hashes to `01b0a8111870d6083d5271bc6b8c8617054e07770ab54da8c1372eec38ccaccc`. SARIF 2.1.0 contains one run and zero results. No severity disposition was required. Checked the analysis for result payloads and the evidence for recognizable secret material before committing the actual ZIP and raw SARIF. [Job](https://github.com/alphineaiinc/aca-realtime-gateway-clean/actions/runs/46705892352/job/142851790340) · [ZIP](codeql-artifact-15518481114.zip) · [Raw SARIF](javascript.sarif) · [Job excerpt](codeql-log-excerpt.txt)

```sh
gh run view 46705892352 --job 142851790340 --log
gh api repos/alphineaiinc/aca-realtime-gateway-clean/actions/runs/46705892352/artifacts
sha256sum codeql-artifact-15518481114.zip javascript.sarif
unzip -p codeql-artifact-15518481114.zip javascript.sarif | cmp - javascript.sarif
jq '{version, runs:(.runs|length), results:([.runs[].results[]?]|length)}' javascript.sarif
```

Original89 is R79 P2 H8 U0, or 79/89 (88.76%) restricted coverage. The historical overall estimate remains 85.67%. ACA002 and ACA061 remain provisional. All 89 operational dispositions remain HOLD. RB08 Neon isolation, RB09 hosted configuration/runtime, RB10 credential custody, RB12 independent security acceptance, deferred Windows custody, agreement legal adoption, credential issuance, commission activation and payouts remain gated. Public registration remains disabled, ACA052 stays evaluation-only, and ACA087 stays inactive. Frozen candidates and Development Automation/Stage2 separation remain in force.

The permitted offline engineering and exact-source security work completed before December 5. ACA045 acoustic recognition and ACA086 expanded capability remain technically open. The December 12 and December 20 operational milestones remain gated. December 31 incorporation remains outside this execution and unverified.
