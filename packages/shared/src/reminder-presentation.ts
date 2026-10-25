/** The preview and delivery use the same wording, without a second model call. */
export function reminderAnnouncementText(value: { title: string; note: string }): string {
  const clean = (text: string) => text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  const sentence = (text: string) => /[。！？.!?…][”’」』"']?$/u.test(text) ? text : `${text}。`;
  const title = clean(value.title), note = clean(value.note);
  if (!title) return '';
  // Keep the user's times, places and instructions; do not invent urgency.
  const lead = /^(?:提醒(?:你|您|一下)|温馨提示|(?:提示|提醒)(?:[：:，,\s]|$))/u.test(title) ? '' : '提醒一下，';
  return lead + sentence(title) + (note && note !== title ? sentence(note) : '');
}
