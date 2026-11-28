# 7runs reference

## Suite file

A YAML suite requires a name, an adapter and at least one case. Each case needs a unique ID, a prompt and at least one check. This example runs from the engine root and records a positive prediction when the agent’s answer contains `REFUND_OK`.

```yaml
name: refund-eligibility
adapter:
  type: command
  command: [node, examples/generic-adapter/agent.mjs]
  cwd: "."
  env_passthrough: [PATH]
defaults:
  reps: 7
  concurrency: 4
  timeout_s: 30
positive_when:
  contains: "REFUND_OK"
cases:
  - id: refund
    label: positive
    tags: [routine]
    input:
      prompt: "I subscribed 5 days ago, can I get a refund?"
    checks:
      - contains: "REFUND_OK"
```

Case labels are `positive` or `negative` and are optional. Use `--filter <tag-or-id>` to run cases with an exact matching tag or ID. To attach files, set `input.files` to a list of paths relative to the suite file. Each repetition gets its own temporary directory with the files copied by basename. Use distinct basenames when attaching several files. Unknown suite and configuration keys are rejected. See the [adapter guide](bring-your-agent.md) for all four adapter types.

## Checks

An execution passes when the agent returns successfully and every check passes. Any deterministic check can also serve as the suite’s single `positive_when` rule.

| Check | Condition for passing |
|---|---|
| `equals: "text"` | The final output equals the string exactly. |
| `contains: "text"` | The output contains this substring. |
| `not_contains: "text"` | The substring is absent. |
| `regex: "pattern"` | The regular expression matches. The object form accepts `pattern` and `flags`. |
| `json_schema: {...}` | The output parses as JSON and validates against the supplied JSON Schema. |
| `json_path_equals: {path: "items[0].status", value: "ok"}` | The path exists in the parsed JSON and the value matches. |
| `file_exists: "report.txt"` | The path exists in the execution’s temporary directory. |
| `llm_rubric: "criteria"` | The judge returns a pass on both judgments. A disagreement counts as a fail and is listed as `disputed`. |

## Defaults and judging

7runs reads optional project configuration from `7runs.yaml` in the directory where you start the CLI. For repetitions and concurrency, command-line flags override suite defaults, which override project defaults. Built-in defaults are 5 repetitions per case, 4 concurrent invocations and a 60-second timeout per invocation.

```yaml
defaults:
  reps: 5
  concurrency: 4
  timeout_s: 60
judge:
  model: claude-sonnet-5
  transport: messages
prices:
  my-model:
    input_per_mtok: 1
    output_per_mtok: 2
```

The price entries above illustrate USD per million tokens. Supply rates for the model IDs your own agent reports. The report command uses the price table in effect when you render it.

A rubric sends the prompt, agent answer and criteria to a model twice. The default `messages` transport uses the Anthropic Messages API with `ANTHROPIC_API_KEY` from the environment. The `claude-agent` transport uses Claude Code authentication through the Claude Agent SDK. Set `defaults.judge_model` and `defaults.judge_transport` in a suite to override the project’s judge. The engine records the model, transport, prompts and raw judgments for inspection. Deterministic checks require no judge.

## Report metrics

| Metric | Definition |
|---|---|
| Pass rate | Passing executions divided by executions, per case and overall, with a Wilson 95% confidence interval. |
| Stability | A case is `stable_pass` when all repetitions pass, `stable_fail` when all fail and `flaky` when results differ. Flakiness rate is flaky cases divided by cases run. |
| Latency | p50, p95 and maximum execution duration in milliseconds. Percentiles use nearest rank. |
| Modeled agent cost | Reported input and output tokens multiplied by the configured prices. Total and mean use only executions with both counts and a price. Coverage is included. If none can be priced, cost is unknown. |
| Precision, recall and F1 | Computed when a labeled case is run with `positive_when`. Each execution contributes a prediction. The report includes the confusion matrix and marks undefined metrics as `null`. |
| Regression | For each case ID present in both runs, the pass-rate change must strictly exceed the threshold in either direction to be classified as `improved` or `regressed`. See the [CI guide](ci.md). |

The other comparison verdicts are `still_flaky` when both sides are flaky and the change is within the threshold, `unchanged` for other cases within the threshold, and `new` or `removed` when the ID appears on only one side.

## Run records

7runs stores completed runs in `.7runs/runs/<run-id>/` by default. Pass the same `--out <store-root>` to `run`, `report`, `list` and `compare` to use another store.

| File within a run | Contents |
|---|---|
| `meta.json` | Run ID, tool version, label, timing, settings and validated suite snapshot. |
| `results.jsonl` | One result per case and repetition, including check outcomes, duration and any reported usage. |
| `raw/<case-id>/<rep>.json` | Output, adapter details, optional trace and any rubric judgments. |
| `report.html`, `report.json` | Human-readable and machine-readable reports generated by `report`. |

Check failures, agent errors and timeouts each count as one measured outcome. Retryable infrastructure failures get at most two additional attempts. If those attempts are exhausted, the runner aborts before persisting its results.

## Draft new cases

`node dist/index.js gen <suite.yaml>` sends the model example cases and excerpts of attached files, and writes proposals to `<suite-name>.draft.yaml` beside the input suite, using the input filename’s stem. Review the proposed inputs and checks, then copy the cases you want into your suite. IDs that collide with existing cases are dropped and an existing draft file is preserved.

Use `--count` to request a number of cases (default 5), `--model` to choose a model, `--out-file` for a different draft path, and `--transport messages` or `--transport claude-agent` for authentication. Case generation defaults to the Messages API independently of the suite’s judge transport.
