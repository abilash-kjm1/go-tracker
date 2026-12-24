/** Who made this. Kept in one place so the name is spelt the same everywhere. */
export const AUTHOR = 'Abilash KJM';

export function BuiltBy() {
  return (
    <>
      Built by <strong className="font-semibold text-[var(--fg)]">{AUTHOR}</strong>
    </>
  );
}
