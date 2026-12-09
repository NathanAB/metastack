# Coding standards

The judgment calls a reviewer checks on every change. A rule a tool can check belongs in that tool, as a lint rule or a step of the quality gate, and leaves this list.

- Make the smallest change that solves the task. Keep unrelated edits for their own change.
- Match the code around you before bringing in a new pattern.
- Name things for what they mean in this repository's domain, with the glossary's terms where it has one.
- Check data where it enters the system, and trust it inside.
- Each test fails on some break in this repository's own code. Behavior a library owns gets a link to its docs instead.
- Prefer deleting code to wrapping it in another layer.
- A comment says why the code is the way it is, never what it does.
- A wrapper or script around a tool replaces a stock usage that fails, and the pull request names both.
