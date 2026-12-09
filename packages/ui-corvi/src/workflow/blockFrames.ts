/** Where the canvas draws the frames of a graph's blocks: around the steps that name the block, and
 * around the frames of the blocks inside it. */
import type { WorkflowBlock, WorkflowDefinition } from "@corvi/contracts/change-workflow";

export type BlockFrame = {
  readonly block: WorkflowBlock;
  /** How many blocks are around it. */
  readonly depth: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

/** A step as the canvas has it now; `measured` once it was drawn. */
type DrawnStep = {
  readonly id: string;
  readonly position: { readonly x: number; readonly y: number };
  readonly measured?: { readonly width?: number; readonly height?: number };
};

type Box = { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };

const SIDE = 16;
/** Room for the block's name above its steps. */
const TOP = 32;
/** A step's size until it is measured. */
const STEP_WIDTH = 190;
const STEP_HEIGHT = 56;

/** The frames, the outer ones first. A block with no steps left has none. */
export const blockFrames = (
  definition: WorkflowDefinition,
  drawn: readonly DrawnStep[],
): readonly BlockFrame[] => {
  const blocks = definition.blocks ?? [];
  const frames: BlockFrame[] = [];
  const boxOf = (block: WorkflowBlock, depth: number): Box | undefined => {
    const members = new Set(
      definition.steps.filter((step) => step.block === block.id).map((step) => step.id),
    );
    const boxes: Box[] = drawn
      .filter((node) => members.has(node.id))
      .map(({ position, measured }) => ({
        left: position.x,
        top: position.y,
        right: position.x + (measured?.width ?? STEP_WIDTH),
        bottom: position.y + (measured?.height ?? STEP_HEIGHT),
      }));
    for (const inner of blocks.filter((one) => one.block === block.id)) {
      const box = boxOf(inner, depth + 1);
      if (box !== undefined) boxes.push(box);
    }
    if (boxes.length === 0) return undefined;
    const box = {
      left: Math.min(...boxes.map((one) => one.left)) - SIDE,
      top: Math.min(...boxes.map((one) => one.top)) - TOP,
      right: Math.max(...boxes.map((one) => one.right)) + SIDE,
      bottom: Math.max(...boxes.map((one) => one.bottom)) + SIDE,
    };
    frames.push({
      block,
      depth,
      x: box.left,
      y: box.top,
      width: box.right - box.left,
      height: box.bottom - box.top,
    });
    return box;
  };
  for (const block of blocks) if (block.block === undefined) boxOf(block, 0);
  return frames.sort((a, b) => a.depth - b.depth);
};

/** The innermost frame a point is in. */
export const frameAt = (
  frames: readonly BlockFrame[],
  point: { readonly x: number; readonly y: number },
): BlockFrame | undefined =>
  frames.findLast(
    (frame) =>
      point.x >= frame.x &&
      point.x <= frame.x + frame.width &&
      point.y >= frame.y &&
      point.y <= frame.y + frame.height,
  );
