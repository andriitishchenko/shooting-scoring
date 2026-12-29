# Agent Instructions

## Project map

- Node.js server: `backend-node/`. Browser pages (plain JavaScript): `frontend/`. Base branch: `main`.
- `backend/` is the old FastAPI service. Do not change it.
- `frontend/scoring` is the build of a different project (Archery Scoring). See the hard rules.

## Documentation

- Write all documentation and explanatory code comments in English ASD-STE100 (Issue 9). Load the skill `ste-docs` before you write.
- All documentation and work notes are in the local folder `DOCS`. It is not in git (`.gitignore` has `/DOCS/`).
- `DOCS` files: `DOCUMENTATION.md` (user guide, architecture, security, deployment), `SETUP.md` (first steps, deploy scripts), `SERVER.md` (environment variables), `API.md` (HTTP and WebSocket API), `SCORING.md` (the Scoring application), `regression_testing.md` (manual tests, checks after a deploy).
- Put each new Markdown document in `DOCS`. Only `README.md` and `AGENTS.md` stay in the root and in git. Do not add files from `DOCS` to git. Do not use `git add -f` for them. Links between files in `DOCS` are relative to `DOCS`.
- When a change has an effect on the behavior, the API, the settings, or the deploy, update the related file in `DOCS` in the same task. Add or change the manual test in `DOCS/regression_testing.md`.
- `DOCS/regression_testing.md` is large. Search with `rg -n`. Read only the matching line ranges.

## Backlog and review

- The backlog is in the issues of the local Forgejo, repository `projects/shooting-scoring`. Do not keep a backlog in files.
- Make an issue for each defect that you find, before you fix it or report it. Load the skill `backlog-review` for the format, the scope, and the review procedure.
- The backlog is only for defects in the code and the documents of this project.

## Tests

- Run `npm run test:all` in `backend-node` before each commit.
- Each defect fix has a test that fails without the fix. Server tests: `backend-node/tests`. Browser script tests: `frontend/tests`.
- Report the real result. If a test was not run, tell the user.

## Git

- Work on a branch `feature/description`. Do not commit to `main` directly.
- Use Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`).
- Stage files by name. Do not give `frontend/scoring` or `DOCS` as a path to `git add`: git stops with an error because these folders are ignored, and the next commands of the same chain do not run.
- Commit, push, and deploy only when the user asks. Never force push to `main`.

## Hard rules

- Ask the user before you delete a file.
- Do not add database migrations. Change the one schema item in `backend-node/src/db/migrations.js` in place. A test checks `migrations.length`.
- Do not review, change, fix, delete, or commit the files in `frontend/scoring`. Do not include them in reviews or searches for defects. Tell the user about a defect there. The user fixes it in the Archery Scoring project.
- Do not send requests to the production site without permission of the user.
- Deploy only with `./deploy_server.sh`. Load the skill `deploy` first.
- Do not show, copy, or store lines "Upstream starting" from the site log. They contain passwords.
- Never write secret values (passwords, keys, tokens, hashes) into any document. Write only where the secret is.
