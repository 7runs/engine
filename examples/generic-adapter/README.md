# Run the same agent through a command or HTTP

The two suites ask the same three questions about refunds, cancellations and unrecognized requests. Both call the same deterministic classifier, so you can change how 7runs reaches the agent while keeping the checks and expected answers the same.

## Command

From the repository root, build the CLI and run the command suite.

```bash
npm ci
npm run build:cli
node dist/index.js run examples/generic-adapter/suite-command.yaml --reps 7
node dist/index.js report latest
```

Open the printed HTML path. Each of the three cases should pass seven times. The suite passes the prompt on standard input and reads the answer from standard output. [Command suite](suite-command.yaml) · [Agent executable](agent.mjs)

## HTTP

In a terminal at the repository root, start the local endpoint.

```bash
node examples/generic-adapter/server.mjs
```

Once it prints its listening address, run the following in a second terminal at the repository root.

```bash
node dist/index.js run examples/generic-adapter/suite-http.yaml --reps 7
node dist/index.js report latest
```

The suite posts each prompt to `http://127.0.0.1:8787/` and reads the `output` field of the JSON response. You should see the same 21 passes. Stop the server with Ctrl+C in its terminal. [HTTP suite](suite-http.yaml) · [Local server](server.mjs) · [Shared classifier](logic.mjs)

To test a different agent, change the command or URL and replace the cases with your own inputs and expected results. The [adapter guide](../../docs/bring-your-agent.md) covers working directories, authentication, attached files and response formats.
