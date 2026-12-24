// SPDX-License-Identifier: MIT

/**
 * Sequence numbers: `X-Cloudmap-Seq` is a positive integer, strictly increasing per
 * `(sourceId, agentId)`. A server keeps the last completed seq per pair and treats
 * `seq <= lastSeq` as a replay (answered `202 { accepted: false, lastSeq }`, never enqueued).
 */

/** The first sequence number an agent sends. */
export const FIRST_SEQ = 1;

/** Outcome of comparing an incoming seq with the last accepted one. */
export type SeqDecision = 'accept' | 'replay' | 'invalid';

/** Immutable per-pair state. */
export interface SeqState {
  /** Last completed sequence number; `0` before the first message. */
  readonly lastSeq: number;
}

const SEQ_PATTERN = /^[1-9][0-9]*$/;

/** `true` for a positive safe integer. */
export const isValidSeq = (value: number): boolean => Number.isSafeInteger(value) && value >= FIRST_SEQ;

/** Parses the `X-Cloudmap-Seq` header strictly (decimal digits, no leading zero, no sign). */
export const parseSeq = (text: string): number | undefined => {
  if (!SEQ_PATTERN.test(text)) return undefined;
  const value = Number(text);
  return isValidSeq(value) ? value : undefined;
};

/** Classifies `incoming` against `lastSeq`: `accept` when strictly greater, `replay` when not, `invalid` when malformed. */
export const classifySeq = (lastSeq: number, incoming: number): SeqDecision => {
  if (!isValidSeq(incoming)) return 'invalid';
  return incoming > lastSeq ? 'accept' : 'replay';
};

/** `true` when `incoming` was already seen (or swept) — the replay-detection helper. */
export const isReplay = (lastSeq: number, incoming: number): boolean => classifySeq(lastSeq, incoming) === 'replay';

/** Fresh state; `lastSeq` defaults to `0` (nothing accepted yet). */
export const initialSeqState = (lastSeq = 0): SeqState => Object.freeze({ lastSeq });

/** Agent side: the next seq to send and the advanced state (the input is untouched). */
export const nextSeq = (state: SeqState): { readonly seq: number; readonly state: SeqState } => {
  const seq = state.lastSeq + 1;
  return { seq, state: initialSeqState(seq) };
};

/** Server side: decides on `seq` and advances the state only on `accept`. */
export const acceptSeq = (state: SeqState, seq: number): { readonly decision: SeqDecision; readonly state: SeqState } => {
  const decision = classifySeq(state.lastSeq, seq);
  return { decision, state: decision === 'accept' ? initialSeqState(seq) : state };
};
