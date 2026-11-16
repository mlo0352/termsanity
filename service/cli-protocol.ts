export type CliReceipt = {
  id: string;
  epoch: string;
  hash: string;
  phase: "prepared" | "submitted" | "completed" | "uncertain" | "cancelled";
  at: string;
  submittedAt?: string;
  completedAt?: string;
  result?: string;
  failed?: boolean;
  error?: string;
  hookEventId?: string;
  acknowledged?: boolean;
};
