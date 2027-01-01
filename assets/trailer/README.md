# The trailer

The film of Corvi: 76 seconds, made from the code in this folder with [Bloodshot](https://github.com/anomalyco/bloodshot).
[Why it is code](../../docs/principles/decisions/trailer-in-code.decision.md).

```sh
bun run trailer --still 11.5   # one frame, to look at
bun run trailer --check        # every frame: what moves, can be read, and is on the screen
bun run trailer --draft        # small and grainy, to judge how it moves
bun run trailer                # the film: corvi.mp4 and corvi-small.mp4, in the folder out
```

It is made on Linux, with a graphics card that traces rays. Besides what a build of Corvi needs, Bloodshot needs `git`, `ffmpeg`, and the
development files of FFmpeg, cairo, libpng, FriBidi, GLU and ICU; it names what is missing. The first time takes some minutes more, to get Bloodshot and to take
pictures of the window. Remove the folder `shots` in `out` to take them again.

- `main.blood` is the cut: which scene begins at which beat. Everything that moves or sounds is on those beats, two a second.
- `look.blood`, `shapes.blood` and `raven.blood` are what the scenes share; each other file is a scene, and `score.blood` is the sound.
- What lands or falls does so at a constant of its scene, which the sound effects read: move one, and its sound moves along. The music is
  written in bars of the whole film, and a few words that follow each other fast have their times in both places: look in `score.blood`.
- A new word has to be in `SAID`, or the film stops at it.

What it shows is made up. What it claims is not: see [the decision](../../docs/principles/decisions/trailer-in-code.decision.md)
before you change a word or a figure.

To publish it, drop `corvi.mp4` in a comment box on GitHub, or `corvi-small.mp4` when that is too large for it, and put the
address that this makes on a line of its own in the README of the repository.
