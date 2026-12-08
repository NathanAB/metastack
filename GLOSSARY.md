# Metastack

An **Engineering System** for agentic software development that a maintainer installs into one repository and keeps current: curated **Upstream Skills**, a workflow guide, and optional **Guardrails** that are each proven to block.

These terms are internal. They name things for the people and agents building Metastack: use them in code, tests, issues, decision records and the skill's own instructions. Nothing a user of Metastack reads uses them: what the scripts print, what the skill says to a maintainer, a file written into a repository, the changelog and the README all use plain words. `test/plain-words.test.mjs` lists each term with the words to use in its place.

## Language

### The product

**Metastack**:
The public project that defines the **Engineering System** and ships the **Bootstrap Skill**, the **Installer**, the **Catalog** and the **Metastack Modules**.
_Avoid_: Framework, AI framework, boilerplate, starter template, nstack

**Engineering System**:
Everything **Metastack** leaves inside one repository so that any **Harness** works on it safely: a root map, a workflow guide, coding standards, **Upstream Skills** and **Guardrails**.
_Avoid_: Project harness, software factory, global config, dotfiles, machine setup

**Harness**:
The coding agent runtime operating on a repository, such as Claude Code, Codex or Cursor.
_Avoid_: Agent tool, project harness, LLM, IDE

**Metastack Module**:
One opt-in capability of the **Engineering System**, such as worktree lifecycle or secret safety. A **Metastack Module** contributes **Metastack Managed Files**, **Repo-owned Files**, **Guardrails** and **Upstream Skills**.
_Avoid_: Plugin, feature, add-on

### Installing and updating

**Bootstrap Skill**:
The agent skill that inspects a repository, interviews the maintainer, writes the **Repo-owned Files** and runs the **Installer**. It holds all the judgment.
_Avoid_: Wizard CLI, generator script

**Installer**:
The small script shipped with **Metastack** that writes and replaces **Metastack Managed Files** and records them in the **Manifest**. It holds no judgment: the same inputs always produce the same files.
_Avoid_: CLI, wizard, generator, bootstrapper

**Metastack Managed File**:
A file in a bootstrapped repository whose content depends only on the **Metastack** revision and the choices recorded in the **Manifest**. **Metastack** owns it and an **Update** replaces it.
_Avoid_: Template, generated file, synced file

**Repo-owned File**:
A file the **Bootstrap Skill** writes once, fitted to the repository, that belongs to the maintainer from then on. An **Update** never changes it.
_Avoid_: Custom file, tailored file, user file

**Manifest**:
The committed record in a bootstrapped repository of the enabled **Metastack Modules**, the maintainer's choices, every **Metastack Managed File** with its fingerprint, every **Guardrail Proof**, and the **Metastack** revision applied.
_Avoid_: Lockfile, state file, config cache

**Update**:
Bringing a bootstrapped repository to a newer **Metastack** revision: replacing **Metastack Managed Files**, refreshing **Upstream Skills**, and offering the maintainer what changed for **Repo-owned Files**.
_Avoid_: Upgrade, sync, migration, re-bootstrap

### Skills

**Upstream Skill**:
A third-party skill or skill pack that **Metastack** composes instead of reimplementing.
_Avoid_: Dependency, vendor skill

**Catalog**:
The curated list inside **Metastack** of **Upstream Skills**: where each comes from, which skills of a pack are chosen, which repository traits call for them, and why the rest are left out.
_Avoid_: Registry, marketplace, skill list

### Guardrails

**Guardrail**:
A check that blocks a bad change without relying on an agent having read anything, such as a git hook, a quality-gate step or a package-manager setting. Every **Guardrail** is optional, and an enabled one carries a **Guardrail Proof**.
_Avoid_: Rule, guideline, best practice, mechanical gate

**Guardrail Proof**:
The recorded demonstration that an enabled **Guardrail** blocks: a set of planted violations, each shown to fail with a message that names the fix.
_Avoid_: Test, verification, check

**Tested Environment**:
A named stack on which **Metastack**'s own release checks run a complete **Engineering System** end to end. A repository on any other stack gets an **Adapted Engineering System**.
_Avoid_: Tested recipe, template, preset, supported stack

**Adapted Engineering System**:
An **Engineering System** the **Bootstrap Skill** works out from each **Metastack Module**'s principles for a stack with no **Tested Environment**, and labels as such. Its **Guardrails** carry a **Guardrail Proof** all the same.
_Avoid_: Adapted setup, generic setup, fallback, untested setup

**Closed Design System**:
The UI **Guardrail**: one token source, reusable components with no arbitrary styling escape hatch, and a fast check whose failures name the token or component to use instead.
_Avoid_: Style guide, loose design docs
