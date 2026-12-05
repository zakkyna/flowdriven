import type { Notice } from "@flowdriven/contracts";

export function createFakeNoticeSink(): {
  notices: Notice[];
  clears: string[];
  send: (notice: Notice) => void;
  clear: (id: string) => void;
} {
  const notices: Notice[] = [];
  const clears: string[] = [];
  return {
    notices,
    clears,
    send: (notice) => {
      notices.push(notice);
    },
    clear: (id) => {
      clears.push(id);
    },
  };
}
