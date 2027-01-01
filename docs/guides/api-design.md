# API design

## Subjects, and what is made of them

A package owns a coherent subject and offers what can be done with it. What needs several subjects is made of them in the
program (`apps/server/server`). Prefer an operation that is useful without its first caller:

- Git gets a repository, a branch and a folder, and answers facts. It does not get a whole change, and writes no record.
- A change is read and written by `changes`, which starts no programs.
- A tracker answers facts about an issue, a build or a pull request. The client decides about colors.

Do not make it more general than what is asked of it now. One real caller, and another one where there is one, is enough to
judge an API by. A package does not need two implementations to be worth having.

## What is public

- Names say what is done to what: `remove_worktree`, not `run` or `process`.
- Prefer a structure with names over several booleans or a long row of parameters. Use an enum for alternatives, not
  options that exclude each other.
- `Option` is for what may be absent. Something that has to be there fails with a sentence that names it.
- An operation that removes something says which facts it looks at again, and what a confirmation allows. What a client
  saw a while ago gives no permission to remove what is there now.

## The HTTP API

A route reads the request, asks a subject, and writes the answer. It decides nothing else.

`apps/api/shapes.json` is the contract:

| Part | Has |
| --- | --- |
| `answers` | What each address answers when it is right |
| `requests` | What each address takes |
| `types` | The shapes that these use by name |

A shape is the name of a kind (`"string"`) or of a type, a list with the shape of its elements (`["Change"]`), or an
object. `"key?"` may be absent, `{ "*": … }` has any keys, `{ "=": […] }` is one of these values, and `{ "|": […] }` one of
these shapes. `packages/test-support/src/node/shapes.ts` reads it.

- Change the file first, then the type of the same name in `apps/api`, then the server and the clients. The suite of the
  server fails on an answer that is not in the file, and on a request it takes that is not.
- A client that is older than the server is normal: a phone, or another Corvi. Add a field, and do not change what one
  means. A client ignores what it does not know.
- So a field that is added later has a default in its type, since an older server does not say it. A word that can get a
  new one is a `str` in what a client reads: an unknown word of an enum makes the whole answer unreadable.
- A route reads a body with `corvi_base.read_body<corvi_api.…>`, which answers a wrong one with a 400 and one sentence. The
  subject gets the type, and checks the words and the lengths it has rules for. A refusal is `{ "error": "…" }`.
- In a type that is sent, a default means "not said", and never what one client happens to want: the sender says that. When
  empty is something else than not said, it is an `Option`.
- `null` takes out what is there, for the fields that `corvi_base.read_edit` names, and is refused for any other. A type reads
  it as "not said", so the server asks the body as well: `corvi_base.cleared` and `is_null`. Only what
  goes into a file as it was sent, such as a change's repositories, is taken from the raw body.
- A secret never goes out, also not inside a settings file that a client asks for.
- The types are structures without methods in `apps/api` (`corvi_api`): what is done with one is a function of who does it, and
  only how both the server and a client word one (`leftover_size`) is beside it. What the phone app uses is in `apps/api/phone`,
  in the same namespace. Anything else there offers phones an update for nothing.
- The types of a workflow are in `apps/flow` (`corvi_flow`), beside its rules.

News says what changed, and is not a history: a client that was away reads everything again.

## Doing things twice

- Every operation that changes something says what happens when it is asked twice: it does it again, joins what is going on,
  or refuses. Where a client may ask again after a lost answer, it gives a key.
- Writing down how far something got does not make it happen once. Nothing that removes, merges or deploys is repeated by
  itself.

## Before you build one

For a new or changed API, write down shortly, in the task: who owns it and what it does not do, its signatures and how it
refuses, a real call, what happens when it is asked twice or stopped halfway, what it does to files that exist, and which
tests hold it. Ask the owner before a new package or another rule of the architecture.
