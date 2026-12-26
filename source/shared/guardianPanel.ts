import type {
  GuardianQrDisplayProps,
  GuardianQrInputProps,
} from './useGuardianQr';

export type GuardianView<T = unknown> = {
  actions: ReadonlyArray<{
    disabled?: boolean;
    label: string;
    run(): void;
    icon?:
      | 'device-approval'
      | 'link'
      | 'scan'
      | 'qr'
      | 'clock'
      | 'settings'
      | 'help';
    detail?: string;
    style?: 'primary' | 'secondary' | 'danger' | 'link' | 'menu';
  }>;
  back?(): void;
  badge?: string;
  busy?: boolean;
  choices?: ReadonlyArray<{
    detail: string;
    label: string;
    run(): void;
    selected?: boolean;
  }>;
  display?: GuardianQrDisplayProps;
  error?: string;
  exit?(): void;
  fields?: ReadonlyArray<{
    change(value: string): void;
    hint?: string;
    id: string;
    label: string;
    multiline?: boolean;
    numeric?: boolean;
    placeholder?: string;
    secret?: boolean;
    value: string;
  }>;
  notice?: string;
  rev?: number;
  rows?: ReadonlyArray<{
    emphasis?: boolean;
    technical?: boolean;
    label: string;
    value: string;
  }>;
  scan?: GuardianQrInputProps<T>;
  subtitle?: string;
  title: string;
};
