// The animated story on the Architecture page, in plain words. Data only, no DOM.
// `at` is a place in PLACES. Times are the medians from the README benchmark.

export const PLACES = [
  { name: 'You', does: 'Ask a question', tech: 'Browser' },
  { name: 'Front door', does: 'Checks the request', tech: 'Express' },
  { name: 'Same words?', does: 'Looks for this exact question', tech: 'Redis' },
  { name: 'Same meaning?', does: 'Looks for a similar question', tech: 'pgvector' },
  { name: 'Documents', does: 'Finds facts you added', tech: 'pgvector' },
  { name: 'Gemini', does: 'Writes a new answer', tech: 'Google AI' },
];

const door = {
  at: 1,
  title: 'The front door checks it',
  text: 'Is it a real question? Is one person sending too many? If all is fine, the question goes in.',
};

export const STORIES = [
  {
    label: 'Asked before',
    layer: 'exact',
    time: '2 ms',
    steps: [
      { at: 0, title: 'Someone asks a question', text: '“What is your refund policy?” Another customer asked exactly this a few minutes ago.' },
      door,
      { at: 2, found: true, title: 'Found: the same words', text: 'CacheIQ keeps the answers it has already given. This one is there, so the search stops here.' },
      { at: 0, title: 'The answer is back', text: 'It took about 2 thousandths of a second, around 400 times faster than asking the AI. The AI was not used, so there was no AI cost.' },
    ],
  },
  {
    label: 'Reworded',
    layer: 'similar',
    time: '16 ms',
    steps: [
      { at: 0, title: 'Someone asks in other words', text: '“Can I get my money back?” Nobody has typed it this way before, but the meaning is familiar.' },
      door,
      { at: 2, title: 'Not the same words', text: 'No saved question matches word for word, so CacheIQ keeps looking.' },
      { at: 3, found: true, title: 'Found: the same meaning', text: 'CacheIQ compares meaning, not spelling. A saved question about refunds is close enough, so its answer is used.' },
      { at: 0, title: 'The answer is back', text: 'It took about 16 thousandths of a second. The AI was still not used.' },
    ],
  },
  {
    label: 'New question',
    layer: 'gemini',
    time: '841 ms',
    steps: [
      { at: 0, title: 'Someone asks something new', text: '“Do you deliver to islands?” Nobody has asked anything like this yet.' },
      door,
      { at: 2, title: 'Not the same words', text: 'No saved question matches.' },
      { at: 3, title: 'Not the same meaning', text: 'Nothing similar either. A new answer is needed.' },
      { at: 4, title: 'Look up the facts', text: 'CacheIQ picks the most useful passages from the documents you added, so the AI does not have to guess.' },
      { at: 5, found: true, title: 'The AI writes an answer', text: 'Gemini reads those passages and writes the answer. This is the slow part, and the only one with an AI cost.' },
      { at: 5, found: true, save: true, title: 'Save it for next time', text: 'A copy goes to both memories. The next person who asks gets the fast answer.' },
      { at: 0, title: 'The answer is back', text: 'It took a little under a second. Only the first person waits this long.' },
    ],
  },
];
