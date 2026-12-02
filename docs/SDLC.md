# wa-mcp: Software Development Lifecycle

Scope: solo developer, one production environment, personal + business WhatsApp numbers via linked-device
(Baileys), Neon Postgres, Fly.io worker. Rigor is high on quality and security, low on ceremony.

## 1. Principles

1. **Safe by default.** New capability ships read-only or behind a policy flag; sends require approval.
2. **Private data.** The DB holds personal messages. Secrets and message content never go in logs, issues or commits.
3. **Ban-aware.** Unofficial client; anything that raises send volume or reconnect frequency is a risk change.
4. **Small, reversible changes.** One concern per PR; every migration has a rollback note.
5. **Automate the gates, keep the humans for judgment.** CI blocks; the release checklist confirms.

## 2. Lifecycle phases

| Phase      | Activity                                                                                                            | Output                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 1. Plan    | Write a GitHub issue: problem, acceptance criteria, risk tag (`risk:ban`, `risk:privacy`, `risk:data`, `risk:none`) | Issue                  |
| 2. Design  | For `risk:*` items, add a short design note in the issue (data model, policy impact, rollback)                      | Decision recorded      |
| 3. Build   | Branch from `main`, small commits, tests alongside code                                                             | PR                     |
| 4. Verify  | CI gates (see §4) + AI/self review with `/code-review` and `/security-review`                                       | Green PR               |
| 5. Release | Merge, deploy, run release checklist (§6)                                                                           | Tagged release         |
| 6. Operate | Health checks, audit log review, connection monitoring                                                              | Alerts / weekly review |
| 7. Improve | Retro on incidents, update docs and roadmap                                                                         | Backlog                |

Roadmap phases (from the README): P1 foundation (done) → P2 read path → P3 safe write path →
P4 intelligence (embeddings, digests, scheduling) → P5 dashboard → P6 groups/media/business rules.
Each is a milestone; each issue belongs to one.

## 3. Branching and commits

- **Trunk-based.** `main` is always deployable. Short-lived branches `feat/…`, `fix/…`, `chore/…`.
- Even solo, **merge via PR** (squash) so CI runs before `main` changes. Enable branch protection:
  require CI, no force-push.
- Conventional commits (`feat:`, `fix:`, `chore:`, `docs:`); the PR title becomes the squash message.
- Releases tagged `vMAJOR.MINOR.PATCH`; bump MINOR per roadmap phase.

## 4. Quality gates (CI, GitHub Actions)

Every PR must pass:

| Gate                                  | Tooling                                                             | Notes                                                                                                      |
| ------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Typecheck                             | `tsc --noEmit`                                                      | Exists today                                                                                               |
| Lint + format                         | ESLint + Prettier                                                   | To add                                                                                                     |
| Unit tests                            | Vitest                                                              | Policy engine, queue pacing, idempotency, rate limiter                                                     |
| **Mocked-WhatsApp integration tests** | Vitest + a fake `WASocket` and a Postgres service container         | Ingest, search, draft→confirm→send, `delivery_unknown` reconcile, reconnect backoff; no real number needed |
| Migration check                       | Apply all migrations to an empty Postgres, then re-run (idempotent) | Catches broken SQL before prod                                                                             |
| Dependency audit                      | `npm audit --omit=dev`, Dependabot                                  | Baileys updates get a dedicated PR and a manual canary test (§7)                                           |
| Secret scanning                       | GitHub secret scanning + push protection                            | Also a pre-commit hook such as gitleaks                                                                    |
| Static analysis                       | CodeQL                                                              | Weekly + on PR                                                                                             |

Definition of done: acceptance criteria met, tests added, gates green, audit-log coverage for any new tool,
docs/README updated, risk tag handled (see §8).

## 5. Environments (prod only) and how we stay safe

There is one production environment. To compensate for no staging:

- **Local dev uses a Neon branch**, never the prod branch. Migrations are rehearsed on a branch created
  from prod (`neon branches create`) before deploy.
- **The spare number is a permanent canary account** in prod (`account: "spare"`), with its own policy.
  New features are enabled for `spare` first, observed for at least 24h, then enabled for real accounts.
- **Feature gating by policy**, not by deploy: capabilities check `accounts.policy` so a deploy never
  changes behavior for personal/business numbers until you flip the policy.
- **Kill switches:** `pause` (stop all sends/auto-replies) and per-account read-only, available without a deploy.
- Residual risk accepted: a bad deploy hits real accounts. Mitigations are the canary, fast rollback (§9)
  and Neon point-in-time restore.

| Item     | Setting                                                                               |
| -------- | ------------------------------------------------------------------------------------- |
| Hosting  | Fly.io, one machine, `auto_stop_machines = off`, region `iad`                         |
| Database | Neon, prod branch, PITR enabled                                                       |
| Secrets  | Fly secrets (`DATABASE_URL`, `MCP_AUTH_TOKEN`); rotated every 90 days or on suspicion |
| Config   | Env vars only; no secrets in the repo (`.env` is gitignored)                          |

## 6. Release process

1. All gates green on `main`; changelog entry written.
2. **Manual release checklist**, tick each item in the PR/release notes:
   - [ ] Migrations rehearsed on a Neon branch cloned from prod; rollback SQL noted
   - [ ] No new secrets or message content in logs (grep the diff)
   - [ ] New/changed tools are audited and respect policy (read-only, draft/confirm, allowlist)
   - [ ] Send-volume impact reviewed (pacing, hourly cap, jitter unchanged or justified)
   - [ ] Deployed; `/healthz` OK; `connection_status` is `open` for all accounts
   - [ ] **Smoke test on `spare`:** receive a message, search for it, create a draft, approve, send, confirm delivery
   - [ ] Audit log shows the smoke test calls; no unexpected errors for 15 minutes
   - [ ] Real accounts verified still `open`
3. Tag `vX.Y.Z`, publish release notes.
4. Deploy: `fly deploy` (manual at first; move to a CI deploy job on tag once stable).

## 7. Handling the WhatsApp dependency

- Pin Baileys to an exact version. Upgrades are their own PR: read the release notes, run the integration
  suite, deploy, and canary on `spare` for 24h before trusting.
- Monitor for `restricted`/`logged_out`. On `restricted`, sends stop automatically and nothing else is done
  until it clears (never retry-loop).
- Never run bulk sends, mass group adds or rapid reconnect loops. Changes touching pacing need `risk:ban`.

## 8. Security and privacy

| Area             | Control                                                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Auth             | Bearer token compared in constant time; HTTPS only; rotate regularly. Revisit OAuth for claude.ai connectors later.         |
| Data at rest     | Neon encryption at rest; optional app-level encryption for `wa_auth` and message bodies (open item).                        |
| Retention        | Define per-account retention; provide a purge tool (open item). Deleted-for-everyone messages follow the same policy.       |
| Prompt injection | Message content is returned wrapped as untrusted data; tools never act on instructions found in messages.                   |
| Least privilege  | Read-only default; destructive tools (delete, block, remove members) behind explicit opt-in.                                |
| Audit            | Every tool call logged (tool, account, args, outcome); review weekly. Args must not include message bodies where avoidable. |
| Threat review    | Run `/security-review` on any PR tagged `risk:privacy` or touching auth, policy, queue or ingest.                           |

## 9. Operations

- **Health:** Fly HTTP check on `/healthz`; add an alert (e.g. Better Stack/UptimeRobot) and a self-report if any
  account is not `open` for more than 10 minutes.
- **Logs:** structured, no message content or tokens; short retention.
- **Backups:** Neon PITR; test a restore each quarter.
- **Rollback:** `fly releases` + `fly deploy --image <previous>`. For migrations, apply the documented
  down-migration or restore to a Neon point in time. Prefer additive, backward-compatible migrations
  (expand → deploy → contract) so app rollback never needs a DB rollback.
- **Pairing loss:** if `wa_auth` is lost or the account is logged out, re-pair with `pair_account`.
  History older than the stored window may need `request_history_sync`.

## 10. Incident response

1. Contain: `pause` sends, set affected accounts read-only, or `fly scale count 0` if data exposure is suspected.
2. Assess using the audit log and Fly/Neon logs.
3. If a token leaked: rotate `MCP_AUTH_TOKEN`. If the DB leaked: rotate Neon credentials and unlink devices
   from the phones (WhatsApp → Linked devices).
4. Write a short post-incident note in `docs/incidents/` with cause, fix and prevention task.

## 11. Cadence

- **Per change:** issue → PR → gates → release checklist.
- **Weekly (15 min):** audit-log skim, dependency PRs, connection history.
- **Per roadmap phase:** retro and roadmap update.
- **Quarterly:** token rotation, backup restore test, threat-model refresh, Baileys upgrade review.

## 12. Setup tasks to make this real

Not yet implemented; track as issues under a `process` milestone:

1. Add ESLint, Prettier and Vitest; write the fake `WASocket` test harness.
2. Add GitHub Actions: CI (typecheck, lint, tests, migration check), CodeQL, Dependabot.
3. Enable branch protection, secret scanning and push protection.
4. Add PR template with the release checklist, and issue templates with the risk tags.
5. Create the `spare` account and per-account policy flags (`pause`, read-only, allowlist).
6. Enable Neon PITR and set up uptime and connection alerts.
