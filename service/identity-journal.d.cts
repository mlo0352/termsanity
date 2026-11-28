type IdentityRecord = { epoch: string; nativeId: string; provider: string; at?: string; kind?: string; source?: string; cwd?: string; active?: boolean };
declare const journal: {
  read(hostFile: string, epoch?: string): IdentityRecord[];
  append(hostFile: string, record: IdentityRecord): boolean;
  fileFor(hostFile: string): string;
};
export = journal;
