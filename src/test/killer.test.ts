import { findDescendants, parseProcStat, parsePs } from '../lib/killer';

describe('Killer', () => {
  it('Should find all descendants, in any order', () => {
    const processes = [
      { pid: 5, ppid: 4 },
      { pid: 4, ppid: 2 },
      { pid: 3, ppid: 2 },
      { pid: 9, ppid: 1 },
      { pid: 2, ppid: 1 },
    ];
    expect(findDescendants(2, processes).sort()).toEqual([3, 4, 5]);
    expect(findDescendants(5, processes)).toEqual([]);
  });

  it('Should parse the ps output', () => {
    expect(parsePs('    1     0\n  42     1\n\nnot a process\n')).toEqual([
      { pid: 1, ppid: 0 },
      { pid: 42, ppid: 1 },
    ]);
  });

  it('Should parse /proc stat when the name has spaces and parentheses', () => {
    expect(parseProcStat('42 (my (odd) name) S 7 42 42 0')).toEqual({ pid: 42, ppid: 7 });
  });
});
