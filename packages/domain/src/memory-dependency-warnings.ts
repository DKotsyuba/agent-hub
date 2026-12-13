/** Dependency issues reported by Agent Memory for one note or document revision. */
import { array, bool, count, object, optional, text, type Decoded } from './schema.ts';

/** One confirmed or possible issue and the ordered traversal from its dependent revision. */
export const dependencyWarning = object({
  issue: count, possible: bool, target: text, reason: text,
  trace: array(object({ source: text, kind: text, target: text })),
});
export type DependencyWarning = Decoded<typeof dependencyWarning>;

/** Older residents and revisions without warnings may omit the field. */
export const dependencyWarnings = optional(array(dependencyWarning));
