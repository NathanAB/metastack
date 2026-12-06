// The interview's answers, passed as a file inside the repository. A sandboxed
// agent can write a file and pass its path where it can't pipe or redirect stdin.
import fs from "node:fs";
import path from "node:path";

/**
 * Reads the answers file and deletes it, so it is never uncommitted work. Only a
 * file inside the repository; one outside is refused and left alone.
 * @param {string} repo @param {string} file as given, relative to the working directory
 * @param {(message: string) => Error} error the caller's error for a file it can't take
 */
export function takeAnswersFile(repo, file, error) {
  let real;
  try {
    real = fs.realpathSync(path.resolve(file));
  } catch {
    throw error(`can't read the answers file ${file}: it doesn't exist.`);
  }
  if (!real.startsWith(repo + path.sep)) throw error(`the answers file ${file} is outside the repository ${repo}.`);
  const text = fs.readFileSync(real, "utf8");
  fs.rmSync(real);
  return text;
}
