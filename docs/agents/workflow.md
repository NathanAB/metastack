# Workflow guide

Metastack manages this file. A Metastack update replaces it, so don't edit it here. To change how this repository works, edit `AGENTS.md` or another file that is yours. If you must change this file, the next update stops on your edit and lets you keep your version as your own file.

## How work moves

1. **Plan** what to build and why, for work bigger than one session or with open questions: a grill, then a spec, then tickets. The planning skills that start each step are in "Skills only the maintainer can start".
2. **Build.** Planning hands off to building once the maintainer approves the tickets, or at once for work too small to plan. Building starts in poteto mode: load the `poteto-mode` skill and follow the playbook it matches, through opening the pull request.
3. **Review** the whole change before asking a person to.
4. **Merge** once the change has the approval named in "Who approves what".

## Where the packs meet

The planning skills own what to build and why. pstack owns how it is built and proved. Where both have a habit for the same moment, this rule wins:

- **Specs and tickets say what, not how.** A spec holds outcomes a person can observe, policies with their reasons, and risks written as what must never happen. A ticket's criteria are outcomes a reviewer can check from outside the code. Library versions, settings, file names and test cases stay out: the build chooses them. This wins over a planning skill that asks for more.
- **Glossary terms are for builders.** The glossary names things for the people and agents building this product: use its terms in code, tests, issues and decision records. Anything a user of the product reads uses plain words: page copy, error messages, a README's pitch, a changelog. When the product is a tool an agent runs for someone, that person is its user too.
- **One approval stop.** Once the maintainer types `/grill-with-docs`, that one command covers the grill, the spec and the tickets. After the grill's last round, read the `to-spec` and `to-tickets` skills' own `SKILL.md` and follow them yourself, skipping each one's check-ins. Draft the spec and the tickets, then stop once, at the ticket breakdown, for the maintainer to approve both. Stop earlier only for a question only the maintainer can answer.
- **One pull request format.** poteto mode's playbook for opening a pull request writes every pull request. A coding agent's own "create PR" step doesn't replace it.
- **Agents the coding agent doesn't have.** When a pstack skill names an agent that isn't installed here, such as `poteto-agent` or `comment-sicko`, give the same brief to a general-purpose subagent. The skills CLI installs skills, not agents.
- **Bugs.** poteto mode's bug playbook runs every bug fix from report to merged test. When the cause isn't clear after the first look, it uses `diagnosing-bugs` to get a loop that goes red on the bug, then carries on to the fix.
- **Lessons to checks.** Each lesson from `retro` that the maintainer accepts goes to `correct` when a check can enforce it.
- **Lessons to skills.** Each lesson from `retro` that the maintainer accepts goes to `reflect` when it is a change to a skill.
- **Writing.** A file an agent reads (a skill, `AGENTS.md`, this guide, the coding standards) follows `writing-for-agents`. Docs, pull request descriptions and commit messages for people follow `technical-writing`.
- **Last pass on prose.** `unslop` is the last pass over any prose you write, and keeps the structure the writing rules above gave it.
- **Domain.** `domain-modeling` owns the words: the glossary and the ADRs. `principle-model-the-domain` owns how the code holds them: types and state. A new term enters the glossary before it becomes a type.

## Size the ceremony to the risk

- **Small and bounded** (a typo, a dependency bump, a fix of a few lines in one place): make it inline in this session with its own checks. No spec, no ticket, no subagent, no fresh session.
- **Bigger:** plan it, then build each ticket as "How work moves" says.
- **Critical:** a change touching money, secrets, access control or anything that can't be undone in production skips nothing: every check, review and approval stop runs, however small the diff.

## Design and checks

- **Off the shelf first.** Start from how the stack's own docs and examples solve it. Reach for a built-in feature, then an official plugin, then a widely used package. Write your own only when none fits, and say why each falls short.
- **Each fact written once:** a setting, a version, a port, a value. Everything else reads it from that one place.
- **Every ADR has a "What others do" part** that links the standard practice it follows, or says why it departs.
- **Run focused checks during the work and the full quality gate once at the end.** While building, run what the change can break: its own tests, lint and types. Run the full quality gate over the finished change, before asking for review.

## Skills only the maintainer can start

Your coding agent hides these skills from you, so you can't run them. When one fits the moment, tell the maintainer its exact command and why it fits now, then wait for them to type it.

- `/setup-matt-pocock-skills`: when the issue tracker, the triage labels or where the glossary and ADRs live has changed, or a planning skill can't find its settings.
- `/ask-matt`: when the maintainer isn't sure which planning step comes next.
- `/grill-with-docs`: before building anything bigger than one session's work, or when a request leaves open what to build or what its terms mean.
- `/to-spec`: when a plan is settled in conversation but not yet written down, and the grill didn't already write it.
- `/to-tickets`: when a spec exists whose work isn't split into tickets yet.
- `/triage`: when issues wait with no triage label, or before building from a bug report someone else filed that isn't marked ready for an agent.
- `/wayfinder`: when the work is too big or too unclear for one spec: many decisions that have to be made in order.
- `/improve-codebase-architecture`: when a fix or a review finding has no clean place to be tested.
- `/to-questionnaire`: when open questions need answers from someone outside this session.
- `/retro`: after a bug fix, after a build that took two or more rounds of review fixes or failed CI after a push, and after the maintainer corrected you.

## Who approves what

- **Commits.** An agent commits only after the maintainer says to, for example "commit" or "ship it". One approval covers the work in front of it, not later commits.
- **Merges.** A change merges only after the maintainer approves the merge.

## When a rule and a tool disagree

The tool wins. A rule that matters is enforced by a check, and `AGENTS.md` lists which check enforces it.
