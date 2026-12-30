---
label: How long the CI takes
input: ci-run
since: 90d
show: line
unit: seconds
needs: [jq]
---
# The middle run of each day that went well, for each workflow; at most eight, those that ran most.
jq -cs '
  map(select(.outcome == "ok" and .duration != null))
  | group_by(.workflow) | sort_by(-length) | .[:8][]
  | .[0].workflow as $name
  | group_by(.at[:10])[]
  | {x: .[0].at[:10], value: (map(.duration) | sort | .[length / 2 | floor]), series: $name, runs: length}
'
