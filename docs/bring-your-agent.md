# Bring your agent

7runs evaluates the final answer from an agent. Each invocation gets one prompt, its attached files and a fresh temporary working directory. The same suite format and matchers work across all four adapters.

| Agent interface | Adapter |
|---|---|
| Local CLI or SDK wrapper | `command` |
| Hosted API or local HTTP service | `http` |
| Claude Code subagent definition | `claude-agent` |
| Existing suite using argument templates and an inherited environment | `shell` |

## Command

The command is an argument array. 7runs starts the executable directly and sends the prompt on standard input. The default text mode treats standard output as the answer and removes one trailing newline. This suite runs against the included agent when invoked from the repository root.

```yaml
name: refund-policy
adapter:
  type: command
  command: [node, examples/generic-adapter/agent.mjs]
  cwd: "."
  env_passthrough: [PATH]
cases:
  - id: refund
    input:
      prompt: "I subscribed 5 days ago, can I get a refund?"
    checks:
      - contains: "REFUND_OK"
```

The default working directory is the temporary directory for that invocation. The example sets `cwd` to the invocation directory so Node can find the script in the repository. Attached files are copied by basename to the temporary directory, even when you change `cwd`. The child receives that path as `SEVENRUNS_SANDBOX` and the directory where you started 7runs as `SEVENRUNS_CWD`.

List the environment variables the executable needs in `env_passthrough`. Include `PATH` when the executable is a bare name such as `node`. On Windows, 7runs also passes through `SystemRoot` when present. A referenced variable must be set before the run.

### A wrapper that reads or returns JSON

Set `input_format: json` to send an envelope like this to standard input. The repetition index starts at zero.

```json
{"input":"Can I get a refund?","files":["policy.txt"],"case_id":"refund","run_index":0}
```

Set `output_format: json` to extract the answer from a JSON response. The default answer field is `output`. For the following response, set `response_path: data.answer`, `usage_path: usage` and `trace_path: trace`.

```json
{
  "data": {"answer": "The customer is eligible."},
  "usage": {"input_tokens": 420, "output_tokens": 38, "model": "my-model"},
  "trace": [{"tool": "policy_lookup"}]
}
```

The answer must resolve to a string. Usage and trace are optional. 7runs recognizes `input_tokens` and `output_tokens`, `prompt_tokens` and `completion_tokens`, or `inputTokens` and `outputTokens`. A command's maximum output defaults to 1 MiB. Set `max_output_bytes` to change it.

## HTTP

The HTTP adapter sends a JSON body on each invocation. Here is an adapter for a service that returns the nested JSON response above.

```yaml
adapter:
  type: http
  url: https://agent.example.com/invoke
  headers:
    Authorization: "Bearer ${MY_AGENT_TOKEN}"
  response_path: data.answer
  usage_path: usage
  trace_path: trace
```

Set `MY_AGENT_TOKEN` in the environment. The suite snapshot keeps the variable reference. If you put a literal secret in the YAML, that value becomes part of the stored suite.

By default, 7runs sends a `POST`. You can also set `method` to `PUT` or `PATCH`. The request includes the prompt, case ID, zero-based repetition index and the contents of each input file, encoded in base64.

```json
{
  "input": "Can I get a refund?",
  "files": [{"name": "policy.txt", "content_base64": "cG9saWN5"}],
  "case_id": "refund",
  "run_index": 0
}
```

Use dotted field paths such as `data.answer` or `choices.0.message.content`. The defaults for JSON responses are `response_path: output`, `usage_path: usage` and `model_path: model`. For an endpoint that returns plain text, use `response_format: text`. The complete request defaults to a 10 MiB limit and the response to 1 MiB. Override them with `max_request_bytes` and `max_response_bytes`. Try the [local HTTP example](../examples/generic-adapter/README.md) before configuring a remote endpoint.

## Claude Code subagent

Point `agent` at a subagent Markdown file, relative to the directory where you start 7runs.

```yaml
adapter:
  type: claude-agent
  agent: .claude/agents/support.md
  max_turns: 10
```

The subagent file supplies a YAML frontmatter `name` and a Markdown instruction body. The adapter also reads optional `description`, `tools` and `model` fields. Set `model` in the adapter to override the subagent's model. The Claude Agent SDK handles authentication. Each execution uses a fresh working directory and excludes user and project settings. The SDK runs with permission prompts bypassed, so use a subagent and tools you trust.

## Legacy shell adapter

The `shell` adapter runs an executable with `args`, inherits the parent process environment, and adds any variables in `env`. To deliver the prompt on the command line, set `prompt_via: argv`. The adapter substitutes `{{prompt}}` and `{{files}}` in arguments. If no prompt template is given in argv mode, it appends the prompt. In the default `stdin` mode it writes the prompt to standard input. The working directory is the invocation's temporary directory. A relative executable path such as `./agent.sh` is resolved from the directory where you started 7runs.

## Failures and retries

| Outcome | How 7runs scores it |
|---|---|
| `ok` | One execution. It passes when every check passes. |
| `agent_error` | One failed execution. Examples include a nonzero exit, an oversized response or an HTTP 4xx/5xx response by default. |
| `timeout` | One failed execution. |
| `infra_error` | Retry up to twice. Successful recovery supplies one scored execution. If retries run out, the run aborts. |

To treat specific HTTP responses as transient transport failures, opt in with a list such as `retry_statuses: [429, 503]`. An incorrect answer counts on the first attempt. Missing command environment variables, invalid JSON responses and incorrect answer paths are configuration errors that stop the run before the runner writes its results.

A command executes with your operating system permissions. An HTTP endpoint receives the prompt and any files you attach. Raw outputs, optional traces and model judgments are stored in the run directory. Use inputs and endpoints appropriate for that data. See the [reference](reference.md) for cost reporting and stored files.
