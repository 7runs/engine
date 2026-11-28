# 7runs

**Created by [Payam Mohammadi](https://impayam.com).**

7runs tests the reliability of an AI agent. Give it inputs and expected behaviors, run each case several times, and open a local HTML report to see which cases pass every time, fail every time, or give mixed results. Save a baseline before changing a model or prompt to measure what changed.

## Get your first report

Use Git, Node.js 22.13+ (22.x) or 24+ and npm. Clone the engine from GitHub and build it locally. npm installs dependencies; these instructions do not install a published 7runs package.

Each CLI test run automatically sends limited technical statistics to help improve 7runs. Review the [privacy policy](https://7runs.dev/privacy#technical-statistics) before installing.

```bash
git clone https://github.com/7runs/engine.git
cd engine
npm ci
npm run build:cli
mkdir 7runs-demo
cd 7runs-demo
node ../dist/index.js init
node ../dist/index.js run example-suite.yaml --reps 7
node ../dist/index.js report latest
```

Expect **14/14 executions passed** across two cases with seven repetitions each. Open the printed HTML path; the JSON report is beside it. The starter needs no model account or API key.

See the [7runs guides and examples](https://github.com/7runs/.github) for more ways to run the engine.

For the three-case command or HTTP examples below, return to the repository root with `cd ..` and use `node dist/index.js`.

## Test your own agent

| If your agent is | Start here |
|---|---|
| An executable or a script that calls an SDK | Copy the [command suite](examples/generic-adapter/suite-command.yaml). Set the command, prompts and checks. |
| A local or hosted HTTP service | Copy the [HTTP suite](examples/generic-adapter/suite-http.yaml). Set the endpoint and the field containing the answer. |
| A Claude Code subagent | Set `adapter.type` to `claude-agent` and point `agent` at the subagent definition. See the [adapter guide](docs/bring-your-agent.md). |

Use deterministic checks for expected text, JSON fields or files. Use `llm_rubric` when judging the answer calls for a model. The judge evaluates each rubric twice, saves both judgments and flags disagreements as `disputed`. A rubric can use the Anthropic Messages API or your Claude Code login. See the [suite and metrics reference](docs/reference.md).

## Commands

From the repository root, pass the following commands to `node dist/index.js`.

| Command | Result |
|---|---|
| `init` | Creates a project configuration, a starter suite and a local run store. |
| `run <suite.yaml>` | Runs the cases and prints their pass counts. Use `--reps`, `--concurrency`, `--filter` or `--label` to control a run. |
| `report latest` | Writes an HTML and a JSON report for the most recent run. You can also supply a run ID. |
| `list` | Lists run IDs, dates, labels and pass counts. |
| `compare <baseline-id> <candidate-id>` | Compares cases by ID and exits with status 1 if any case regressed beyond the threshold. |
| `gen <suite.yaml>` | Asks a model to propose cases and writes a separate draft for review. |

For machine-readable output, add `--json`. To compare with a known-good run during a build, use `run <suite.yaml> --ci --baseline <run-id>`. See the [CI guide](docs/ci.md).

## Technical statistics

`run` automatically sends the engine version, OS family, adapter type, run stage, technical outcome code and a duration range to 7runs. Prompts, agent responses, test definitions and scores, reports, filenames, error messages, account identifiers and keys stay out of these reports. 7runs stores daily counts to find recurring engine failures and compare releases. Network problems with the statistics service leave run results and reports intact.

## Who can use 7runs?

If you are an individual working alone on your own project, you can download, build and run the engine to test it for free, including when you sell the app or charge subscriptions. Use by or on behalf of an organization requires a separate license. That includes testing your employer’s or client organization’s agent even if you are the only developer. [Read the engine license](LICENSE.md) · [View the $999/year organization license and purchase availability](https://7runs.dev/#organization-license)

[Third-party dependency notices](THIRD_PARTY_NOTICES.md)

## Connect an organization account

After building, run `node dist/index.js login`. Sign in at the address printed by the CLI, select your organization, and enter the pairing code. For a sandbox account, use `node dist/index.js login --sandbox`. Use `node dist/index.js account` to check the workspace. The connected CLI checks the organization license before each run and every five minutes during a run. A full refund revokes access. If the licensing service is unreachable, the CLI stops the run ten minutes after the last successful check. Canceling renewal keeps coverage through the paid term.
