---
label: Tokens per change
input: model-call
since: 30d
show: table
unit: count
needs: [jq]
---
# A row for each model of a change, the change that was worked on last first. The value is all of its tokens, which are three things:
# input that was new to the model (also what it put in its cache), output, and input that came from its cache. The last column is how
# much of all was for subagents. Only sessions of Claude Code and Pi say what they took: the work of other agents is not in here, and "–" is what nothing is known of.
jq -cs '
  def all: map(.tokens | (.input // 0) + (.output // 0) + (.cacheRead // 0) + (.cacheWrite // 0)) | add // 0;
  def told: if . >= 999500 then "\(. / 1e5 | round / 10)M" elif . >= 1e3 then "\(. / 1e3 | round)k" else "\(.)" end;
  def sum(f): map(.tokens | f | values) | if length == 0 then "–" else (add | told) end;
  group_by(.change) | sort_by(map(.at) | max) | reverse[]
  | group_by(.model) | sort_by(-all)[]
  | {
      x: (.[0].change // "no change"), series: (.[0].model // "not known"), value: all,
      "input": sum(.input, .cacheWrite), "output": sum(.output), "from cache": sum(.cacheRead),
      "subagents": (map(select(.subagent)) | if length == 0 then "–" else (all | told) end)
    }
'
