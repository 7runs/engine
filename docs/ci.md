# Catch agent regressions in CI

Compare a candidate against a saved run of the same cases. A normal `run` records pass and fail outcomes. Adding `--ci --baseline` also checks whether any case’s pass rate dropped far enough to fail the build.

Start in the [engine source checkout](../README.md#get-your-first-report). To copy a workflow into your own agent repository instead, use the [GitHub Actions setup guide](https://github.com/7runs/.github/blob/main/examples/github-actions/README.md).

## Save a baseline

Build the CLI from the engine root and run the suite at a known-good revision. The following commands create a store named `eval-baseline` and write the run ID to a text file.

```bash
npm ci
npm run build:cli
node dist/index.js run examples/generic-adapter/suite-command.yaml \
  --reps 7 --label baseline --out eval-baseline --quiet > eval-baseline-id.txt
```

Make `eval-baseline/runs/<id>/` and `eval-baseline-id.txt` available to the CI job. For the included deterministic example, you can commit both. For a suite with sensitive prompts, outputs or model transcripts, restore them from an access-controlled artifact store. Keep the same baseline ID across candidate runs until you deliberately replace it.

## Compare a change

```bash
node dist/index.js run examples/generic-adapter/suite-command.yaml \
  --reps 7 --out eval-baseline --ci --baseline "$(cat eval-baseline-id.txt)"
```

The candidate is written to the same store. `--baseline latest` also works and resolves before the candidate starts. An explicit ID keeps subsequent runs tied to the original baseline. Add `--json` to get the run summary and per-case comparison in one document.

A case regresses when its pass rate drops by **more than**
`max(0.2, 1.96 × sqrt(p × (1 − p) / N))`, where `p` is the baseline pass rate and `N` is the smaller execution count for that case. A change from 5/5 to 4/5 equals the 20-point threshold, so it passes this comparison. A change from 5/5 to 3/5 exceeds it, so CI fails. A new or removed case is shown in the comparison and does not trigger the regression exit code.

## GitHub Actions

This workflow assumes the baseline directory and ID file created above are present at checkout. It runs the candidate, renders its report and compares the two stored IDs. Separating the commands preserves the report when a regression fails the job.

```yaml
name: Agent evaluations
on: [pull_request]

jobs:
  evaluate:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22.23.1
      - run: npm ci
      - run: npm run build:cli

      - name: Run candidate
        id: candidate
        run: |
          run_id=$(node dist/index.js run examples/generic-adapter/suite-command.yaml \
            --reps 7 --out eval-baseline --quiet)
          echo "run_id=$run_id" >> "$GITHUB_OUTPUT"

      - name: Render report
        id: report
        env:
          RUN_ID: ${{ steps.candidate.outputs.run_id }}
        run: node dist/index.js report "$RUN_ID" --out eval-baseline

      - name: Compare against baseline
        env:
          RUN_ID: ${{ steps.candidate.outputs.run_id }}
        run: node dist/index.js compare "$(cat eval-baseline-id.txt)" "$RUN_ID" --out eval-baseline

      - name: Upload candidate reports
        if: ${{ !cancelled() && steps.report.outcome == 'success' }}
        uses: actions/upload-artifact@v4
        with:
          name: agent-evaluation-reports
          path: eval-baseline/runs/${{ steps.candidate.outputs.run_id }}/report.*
```

For a completed comparison, exit status `0` means no case crossed the regression threshold and status `1` means at least one did. A missing baseline or invalid suite returns `2`. Adapter infrastructure or judge failures return `3`. Keep the same case IDs across revisions so the [comparison](reference.md) can match them.
