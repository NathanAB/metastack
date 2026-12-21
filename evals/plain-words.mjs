// Glossary terms name things for the people and agents building Metastack.
// Nothing a user of Metastack reads or hears may carry one. This lists each
// term with the plain words to use in its place; test/plain-words.test.mjs
// applies it to what ships, and the bootstrap eval to what the agent says.

// Case matters: "guardrail" and "update" are plain English, and a sentence may
// start with "Guardrails".
export const TERMS = [
  { term: /Engineering System/, say: "setup" },
  { term: /Tested Environment/, say: "the stack Metastack is tested on" },
  { term: /\bHarness\b/, say: "coding agent" },
  { term: /Metastack Module/, say: "option, or its own name" },
  { term: /Bootstrap Skill/, say: "the Metastack skill" },
  { term: /\bInstaller\b/, say: "the install script" },
  { term: /Managed File/, say: "a file Metastack manages" },
  { term: /Repo-owned/, say: "a file that is yours" },
  { term: /\bManifest\b/, say: ".metastack/manifest.json" },
  { term: /Upstream Skill/, say: "skill" },
  { term: /\bCatalog\b/, say: "Metastack's skill list" },
  { term: /Guardrail Proof/, say: "shown to block a planted violation" },
  { term: /(?<=[a-z,;:] )Guardrails?\b/, say: "guardrail" },
  { term: /root map/i, say: "AGENTS.md" },
  { term: /Closed Design System/, say: "closed design system" },
  { term: /Machine Setup/, say: "Metastack's setup on this machine" },
  { term: /Machine Record/, say: "~/.metastack/machine.json" },
  { term: /Skill Store/, say: "the folder Metastack keeps its skills in" },
  { term: /Hook Folder/, say: "Metastack's hook folder" },
  { term: /Hook Dispatcher/, say: "Metastack's hook" },
];

/** @param {string} text @returns {string[]} one `line N: "term", say "X"` per hit */
export function glossaryTerms(text) {
  return text.split("\n").flatMap((line, i) =>
    TERMS.filter(({ term }) => term.test(line)).map(({ term, say }) => `line ${i + 1}: "${line.match(term)?.[0]}", say "${say}"`),
  );
}
