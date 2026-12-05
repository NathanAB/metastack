# Run each pack's own setup instead of copying it

During bootstrap, `metastack` hands issue-tracker, triage-label and domain-doc setup to `setup-matt-pocock-skills`, and model choice and verification-skill offers to `setup-pstack`. On an empty repository it puts off creating a verification skill until there is something to run. `metastack` owns only the joins between the packs: the handoff from planning to building, and which pack wins where two disagree.

## Considered Options

- **Reimplement upstream setup inside `metastack`:** Rejected. The copy is wrong as soon as either pack changes its conventions.

## What others do

- Both packs ship a setup skill for exactly this, so running it is the stock usage. See [mattpocock/skills](https://github.com/mattpocock/skills).
