# Comparing Claude request sizes

Follow the [lab setup](../README.md#reproduce) first. Run from the parent directory with a clean scratch folder. The comparison starts its own private Core per client and uses a loopback Messages server. The executable is the same for all clients. The CLI can ask for folder trust, so use only the synthetic folder created by this test.

```powershell
python -B cost/compare.py --read-only
python -B cost/compare.py interactive print default preset preset-no-ask
```

Each client sends two fixed inputs. The interactive client receives them via Core. Print mode runs twice with the second invocation resuming the first. The SDK keeps one streaming query open. The probe checks the second request for exactly one copy of the first input, the first reply and the new input. The two persistent clients also have short idle windows before and after the inputs. Title requests receive valid structured JSON so the CLI can accept the first reply.

## Observed on Windows

Claude Code 2.1.348, Agent SDK 0.3.330, Haiku with low effort. All main requests contain synthetic text only, with no tool calls. Values below are sums of the UTF-8 lengths of compact JSON values for `system`, `tools` and `messages`. The latter includes any embedded system messages. Headers and other fields are excluded. The script also prints each size separately.

| Client | Read, Glob, Grep (turn 1 / 2) | Built-in tools (turn 1 / 2) | Additional model requests |
| --- | ---: | ---: | --- |
| Interactive CLI | 15,340 / 15,536 | 59,046 / 59,242 | One title |
| CLI print and resume | 15,052 / 15,248 | 52,794 / 52,990 | None |
| SDK minimal prompt | 7,578 / 7,774 | 49,682 / 49,878 | None |
| SDK Claude Code preset | 15,052 / 15,248 | 57,326 / 57,522 | None |

The interactive CLI and SDK exposed `AskUserQuestion` with built-in tools. Print mode did not. Excluding that tool in the optional `preset-no-ask` control reduced the SDK tool definitions by 4,503 bytes. Matching field sizes do not prove identical content. The SDK [Claude Code preset](https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts) includes safety and tool guidance that the minimal prompt omits.

The fixture sends placeholder usage values. This experiment measures request shape and duplication only. Real model tokenization, cache hits, output length, tool calls, retries, user configuration and subscription limits remain unmeasured. For live [SDK usage](https://code.claude.com/docs/en/agent-sdk/cost-tracking), keep per-turn main-loop usage separate from the cumulative model totals, including any spend restored at resume.
