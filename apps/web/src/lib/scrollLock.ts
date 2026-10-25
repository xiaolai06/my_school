let holders = 0;
let previousOverflow = '';

/** Shared by every module, including dialogs opened inside another dialog. */
export function lockBodyScroll(): () => void {
  if (holders++ === 0) {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--holders === 0) document.body.style.overflow = previousOverflow;
  };
}
