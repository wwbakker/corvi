---
summary: "A benchmark is the same task given to several approaches, each as a change that is never merged; an agent leads it, and Insights compares them."
from:
  - id: simplicity
    because: "A change has terminals, a workflow, transcripts, measuring and cleaning up already. A runner would be a second way to do all of that."
  - id: native-agent-based-development
    because: "Choosing tasks and judging results is work for an agent. Corvi only has to keep what was found."
context: >
  Insights compared models and workflows over different tasks, so the model with the hard work looked bad, and without quality, so the cheapest
  looked best. The median change of this project took an hour and 145,000 tokens of output, so a benchmark is a few tasks.
reviewed: 2027-01-01
---

| Decision | Reason and boundary |
| --- | --- |
| The tasks are finished changes, done again from the commit that they started at | They are real requests of this project, known to be possible, and have a result to compare with. |
| A trial is refused completion, also with force | Completing merges. Cancelling keeps its transcripts, its branch and what it did not commit. |
| The score is a number from 0 to 10 in the change's record, given by whoever leads the benchmark | It is a judgement and no measurement, so it is no [record of an extractor](records-by-extractors.decision.md). |
| A trial without a score has none, and never 0 | One that looked at the real solution says nothing of its approach. |
| A trial says its own `counted` in the table of costs | A window of before trials would otherwise count them as ordinary changes. |
| The real solution is not hidden from a trial | A worktree shares all commits. The agent that leads searches the transcripts afterwards, and a clone without the later history is for when trials turn out to look. |
| The prompt changes no workflow or profile | Three tasks show only a large difference, so the user decides. |
| What a benchmark asked and found is a file in the project's folder | It outlives its trials ([projects are folders](projects-are-folders.decision.md)). |
