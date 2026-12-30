---
label: How long commands take
input: command
since: 30d
show: line
unit: seconds
needs: [jq]
---
# The middle run of each day, for the five commands that took the most time together. What ran together with something
# else is left out: how long each part of it took is not known.
jq -cs '
  map(select((.outcome == "ok" or .outcome == "failed") and .duration != null and (.commands | length) == 1))
  | group_by(.commands[0]) | sort_by(-(map(.duration) | add)) | .[:5][]
  | .[0].commands[0] as $name
  | group_by(.at[:10])[]
  | {x: .[0].at[:10], value: (map(.duration) | sort | .[length / 2 | floor]), series: $name, runs: length}
'
