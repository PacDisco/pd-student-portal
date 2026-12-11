// Unit tests for the ticket list parsing in get-flight-documents.js.
// Run with:  node tests/flight-documents.test.mjs
// Must stay outside netlify/functions/ — see the note in payments.test.mjs.
import assert from "node:assert/strict";
import { parseDocs } from "../netlify/functions/get-flight-documents.js";

assert.deepEqual(parseDocs(""), []);
assert.deepEqual(parseDocs("{bad"), []);
assert.deepEqual(parseDocs('{"id":"1"}'), []);
const d = parseDocs('[{"id":5,"name":"FJ811.pdf","size":"1200","uploadedAt":"2026-12-11T04:00:00Z","uploadedBy":"Agent","mime":"application/pdf"},{"name":"no id"}]');
assert.deepEqual(d, [{ id: "5", name: "FJ811.pdf", size: 1200, uploadedAt: "2026-12-11T04:00:00Z" }]);  // who uploaded isn't sent to students
console.log("flight-documents: 4 passed");
