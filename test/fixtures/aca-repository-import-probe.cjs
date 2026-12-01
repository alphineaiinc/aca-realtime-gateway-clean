"use strict";

const { EventEmitter } = require("node:events");
const Module = require("node:module");
const net = require("node:net");
const path = require("node:path");
const fs = require("node:fs");
const pg = require("pg");

const root = process.cwd();
const loaded = new Set();
const unresolved = new Set();
const fromRoot = filename => path.relative(root, filename).split(path.sep).join("/");
const inside = filename => typeof filename === "string" && filename.startsWith(root + path.sep);
const nativeLoad = Module._load;
Module._load = function (specifier, parent, isMain) {
  if (specifier === "pg") return { ...pg, Pool: OfflinePool };
  try {
    const resolved = Module._resolveFilename(specifier, parent, isMain);
    const result = nativeLoad.apply(this, arguments);
    if (inside(resolved)) loaded.add(fromRoot(resolved));
    return result;
  } catch (error) {
    if (error.code === "MODULE_NOT_FOUND" && inside(parent?.filename) &&
        !fromRoot(parent.filename).startsWith("node_modules/") && specifier.startsWith(".")) {
      unresolved.add(fromRoot(parent.filename) + " -> " + specifier);
    }
    throw error;
  }
};

class OfflinePool extends EventEmitter {
  async query(sql) {
    if (sql !== "SELECT 1") throw Error("AUDIT_FIXTURE_UNEXPECTED_SQL");
    return { rows: [{}] };
  }
  async connect() {
    return { query: this.query.bind(this), release() {} };
  }
  async end() {}
}

net.Socket.prototype.connect = function () {
  process.send?.({ providerAttempt: true });
  throw Error("AUDIT_FIXTURE_OUTBOUND_BLOCKED");
};
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (port, callback) {
  if (port !== "0") throw Error("AUDIT_FIXTURE_EPHEMERAL_PORT_REQUIRED");
  this.once("listening", () => process.send?.({ port: this.address().port }));
  return listen.call(this, 0, "127.0.0.1", callback);
};

process.on("exit", () => {
  for (const filename of Object.keys(require.cache)) {
    if (inside(filename)) loaded.add(fromRoot(filename));
  }
  const output = process.env.ACA_AUDIT_TRACE_OUTPUT;
  if (output) fs.writeFileSync(output, JSON.stringify({
    loaded: [...loaded].sort(), unresolved: [...unresolved].sort(),
  }, null, 2) + "\n");
});
