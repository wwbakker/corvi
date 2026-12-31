---
label: Time per workflow step
input: workflow-step
since: 90d
show: table
unit: seconds
needs: [jq]
---
# The middle time that a step took, of those that were finished, for each workflow. "waited" is how much of all the time together
# is known to be waiting for the user: a halt, a step of the user, or a question that the agent stopped for. An agent that waited in
# its terminal is not in it, so where nothing is known there is a dash.
jq -cs '
  def told: if . >= 3600 then "\(. / 360 | round / 10)h" elif . >= 60 then "\(. / 60 | round)m" else "\(round)s" end;
  map(select(.outcome == "ok" and .duration != null))
  | group_by([.workflow, .step]) | sort_by([.[0].workflow, -(map(.duration) | add)])[]
  | {
      x: (.[-1].label // .[0].step), series: .[0].workflow, value: (map(.duration) | sort | .[length / 2 | floor]),
      times: length, "in all": (map(.duration) | add | told), waited: (map(.waited // empty) | if length == 0 then "–" else (add | told) end)
    }
'
