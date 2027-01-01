/** When a window that opens is as it stays, from pictures of it. */

/** A picture, and when it was taken, in milliseconds since the window's program was started. Its points are three bytes each. */
export interface Look {
  readonly ms: number;
  readonly picture: Uint8Array;
}

export type Settled = { readonly ms: number } | { readonly why: string };

/** Up to this part of the points may be different in two pictures of the same window, such as a cursor that blinks. */
const ALIKE = 0.004;
/** A point is different from here on: the three differences of its colours together. */
const DIFFERENT = 40;
/** For how long the last pictures have to be alike. */
const STILL_MS = 1000;

const areAlike = (one: Uint8Array, other: Uint8Array): boolean => {
  if (one.length !== other.length) return false;
  let different = 0;
  for (let at = 0; at < one.length; at += 3) {
    const difference =
      Math.abs(one[at]! - other[at]!) +
      Math.abs(one[at + 1]! - other[at + 1]!) +
      Math.abs(one[at + 2]! - other[at + 2]!);
    if (difference > DIFFERENT) different++;
  }
  return (different * 3) / one.length < ALIKE;
};

/** When the first picture was taken after which all are like the last one. `empty` is the desktop before the start. */
export const settledAt = (empty: Uint8Array, looks: readonly Look[]): Settled => {
  const last = looks.at(-1);
  if (last === undefined) return { why: "no picture was taken" };
  if (areAlike(empty, last.picture)) return { why: "no window was shown" };
  const since = looks.findLastIndex((look) => !areAlike(look.picture, last.picture)) + 1;
  const { ms } = looks[since]!;
  return last.ms - ms < STILL_MS ? { why: "the window still changed when it was last looked at" } : { ms };
};

/** The middle one of an odd number of values. */
export const middleOf = (values: readonly number[]): number =>
  values.toSorted((one, other) => one - other)[Math.floor(values.length / 2)]!;
