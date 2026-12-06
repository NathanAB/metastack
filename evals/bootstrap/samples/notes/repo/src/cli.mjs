#!/usr/bin/env node
import fs from "node:fs";
import { addNote, findNotes } from "./notes.mjs";

const FILE = ".notes.json";
const load = () => (fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, "utf8")) : []);
const [command, ...rest] = process.argv.slice(2);

if (command === "add") fs.writeFileSync(FILE, JSON.stringify(addNote(load(), rest.join(" ")), null, 2) + "\n");
else if (command === "list") for (const n of load()) console.log(`${n.id}  ${n.text}`);
else if (command === "find") for (const n of findNotes(load(), rest.join(" "))) console.log(`${n.id}  ${n.text}`);
else {
  console.error("usage: notes add <text> | notes list | notes find <word>");
  process.exitCode = 2;
}
