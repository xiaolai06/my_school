/** Keep the answer's content; remove only formatting that cannot be spoken. */
export function spokenText(text: string): string {
  return text.replace(/```[\s\S]*?```/g, '代码详情请看网页。')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/https?:\/\/\S+/g, '')
    .replace(/[#*_`>|]/g, '').replace(/\r/g, '').trim();
}

/** Bounded TTS requests at sentence boundaries, without discarding the tail. */
export function spokenChunks(text: string, limit = 180): string[] {
  const characters = Array.from(spokenText(text)), chunks: string[] = [];
  for (let offset = 0; offset < characters.length;) {
    const width = offset === 0 && characters.length > limit ? Math.min(limit, 120) : limit;
    let end = Math.min(offset + width, characters.length);
    if (end < characters.length) {
      const floor = offset + Math.floor(width / 3);
      let boundary = -1;
      for (let i = end - 1; i >= floor; i--) {
        if (/[。！？!?；;\n]/u.test(characters[i]!)) { boundary = i + 1; break; }
      }
      if (boundary < 0) {
        for (let i = end - 1; i >= floor; i--) {
          if (/[，,\s]/u.test(characters[i]!)) { boundary = i + 1; break; }
        }
      }
      if (boundary > offset) end = boundary;
    }
    const chunk = characters.slice(offset, end).join('').trim();
    if (chunk) chunks.push(chunk);
    offset = end;
  }
  return chunks;
}
