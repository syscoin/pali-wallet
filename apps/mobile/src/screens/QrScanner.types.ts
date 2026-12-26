export type QrScannerCopy = Readonly<{
  title: string; instructions: string; unavailable: string; permission: string;
  invalidTitle: string; invalidBody: string; manualAction: string; webUnavailable: string;
}>;
export type QrScannerProps<T> = Readonly<{
  copy: QrScannerCopy;
  showSigningNotice?: boolean;
  onClose(): void;
} & (
  | { parse(value: string): T | null; onScan(value: T): void; onFrame?: never }
  | { onFrame(value: string): void; parse?: never; onScan?: never }
)>;
