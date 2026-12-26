/**
 * Demo content used the first time Quorum starts against an empty data file.
 * Option ids follow the same "o1", "o2", ... scheme as user-created polls.
 */
import type { PollStatus } from "../src/lib/types";

export interface SeedPoll {
  id: string;
  title: string;
  description: string;
  options: string[];
  status: PollStatus;
  createdAt: string;
  /** Ballots as ranked option ids ("o1" = first option, ...). */
  ballots: string[][];
}

/**
 * "demo" is a three-round instant-runoff race: Cape Town is eliminated first,
 * then Reykjavík edges out Kyoto on the tie-break, and Lisbon wins 9–8.
 * "books" is a closed two-round poll.
 */
export function seedPolls(now: Date): SeedPoll[] {
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();

  return [
    {
      id: "demo",
      title: "Where should the next team offsite be?",
      description:
        "Four cities, one long weekend. Pre-loaded with 17 ballots so you can watch the transfers — add yours and see if the map redraws.",
      options: ["Lisbon", "Kyoto", "Reykjavík", "Cape Town"],
      status: "open",
      createdAt: daysAgo(2),
      ballots: [
        ["o1"],
        ["o1"],
        ["o1"],
        ["o1"],
        ["o1"],
        ["o1", "o2"],
        ["o1", "o3"],
        ["o2"],
        ["o2"],
        ["o2", "o4"],
        ["o2", "o1"],
        ["o2", "o3"],
        ["o3", "o2", "o1", "o4"],
        ["o3", "o2"],
        ["o3", "o1", "o2"],
        ["o4", "o3", "o2", "o1"],
        ["o4", "o3", "o1"],
      ],
    },
    {
      id: "books",
      title: "Book club: our next read",
      description:
        "Short and strange wins. Voting closed after nine ballots — here is how the rounds went.",
      options: ["Piranesi", "The Left Hand of Darkness", "Klara and the Sun"],
      status: "closed",
      createdAt: daysAgo(6),
      ballots: [
        ["o1"],
        ["o1"],
        ["o1", "o3"],
        ["o1", "o2"],
        ["o2"],
        ["o2"],
        ["o2", "o1"],
        ["o3", "o1"],
        ["o3", "o2"],
      ],
    },
  ];
}
