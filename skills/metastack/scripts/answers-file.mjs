// The interview's answers, passed as a file inside the repository. A sandboxed
// agent can write a file and pass its path where it can't pipe or redirect stdin.
import fs from "node:fs";
import path from "node:path";

/** The one path the Bootstrap Skill writes its answers to. */
export const ANSWERS_FILE = ".metastack/answers.json";

/**
 * Reads the answers file and deletes it, so it is never uncommitted work. Only
 * `.metastack/answers.json`, as a plain file in a plain folder, holding one JSON
 * object; anything else is refused and left as it was.
 * @param {string} repo realpath of the repository @param {string} file as given, relative to the working directory
 * @param {(message: string) => Error} error the caller's error for a file it can't take
 */
export function takeAnswersFile(repo, file, error) {
  const given = path.resolve(fs.realpathSync(process.cwd()), file);
  if (given !== path.join(repo, ANSWERS_FILE)) {
    throw error(`the answers file must be ${ANSWERS_FILE} in the repository; got ${file}. Write the answers there and pass --answers ${ANSWERS_FILE}.`);
  }
  for (const [p, kind] of [[path.dirname(given), "folder"], [given, "file"]]) {
    let stat;
    try {
      stat = fs.lstatSync(p);
    } catch {
      throw error(`can't read the answers file ${file}: it doesn't exist.`);
    }
    if (stat.isSymbolicLink()) throw error(`the answers ${kind} ${path.relative(repo, p)} is a symlink; write the answers to a plain file at ${ANSWERS_FILE}.`);
  }
  const text = fs.readFileSync(given, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw error(`--answers isn't valid JSON: ${/** @type {Error} */ (e).message}. ${ANSWERS_FILE} is kept; fix it and run again.`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw error(`--answers must be one JSON object. ${ANSWERS_FILE} is kept; fix it and run again.`);
  fs.rmSync(given);
  return text;
}
