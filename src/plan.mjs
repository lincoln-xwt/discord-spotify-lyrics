// Discord allows 5 card changes in 20 seconds, and many songs have more lines than that.
// The timing of every line is known, so this looks ahead and picks the lines where a change
// helps most. The others are still on the card, as the "next" line.
export const LIMIT = 5, WINDOW_MS = 20_200; // slightly over 20 seconds, to be safe
const AHEAD_MS = 25_000, AHEAD_LINES = 13;

// How bad it is, for each moment line `i` is sung while the card is on line `shown`.
function badness(lines, i, shown) {
  if (shown === i) return 0;
  const isNext = shown !== null && shown < i && !lines.slice(shown + 1, i).some((l) => l.text);
  if (!lines[i].text) return isNext ? 0.2 : 0.4; // no words to miss
  return isNext ? 0.5 : 1;
}

// When to change the card to line `i`, or null to leave it for this line. `now` and `sends`
// (when the card last changed) are positions in the song, in ms. `shown` is the line the card
// is on, or null if it's showing something else.
export function planChange({ lines, i, now, shown, sends, end }) {
  let best = Infinity;
  function look(j, from, on, sent, cost) {
    if (cost >= best) return null;
    if (j >= lines.length || j - i >= AHEAD_LINES || from - now > AHEAD_MS) { best = cost; return { at: null }; }
    const until = Math.max(from, lines[j + 1]?.at ?? end), bad = badness(lines, j, on);
    let found = null;
    if (bad) {
      const at = Math.max(from, sent.length < LIMIT ? -Infinity : sent.at(-LIMIT) + WINDOW_MS);
      if (at < until && look(j + 1, until, j, [...sent, at], cost + bad * (at - from))) found = { at };
    }
    if (look(j + 1, until, on, sent, cost + bad * (until - from))) found = { at: null };
    return found;
  }
  return look(i, now, shown, sends.slice(-LIMIT), 0)?.at ?? null;
}
