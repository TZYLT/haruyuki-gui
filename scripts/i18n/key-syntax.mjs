/**
 * The frozen catalogue key grammar.
 *
 * One definition for the two readers that filter a literal by its shape: the
 * gate's I4 rule, which rejects a declared key outside the grammar, and the
 * key-table reader, which refuses to treat a sentence in a table as a key. A
 * second copy would let the two disagree about what a catalogue key looks like.
 */

/** Frozen key format: a namespace, then two to four lowerCamelCase segments. */
export const KEY_PATTERN = /^[a-z][a-zA-Z0-9]*\.[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*){0,2}$/;
