---
label: Review rounds per change
input: workflow-step
since: 90d
show: bar
unit: count
needs: [jq]
---
# How often a review of each change ended in changes requested, in the order of their last reviews. A review is a step that ended
# with an outcome that starts with `changes-requested`, or with `approved`. A change without one is left out.
jq -cs '
  map(select(.change and ((.result // "") | test("^(changes-requested|approved)"))))
  | group_by(.change) | sort_by(map(.at) | max)[]
  | {x: .[0].change, value: (map(select(.result | startswith("changes-requested"))) | length), reviews: length, workflow: .[-1].workflow}
'
