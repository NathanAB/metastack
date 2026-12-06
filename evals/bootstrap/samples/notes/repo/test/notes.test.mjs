import assert from "node:assert/strict";
import { test } from "node:test";
import { addNote, findNotes } from "../src/notes.mjs";

test("addNote numbers notes from one and trims the text", () => {
  const notes = addNote(addNote([], " buy milk "), "call Sam");
  assert.deepEqual(notes.map((n) => [n.id, n.text]), [[1, "buy milk"], [2, "call Sam"]]);
});

test("findNotes matches a word in any case", () => {
  const notes = addNote(addNote([], "Buy milk"), "call Sam");
  assert.deepEqual(findNotes(notes, "MILK").map((n) => n.id), [1]);
});
