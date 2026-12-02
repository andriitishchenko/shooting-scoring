# Agent Instructions

## Documentation language and style

Write and maintain all project documentation in English according to ASD-STE100 Simplified Technical English (STE).

This rule applies to user guides, setup instructions, technical references, API documentation, test procedures, release notes, examples, and explanatory code comments. It also applies when an agent edits an existing document. Rewrite the changed text in STE. Do not assume that existing text follows STE.

Use ASD-STE100 Issue 9 (January 2025) and its dictionary as the writing reference. Do not search the web for the specification during routine documentation work.

Apply these rules when you write:

- Use approved words with their approved meanings and parts of speech. Check the STE dictionary when it is available.
- Use one approved word for one meaning. Do not add synonyms for variety.
- Write short, direct sentences. Put one main instruction or fact in each sentence.
- Use the active voice. Use the imperative form for procedures. Give one action in each procedure step.
- Use present tense where possible.
- Avoid idioms, slang, contractions, vague pronouns, and unnecessary words.
- Use technical nouns and technical verbs only when they are necessary. Use each term consistently and explain it when readers need a definition.
- Keep code, commands, API names, data fields, and exact product interface labels unchanged. Explain them in STE English.

Do not claim that text complies with ASD-STE100 based only on how simple it looks. Check the text against the Issue 9 writing rules and dictionary when possible. If you cannot check a word or rule, use clear, direct English and identify the item that needs review.

## Documentation location

All documentation and work notes are in the folder `DOCS`. This folder is local. It is not in git (`.gitignore` has `/DOCS/`).

| File | Content |
| --- | --- |
| `DOCS/DOCUMENTATION.md` | User guide, architecture, security, deployment |
| `DOCS/SETUP.md` | First steps, production server, deploy scripts |
| `DOCS/SERVER.md` | Server settings (environment variables), operation |
| `DOCS/API.md` | HTTP and WebSocket API |
| `DOCS/SCORING.md` | The separate Scoring application |
| `DOCS/regression_testing.md` | Manual regression tests and the checks after a deploy |
| `DOCS/todo.md` | Backlog: done items, open items, and the review backlog |

- Put each new Markdown document in `DOCS`. Only `README.md` and `AGENTS.md` stay in the root and in git.
- Do not add files from `DOCS` to git. Do not use `git add -f` for them.
- When a change has an effect on the behavior, the API, the settings, or the deploy, update the related file in `DOCS` in the same task. Add or change the manual test in `DOCS/regression_testing.md`.
- Links between files in `DOCS` are relative to `DOCS` (for example `[API.md](API.md)`).

## Backlog

Write each defect that you find and do not fix at once to `DOCS/todo.md`, section "Auto-review backlog". Use the next number. Use this format:

```
N. YYYY-MM-DD · high|medium|low|check · `path:line` · One sentence about the defect.
   - Failure scenario: concrete inputs or state, and the wrong result.
   - Fix: the minimal correction, and the test to add.
   - Status (YYYY-MM-DD): Fixed / Not a defect / Checked, with the test name.
```

- Do not delete items. Add a status line when the state changes.
- The backlog is only for defects in the code and the documents of this project. Do not add items about other projects, the hosting account, the server logs, production settings, or the deploy procedure. The user does not count these as defects. Tell the user about them in the answer only.
- Never write secret values (passwords, keys, tokens, hashes) into the backlog or any document. Write only where the secret is.

## Tests

Run all tests from `backend-node` before each commit:

```bash
cd backend-node
npm run test:all
```

- Each defect fix has a test that fails without the fix. Put the server tests in `backend-node/tests`, and the browser script tests in `frontend/tests`.
- Report the real result. If a test was not run, tell the user.

## Git

- Work on a branch `feature/description`. Do not commit to `main` directly.
- Use Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`).
- Stage files by name. Do not give `frontend/scoring` or `DOCS` as a path to `git add`: git stops with an error because these folders are ignored, and the next commands of the same chain do not run.
- Commit, push, and deploy only when the user asks.

## Deploy

- `./deploy_server.sh` copies the working tree (not a commit) to the production server: `frontend/` (without `scoring`), `backend-node/`, and `start_server.sh`. Make sure that `git status` shows no changes before a deploy.
- Run `./deploy_server.sh --dry-run` first.
- On production, `node_modules` is a link to a shared folder. The deploy does not run `npm ci`. Install a new dependency in the shared folder.
- The deploy does not restart the server. The user restarts the site in the alwaysdata panel. After the restart, do the checks in `DOCS/regression_testing.md`, section 13.
- Production settings are in the alwaysdata panel (site environment), not in `backend-node/.env`. `TRUSTED_PROXIES` is `["::1"]`.
- The site log (`~/admin/logs/sites/`) has lines "Upstream starting" with the environment of all applications of the account, with passwords. Do not show, copy, or store these lines. Filter them out (`grep -v "Upstream starting"`) when you read the log.
- Do not send requests to the production site without permission of the user.

## The `frontend/scoring` folder

`frontend/scoring` contains the build of a different project, Archery Scoring. That project has its own source code and its own deployment. Each new build replaces all files in this folder.

- Do not review, change, fix, or delete the files in `frontend/scoring`.
- Do not include `frontend/scoring` in code reviews, regression analysis, searches for defects, or commits.
- If you find a defect in these files, do not fix it here. Tell the user. The user fixes it in the Archery Scoring project.
