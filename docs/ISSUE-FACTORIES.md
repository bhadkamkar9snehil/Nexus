# Repository-backed GitLab issue factories (#28)

A factory uses the existing GitLab issue webhook, trigger ledger, fleet job scheduler and named agent profile. The coordinator can dispatch to its own agent or an eligible agent on a paired computer. A factory does not add a second scheduler or accept arbitrary shell commands.

## Configure

1. On the coordinator, configure NEXUS_FACTORY_GITLAB_URL with the approved GitLab server URL, and NEXUS_FACTORY_GITLAB_TOKEN with a credential scoped to the intended project. The monitor process must inherit those environment variables. The credential needs repository file reads and issue label/comment updates, plus issue closure only if that policy is required. Do not place the credential in repository files or trigger rules.
2. Configure an existing agent profile with the required runtime, workspace and grants. Its address is the factory's command selection. Use the existing supported adapter instead of a free-form executable command.
3. Configure GitLab issue webhooks through the existing Nexus webhook receiver. Create the trigger, doing and handback labels in the intended GitLab project.
4. Commit a factory JSON definition and its Markdown instructions to that project. Example .nexus/factory.json:

```json
{
  "schema": 1,
  "label": "nexus:auto",
  "instructionsFile": ".nexus/factory.md",
  "target": "workstation/codex",
  "kind": "implement",
  "project": "example",
  "full": true,
  "acceptance": "Return the change reference, focused check results, and remaining blockers.",
  "doingLabel": "doing",
  "handbackLabel": "needs-review",
  "closeOnSuccess": false,
  "maxPerDay": 4,
  "deadlineMinutes": 60,
  "evaluations": [
    "Only new matching issues dispatch to the named agent.",
    "The result identifies the actual change and its check results."
  ]
}
```

Set project to the existing Nexus routing project ID, or null when the task does not require a project. Set full to false for a read-only factory. All existing route, profile and peer grants still apply.

5. Open Fleet > Automation > Schedules and triggers and pick the Issue factory template. Enter the exact GitLab project, full commit SHA and repository definition file. Save in Test mode. Nexus imports the immutable JSON and instructions; the UI shows the loaded settings and evaluation criteria. A previously imported snapshot can be retired without contacting GitLab.
6. Create a new matching issue. Testing records a route preview and the factory evaluation list without starting the agent or altering the issue. Inspect the recorded preview. Switch the unchanged definition to Production after an eligible shadow preview. A changed definition requires its own shadow preview. Production starts only on subsequent matching issue-open events.
7. Set Retired to stop new runs. Existing pending work cannot dispatch under a changed or retired definition.

## Run lifecycle

The coordinator validates the exact issue and trigger label, marks it doing, and dispatches the existing durable fleet job. The agent should use its authorized tools for the work, not change the issue lifecycle independently. Ask it to report concrete evidence and conclude with one of these lines:

- NEXUS_FACTORY_OUTCOME: complete
- NEXUS_FACTORY_OUTCOME: handback

The coordinator records job status, agent, definition SHA, result and disposition in one GitLab note. It removes the doing label and adds the handback label by default. If the repository definition explicitly sets closeOnSuccess true and the job reports completed with the complete footer, the coordinator closes the issue after the note is confirmed. This is a configured disposition based on agent-reported evidence, not independent business verification. Failed or incomplete work remains open. A basic credential-pattern check withholds suspicious result text; it is not a comprehensive DLP system.

The trigger ledger persists report intent before a POST. If its response is lost, Nexus looks for the exact previously recorded note instead of posting again. GitLab label updates are idempotent. Reporting state, note ID, disposition and errors appear in the Fleet UI. An unknown external outcome requires reconciliation rather than automatic repeat execution. If the operator removes or changes the factory while an issue is in progress, reporting is held for the operator. The run cap applies separately to shadow and production runs per UTC day. The current coordinator is the single owner of a factory; do not activate the same rule on multiple coordinators.

Existing schedule rules and unversioned issue triggers keep their previous dispatch-only behavior. Convert old issue rules using Use repository definition. New issue factories default to Testing. The repository definition is pinned, so unreviewed changes in a mutable branch do not alter active behavior.
