---
summary: "Corvi copies the small text files of a workspace's changes and of its backlog to a git repository of its own, commits them each minute, and pushes that where the user said."
from:
  - id: plain-files-on-disk
    because: "Git already stores, versions and compares text files, so a copy in a repository is all that a history takes."
  - id: project-history-by-corvi
    because: "Plans and answers are written by agents while nobody looks too, and where they go is as much the user's to decide."
  - id: simplicity
    because: "A folder with only copies needs no rules for the checkouts, archives and transcripts that are around the files."
context: >
  The files are in three places: the changes, their archive and the backlog. Those of 350 changes are about 9 MB,
  beside 3.7 GB of transcripts.
reviewed: 2027-01-01
---

| Decision | Reason and boundary |
| --- | --- |
| A repository per workspace, with copies | A change that goes to the archive does not move in it, and no checkout with a git of its own is ever in it. |
| The files that are kept are named | What is new in a change's folder does not get in, or out of this computer, by accident. Transcripts can be large and have secrets in them. |
| Nothing is taken out of the copy | A file that is not there can be deleted, or be on a disk that is not mounted. Nobody has to guess, and the last version is there to find. |
| A change stays in the history where it began, also when its workspace is gone | Elsewhere such a change is shown with the first workspace. Here that would send its plans to a backup that the user set for something else. What is gone has no settings, so nothing of it goes out. |
| A commit each minute in which something changed | Waiting until the files are quiet, as for a project, keeps fewer versions and takes more rules. Here nobody reads the log for its own sake. |
| Pushed where the workspace's own setting says; never forced, and nothing taken in | It is the backup of one computer. Two workspaces with one repository would refuse each other's commits. |
| What fails is an event, told once a day at most | There is no page that shows it, and a backup is missed only when it is needed. |
| While an older version is checked out, nothing is copied or committed | Somebody reads it then. It is asked before the copying and again before the commit, as it can be checked out in between; what was copied by then is put back. |
| It is read, and put back, with git | It is a plain folder that an agent can read as well. |

## Trade-off

A deleted backlog entry stays in the folder and in the backup, and what is overwritten within a minute is lost.

The code is in `apps/server/history`.
