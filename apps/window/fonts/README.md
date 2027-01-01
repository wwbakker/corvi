# Corvi Symbols

The arrows, marks and shapes that programs print in a terminal, such as `⏵`, `✻` and `⎿`. Few monospace fonts have them,
and on Linux Blood looks for a missing character in one other font only, and for an emoji in one with colours. With this
font the window draws them itself, and the same on every platform. Those of two columns are left to the system where that
has them in colour: on a Mac, and on Linux those in its colour font (`coloured_in` in `../core/symbols.blood`).

They come from [Iosevka Term](https://github.com/be5invis/Iosevka) (as patched by Nerd Fonts v3.5.1) and
[Noto Sans Symbols 2](https://github.com/notofonts/symbols), and those of two columns, such as `✅`, from
[Noto Emoji](https://github.com/googlefonts/noto-emoji), all under the SIL Open Font License in `LICENSE`, as is this
font. `symbols.py` made it, and says how to make it again.
