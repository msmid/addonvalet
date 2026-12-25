# The CLI and the index builder are workspace packages in one repository

The index builder (ADR-0005) needs facts adv already encodes: when a GitHub release is installable, which game versions mean which flavor, WoWInterface's list format, and the index file's format, which the builder writes and adv reads. So the repository becomes a Bun workspace with the CLI and the index as separate packages, and the shared code lives in one place. A change to the index format and the adv code that reads it land in one commit, under one test run.

## Considered Options

- **A separate repository for the index.** Rejected: the shared code would have to be copied or published as a package, and copies drift, so the index would call an addon installable that adv then refuses.
- **An `index/` folder in the current layout, importing from `src/`.** Rejected in favour of proper workspaces: package boundaries make what each side depends on explicit.
