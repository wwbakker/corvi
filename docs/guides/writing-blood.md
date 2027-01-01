# Writing Blood

What to know before changing Corvi's Blood code. The language has its own guide: `blood guide`, and `blood show <name>` for
anything in the standard library.

## The compiler

`packages/blood` pins one version, uses it when it is installed, and downloads it otherwise. Run it from `apps/`:

```sh
blood check server/changes --slot mine    # types of one package
blood test server/changes --slot mine     # and its tests
blood map server/changes --slot mine      # its files, with what each has
blood show corvi_changes.Changes --slot mine   # one thing: a service, a function, a type
```

- Two runs in one slot stop each other. Give yours a name.
- One file that does not load stops the whole workspace.
- Blood has no formatter yet: write like the code around it, with lines up to about 180 characters.
- After a change of a `package.blood`: `blood pkg lock`.
- Without the pinned version on your PATH ("toolchain … is not installed"), write `bun ../packages/blood/src/node/main.ts` for `blood`.
- Test the window with `bun run test:window`, also for one test (`bun run test:window "<part of its name>"`). Some tests need what
  that sets up, and a plain `blood test` of all of them runs for minutes, without a word, when the code does not compile.

## A failure that ends the program

An index out of range, a sum that overflows, a slice through the middle of a character and a division by zero **end the
whole process**: the server with every open request, or the terminal host with every shell. Look at what comes from a
client, a file or another program before it is an index or in a sum. `get`, `checked_add` and `std.num.parse_u64` answer
instead of ending.

## Services and layers

What touches the world is a service, and a function names those it needs (`needs { std.sys.Fs, corvi_settings.Settings }`).
A test provides others.

- A subject offers one service. Its layer holds what is shared: a plain `struct` with `Shared<Mutex<T>>` in it, and
  `new`, `share` and `release`. A `linear struct` cannot be shared between threads.
- `Shop` in `apps/server/server/src/main.blood` makes these at the start, and `attend` provides them to the thread of each
  connection.
- A thread that answers a request cannot start another one. What goes on after the answer is handed to a helper that has a
  thread from the start: `Errands`, or a `Duty`.
- Never wait for a program, a file or another computer while you hold a lock.

## Refusing

`corvi_base.Refusal` is the one failure of the server: what is wrong in one sentence, and its status of HTTP. `wrong` is for
a request that cannot be right, `missing` and `conflict` for the world being otherwise, `broken` for what failed here, and
`stopping` for what Corvi cut off because it stops: never keep that as an answer. Say what was wrong with what, and not how
the code found out.

Something that could not be found out is not the same as something that is not there. Never answer an empty list for a
failure, above all where something is removed afterwards.

## Files

- A file that a user or another version of Corvi can have written is read and written as `std.json.Value`, or edited in
  its text (`corvi_text`), so that what this version does not know stays.
- Reading a file, changing it and writing it is one operation, in the service that owns the file. Two of them at the same
  time otherwise lose one.
- `corvi_base.write_with` puts a whole file in place. Never use it on a file that is locked with `flock`: it is another
  file afterwards.

## Tests

Tests of a package's own rules are in `src/<name>_tests.blood`. What the server does as a whole is tested from the outside
([testing](testing.md)). The lint asks that a test asserts something, always, and that nothing is `pub` that
nobody uses.

## The lint

`bun run lint` lints all Blood code, and every finding fails it, also what Blood calls advice. A rule that is not worth following is
off for everybody, in `apps/blood-lint.json` or the one of the terminal host. `blood lint --help` says what else can be set there.
