# How this project is built with AI coding agents

The project is built through a planned series of prompts (about 10–20). A human owner runs each prompt in a coding agent; an architect role writes the prompts and reviews every result.

## Roles

| Tool | Used for |
|------|----------|
| Claude Code | Multi-file and infrastructure work: database, RLS, pipeline, queue, server, CI |
| Cursor | UI and design implementation with fast visual iteration |
| Codex | Isolated parallel tasks (tests, eval fixtures, error-code tables) and independent review of pull requests written by another agent |

## Rules

1. **Contracts before parallel work.** Database schema, shared TypeScript types and API contracts are written and frozen first.
2. **One prompt = one branch = one pull request.**
3. **File ownership.** Each prompt lists the files it may touch. Two agents never work on the same files at the same time.
4. **Every prompt contains:** goal, context to read, allowed files, acceptance criteria, required tests, explicit "do not" list.
5. **Done means:** CI green, review passed, docs/ADR updated.
6. **One source of agent rules.** `AGENTS.md` holds the rules; `CLAUDE.md` and `.cursor/rules` only point to it, so the three tools never follow conflicting instructions.
7. **Cross-review.** Code written by one agent is reviewed by a different one before merge.
