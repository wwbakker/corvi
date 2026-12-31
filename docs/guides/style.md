# Style

For Blood and TypeScript alike. [Writing Blood](writing-blood.md) has what is particular to the language.

## Names and types

- Descriptive names from the subject. No abbreviations but established ones.
- A verb for what does something, `is_`, `has_` or `can_` for what is true or not.
- Give parameters and results their types. In TypeScript: no `any`, no assertion about what comes from outside, and
  `readonly` for what others get.
- Alternatives are an enum, or a union with a tag, and every one of them is handled.

## Functions and files

- Prefer a pure function over one that changes something. Keep what changes inside one owner.
- Return early. Name a value between two steps when that makes the decision readable.
- A file is about one thing, and may have several operations on it. There is no rule of one function per file.
- Extract a helper when it has a name that means something, or removes real repetition. Two pieces that look alike are no
  reason by themselves.
- What nobody else uses is not public. Nothing is public for a test.

## The interface

- Colors come from the theme (`apps/window/theme`), and spacing and type from the parts of a screen (`apps/window/look`), never from a number where it is used.
- Every control has a name, and everything can be done with the keys.
- The same thing looks and works the same on Linux and macOS, unless the system has its own way.

## Comments and guides

- Names and types say what code does. A comment is for what they cannot: a danger, what has to stay true, how long
  something lives, a surprise in what others made.
- Do not tell what the next line does, or how the code came to be. Remove a comment that is not true any more.
- Promise nothing that no test or check holds.
- A rule is in one place, and others link to it. Guides have the current rules, the manual what the product does.
- A TODO names what is missing. Remove it when it is done.
