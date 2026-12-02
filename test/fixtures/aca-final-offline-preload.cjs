"use strict";

// Test child only. Mount the real app, use real local PostgreSQL, and reject provider I/O.
const net = require("node:net");
const Module = require("node:module");
const pg = require("pg");
const https = require("node:https");
const { PassThrough } = require("node:stream");
const send = message => process.send?.(message);
if (process.env.ACA_FIXTURE_MOCK_LEGACY_REGISTRY === "true") {
  const get = https.get;
  https.get = function (url, ...args) {
    if (url !== "https://datahub.io/core/language-codes/r/language-codes-full.json") return get.call(this, url, ...args);
    const response = new PassThrough();
    queueMicrotask(() => { args[0](response); response.end("[]"); });
    return response;
  };
}
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = options?.host ?? args[1];
  if (host !== "127.0.0.1" && host !== "localhost") {
    send({ providerAttempt: true });
    throw Error("FIXTURE_NON_LOOPBACK_CONNECTION");
  }
  return connect.apply(this, args);
};

const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...args) {
  if (args[0] !== "0" && args[0] !== 0) throw Error("FIXTURE_MUST_USE_EPHEMERAL_PORT");
  this.once("listening", () => send({ port: this.address().port }));
  return listen.call(this, 0, "127.0.0.1", args[1]);
};

const NativePool = pg.Pool;
pg.Pool = class FixturePool extends NativePool {
  constructor(options) {
    super(options);
    const url = new URL(options.connectionString);
    send({ pool: url.searchParams.get("application_name"), tls: options.ssl?.rejectUnauthorized ?? null,
      plaintext: options.ssl === false });
  }
};

const unavailable = async () => {
  send({ providerAttempt: true });
  throw Error("FIXTURE_PROVIDER_CALL");
};
class SyntheticOpenAI {
  chat = { completions: { create: unavailable } };
  embeddings = { create: unavailable };
  audio = { speech: { create: unavailable } };
}
const load = Module._load;
Module._load = function (name, ...args) {
  if (process.env.ACA_FIXTURE_SYNTHETIC_MEDIA === "1" && args[0]?.filename.endsWith("/src/routes/twilio.js")) {
    if (name === "../brain/utils/sttGoogle") {
      return { createStreamingTranscriber: () => ({
        writeAudio: audio => send({ fixtureAudio: audio.equals(Buffer.alloc(160, 0xff)) }),
        destroy: () => send({ fixtureTranscriberClosed: true }),
      }) };
    }
    if (name === "../../tts") return { synthesizeSpeech: async () => null };
  }
  return name === "openai" ? SyntheticOpenAI : load.call(this, name, ...args);
};
