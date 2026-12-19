'use strict';

// Optional entry point for an isolated inbound pilot. Reuses the canonical
// router and stream grants. Never mount the account, chat or dashboard apps.
const http = require('node:http');
const express = require('express');
const { WebSocketServer } = require('ws');
const { WS_OPTIONS, MAX_MESSAGE_BYTES } = require('./src/voice/streamSecurity');

function validateConfig(env) {
  for (const name of ['DATABASE_URL','OPENAI_API_KEY','TWILIO_AUTH_TOKEN','TWILIO_ACCOUNT_SID',
    'TWILIO_VOICE_WEBHOOK_URL','TWILIO_STREAM_URL']) {
    if (!env[name]?.trim()) throw Error('Missing ' + name);
  }
  if (!/^AC[0-9a-f]{32}$/i.test(env.TWILIO_ACCOUNT_SID)) throw Error('Invalid account configuration');
  const valid = (value, scheme, path) => {
    try {
      const url = new URL(value);
      return url.protocol === scheme && url.pathname === path &&
        !url.username && !url.password && url.href === url.origin + path;
    } catch { return false; }
  };
  if (!valid(env.TWILIO_VOICE_WEBHOOK_URL, 'https:', '/twilio/voice') ||
      !valid(env.TWILIO_STREAM_URL, 'wss:', '/ws/twilio-stream')) throw Error('Invalid voice endpoints');
}

function createVoiceServer({ router, handleTwilioStream }) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req,res,next) => { res.set('Cache-Control','no-store'); next(); });
  app.get('/health', (req,res) => res.json({ok:true, service:'aca-voice'}));
  app.use('/twilio', router);
  app.use((req,res) => res.sendStatus(404));
  app.use((err,req,res,next) => {
    if (res.headersSent) return res.destroy();
    res.sendStatus(err.status === 413 ? 413 : err.status === 400 ? 400 : 500);
  });
  const server = http.createServer(app);
  const sockets = new WebSocketServer({ ...WS_OPTIONS, noServer:true, maxPayload:MAX_MESSAGE_BYTES });
  server.on('upgrade', (req,socket,head) => {
    if (req.url !== '/ws/twilio-stream') return socket.destroy();
    // No client identity from URL parameters. The shared stream handler
    // consumes the single-use grant before any speech provider is started.
    sockets.handleUpgrade(req,socket,head,ws => {
      try {
        Promise.resolve(handleTwilioStream(ws,req)).catch(() => ws.terminate());
      } catch { ws.terminate(); }
    });
  });
  return server;
}

if (require.main === module) {
  require('dotenv').config({quiet:true});
  validateConfig(process.env);
  createVoiceServer(require('./src/routes/twilio')).listen(Number(process.env.PORT || 3000));
}
module.exports = { createVoiceServer, validateConfig };
