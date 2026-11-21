/* The page layer's stylesheet with a fallback: a wrong slot name here would
   render as the fallback and never be reported. */
export const SURFACE_CSS = `
.hz-surface {
  padding: var(--ui-space-1, 2px);
}
`;
