/** @typedef {{ id: number, text: string, at: string }} Note */

/** @param {Note[]} notes @param {string} text @param {Date} [now] @returns {Note[]} */
export function addNote(notes, text, now = new Date()) {
  const id = notes.reduce((max, n) => Math.max(max, n.id), 0) + 1;
  return [...notes, { id, text: text.trim(), at: now.toISOString() }];
}

/** @param {Note[]} notes @param {string} word @returns {Note[]} */
export function findNotes(notes, word) {
  const w = word.toLowerCase();
  return notes.filter((n) => n.text.toLowerCase().includes(w));
}
