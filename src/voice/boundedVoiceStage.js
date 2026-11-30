"use strict";

// The abort race releases the caller even if a transport fails to observe its signal.
async function runVoiceStage(signal, work) {
  if (!signal) return work();
  signal.throwIfAborted();
  let abort;
  try {
    const cancelled = new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    });
    return await Promise.race([cancelled, work()]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

module.exports = { runVoiceStage };
