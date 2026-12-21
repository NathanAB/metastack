# Metastack

An **Engineering System** for agentic software development that a maintainer installs once on a machine and fits to each repository: curated **Upstream Skills**, a workflow guide, and optional **Guardrails** that are each proven to block.

These terms are internal. They name things for the people and agents building Metastack: use them in code, tests, issues, decision records and the skill's own instructions. Nothing a user of Metastack reads uses them: what the scripts print, what the skill says to a maintainer, a file written into a repository, the changelog and the README all use plain words. `test/plain-words.test.mjs` lists each term with the words to use in its place.

## Language

### The product

**Metastack**:
The public project that defines the **Engineering System** and ships the **Bootstrap Skill**, the **Installer**, the **Catalog** and the **Metastack Modules**.
_Avoid_: Framework, AI framework, boilerplate, starter template, nstack

**Engineering System**:
Everything **Metastack** sets up so that any **Harness** works on a repository safely. The **Machine Setup** holds what every repository shares: the **Upstream Skills**, the workflow guide and the git hooks. The repository holds what is unique to it: a root map, coding standards, the **Manifest** and fitted **Guardrails**.
_Avoid_: Project harness, software factory, dotfiles

**Harness**:
The coding agent runtime operating on a repository, such as Claude Code, Codex or Cursor.
_Avoid_: Agent tool, project harness, LLM, IDE

**Metastack Module**:
One opt-in capability a repository turns on, such as worktree lifecycle or secret safety. A **Metastack Module** contributes **Repo-owned Files**, **Guardrails** and the checks the **Manifest** names.
_Avoid_: Plugin, feature, add-on

### On the machine

**Machine Setup**:
What **Metastack** installs once on a machine, for every repository, branch and worktree on it: the **Upstream Skills** in the **Skill Store**, the workflow guide in each **Harness**'s instruction file, and the **Hook Folder**.
_Avoid_: Global install, global config, dotfiles

**Machine Record**:
The file on the machine that says what the **Machine Setup** installed and wired: the revision, the skills **Metastack** linked, the instruction files it wrote into and the git settings it made. A later run changes or removes exactly that.
_Avoid_: Global manifest, state file, config cache

**Skill Store**:
The folder in the **Machine Setup** where every **Upstream Skill** is installed at its **Catalog** pin. Each **Harness**'s machine-wide skill folder holds a link into it.
_Avoid_: Skill cache, global skills, vendor folder

**Hook Folder**:
The folder git's machine-wide `core.hooksPath` names. Each hook in it starts the **Hook Dispatcher**.
_Avoid_: Global hooks, hook templates

**Hook Dispatcher**:
The script every hook in the **Hook Folder** runs. It runs the checks the checkout's **Manifest** names, then the repository's own hook of the same name.
_Avoid_: Hook runner, hook manager, wrapper

### Installing and updating

**Bootstrap Skill**:
The agent skill that sets up a repository from the **Machine Setup**: it inspects the repository, interviews the maintainer, writes the **Repo-owned Files** and runs the **Installer**. It holds all the judgment.
_Avoid_: Wizard CLI, generator script

**Installer**:
The small script shipped with **Metastack** that writes a repository's **Manifest** and runs each **Guardrail Proof**. It holds no judgment: the same inputs always produce the same **Manifest**.
_Avoid_: CLI, wizard, generator, bootstrapper

**Metastack Managed File**:
A file on the machine whose content depends only on the **Metastack** revision and the choices in the **Machine Record**. **Metastack** owns it and an **Update** replaces it. A repository holds none.
_Avoid_: Template, generated file, synced file

**Repo-owned File**:
A file the **Bootstrap Skill** writes once, fitted to the repository, that belongs to the maintainer from then on. **Metastack** never changes it again. Every file **Metastack** leaves in a repository is one.
_Avoid_: Custom file, tailored file, user file

**Manifest**:
The committed record in a bootstrapped repository of its traits, the enabled **Metastack Modules**, the checks each commit runs, every **Guardrail**'s command and **Guardrail Proof**, and the **Metastack** revision that wrote it. The **Hook Dispatcher** reads it from the checkout it runs in.
_Avoid_: Lockfile, state file, config cache

**Update**:
Bringing the **Machine Setup** to a newer **Metastack** revision: replacing **Metastack Managed Files**, moving **Upstream Skills** to their new pins, and rendering the workflow guide again. One **Update** reaches every repository on the machine. A repository changes only when it is bootstrapped again.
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
