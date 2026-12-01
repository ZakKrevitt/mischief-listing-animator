/**
 * Camera moves for property photos. Camera only: the room must not change.
 *
 * A video model can invent detail (a wider room, a window that is not there). Each prompt names
 * one slow move, and every prompt ends with the same instruction to keep the room as it is.
 * That lowers the risk; it does not remove it. Review every clip before it goes on a listing.
 */

export interface Move {
  id: string;
  label: string;
  prompt: string;
}

export const KEEP_THE_ROOM = "the room and everything in it stay exactly the same; only the camera moves; no new objects";

export const MOVES: Move[] = [
  { id: "push-in", label: "Slow push in", prompt: "Slow, smooth camera push in toward the centre of the room, steady and level" },
  { id: "drift-left", label: "Drift left", prompt: "Slow, smooth camera drift to the left, steady and level, gentle parallax" },
  { id: "drift-right", label: "Drift right", prompt: "Slow, smooth camera drift to the right, steady and level, gentle parallax" },
  { id: "crane-up", label: "Gentle crane up", prompt: "Gentle camera crane up, rising slowly and smoothly, steady and level" },
];

export const DEFAULT_MOVE = "push-in";

export function moveById(id: string): Move {
  const m = MOVES.find((x) => x.id === id);
  if (!m) throw new Error(`Unknown move "${id}". Choose from: ${MOVES.map((x) => x.id).join(", ")}.`);
  return m;
}

/** The prompt sent to mischief: the move, then the instruction to keep the room. */
export function movePrompt(id: string): string {
  return `${moveById(id).prompt}; ${KEEP_THE_ROOM}.`;
}
