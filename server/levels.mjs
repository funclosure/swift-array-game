// Levels for the native spike. Each level has a reference function in JS;
// expected outputs are computed from it so they can't drift from the inputs.
// The first input of each level is the "starting array" shown in the UI.

const defs = [
  {
    id: 'reverse',
    kind: 'order',
    title: 'Mirror',
    goal: 'Return the array in reverse order.',
    inputs: [[3, 1, 4, 1, 5], [], [7], [1, 2]],
    reference: (a) => [...a].reverse(),
  },
  {
    id: 'double',
    kind: 'map',
    title: 'Double up',
    goal: 'Multiply every element by 2.',
    inputs: [[1, 2, 3, 4], [], [-5, 0, 5], [100]],
    reference: (a) => a.map((x) => x * 2),
  },
  {
    id: 'evens',
    kind: 'filter',
    title: 'Evens only',
    goal: 'Keep only the even numbers, in their original order.',
    inputs: [[1, 2, 3, 4, 5, 6], [1, 3, 5], [], [-2, -1, 0, 1, 2]],
    reference: (a) => a.filter((x) => x % 2 === 0),
  },
  {
    id: 'rotate',
    kind: 'order',
    title: 'Rotate left',
    goal: 'Move the first element to the end. Every other element shifts one place left.',
    inputs: [[1, 2, 3, 4, 5], [9], [], [4, 8]],
    reference: (a) => (a.length ? [...a.slice(1), a[0]] : []),
  },
  {
    id: 'dedupe',
    kind: 'unique',
    title: 'No repeats',
    goal: 'Remove duplicates, keeping the first time each number appears.',
    inputs: [[3, 1, 3, 2, 1, 4], [], [5, 5, 5], [1, 2, 3]],
    reference: (a) => a.filter((x, i) => a.indexOf(x) === i),
  },
  {
    id: 'running-sum',
    kind: 'accumulate',
    title: 'Running total',
    goal: 'Replace each element with the sum of itself and everything before it.',
    inputs: [[1, 2, 3, 4], [5], [], [3, -3, 3, -3]],
    reference: (a) => {
      let s = 0;
      return a.map((x) => (s += x));
    },
  },
  {
    id: 'sort',
    kind: 'order',
    title: 'Line up',
    goal: 'Sort the array in ascending order.',
    inputs: [[5, 2, 9, 1, 5, 6], [], [1], [3, -1, 2, -7, 0]],
    reference: (a) => [...a].sort((x, y) => x - y),
  },
];

const STARTER = `func transform(_ array: [Int]) -> [Int] {
    // Return the transformed array.
    return array
}
`;

export const levels = defs.map(({ reference, inputs, ...rest }) => ({
  ...rest,
  starter: STARTER,
  cases: inputs.map((input) => ({ input, expected: reference(input) })),
}));

export const levelById = new Map(levels.map((l) => [l.id, l]));
