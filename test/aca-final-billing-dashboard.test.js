"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

test("ACA054 billing page loads and downloads from the existing private invoice routes", async () => {
  const html = readFileSync(require.resolve("../public/dashboard/billing.html"), "utf8");
  const script = html.match(/<script>\s*const API_BASE = [\s\S]*?<\/script>/)[0].slice(8, -9);
  const calls = [];
  const rows = [];
  const tbody = { innerHTML: "", appendChild: row => rows.push(row), querySelectorAll: () => [] };
  const usedUrls = [];
  const context = vm.createContext({
    localStorage: { getItem: () => "fixture-business-token" },
    document: {
      addEventListener() {},
      getElementById: id => id === "invoice-tbody" ? tbody : null,
      createElement: tag => tag === "a" ? { click() { usedUrls.push(this.href); }, remove() {} } : {},
      body: { appendChild() {} },
    },
    URL: { createObjectURL: () => "blob:fixture", revokeObjectURL() {} },
    console,
    alert: value => assert.fail(value),
    fetch: async (path, options) => {
      calls.push([path, options.headers.Authorization]);
      return {
        ok: true,
        json: async () => ({ invoices: [{ id: 42, amount_usd: "12.50", generated_at: "2026-11-28", status: "paid" }] }),
        blob: async () => new Blob(["fixture PDF"]),
      };
    },
  });
  vm.runInContext(script, context);
  await vm.runInContext("loadInvoices()", context);
  assert.equal(rows.length, 1);
  assert.match(rows[0].innerHTML, /\$12\.50/);
  await vm.runInContext('downloadSingleInvoice("42")', context);
  assert.deepEqual(calls, [
    ["/api/billing/history", "Bearer fixture-business-token"],
    ["/api/billing/document/42", "Bearer fixture-business-token"],
  ]);
  assert.deepEqual(usedUrls, ["blob:fixture"]);
});
