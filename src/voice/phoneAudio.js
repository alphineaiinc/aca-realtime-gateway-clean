"use strict";

// One cancellation scope per utterance. The phone keeps listening while the
// provider generates audio. Never let a later turn inherit this one's bytes.
function deliveryScope() {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timeout = setTimeout(abort, 15000);
  timeout.unref?.();
  // A provider may not notice cancellation until its next network read.
  // Release the turn immediately, with late writes fenced by signal and owner.
  function waitFor(work) {
    const {signal} = controller;
    return new Promise((resolve,reject) => {
      const stop = () => reject(new Error("SPEECH_CANCELLED"));
      signal.addEventListener("abort",stop,{once:true});
      Promise.resolve(work).then(resolve,reject).finally(()=>signal.removeEventListener("abort",stop));
      if (signal.aborted) stop();
    });
  }
  return { signal: controller.signal, abort, waitFor, finish: () => clearTimeout(timeout) };
}

// Group complete 24 kHz PCM triples into 8 kHz samples, retaining the phase
// across arbitrary HTTP boundaries. Twilio receives headerless 20–80 ms frames.
async function streamAudio(source, pcmConverter, onAudio, signal) {
  const stride = pcmConverter ? 6 : 1;
  let tail = Buffer.alloc(0);
  let total = 0;
  async function emit(data) {
    signal.throwIfAborted();
    const frame = pcmConverter ? pcmConverter(data) : data;
    await onAudio(frame);
    total += frame.length;
  }
  for await (const piece of source) {
    signal.throwIfAborted();
    const data = Buffer.concat([tail, Buffer.from(piece)]);
    let offset = 0;
    while (data.length - offset >= 160 * stride) {
      const samples = Math.min(640, Math.floor((data.length-offset) / (160*stride))*160);
      await emit(data.subarray(offset, offset + stride*samples));
      offset += stride*samples;
    }
    tail = Buffer.from(data.subarray(offset));
  }
  if (pcmConverter && tail.length % 2) throw new Error("INCOMPLETE_PCM_SAMPLE");
  const end = tail.length - tail.length % stride;
  if (end) await emit(tail.subarray(0,end));
  if (!total) throw new Error("EMPTY_SPEECH");
  return { streamedBytes: total };
}

module.exports = { deliveryScope, streamAudio };
