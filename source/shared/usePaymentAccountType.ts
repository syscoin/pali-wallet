import { useEffect, useState } from 'react';

type PaymentType = 'p2mr' | 'ecdsa';
type Activation = 'active' | 'inactive' | 'unknown' | 'checking';

/** Bind both the default and a manual selection to the current account form. */
export function usePaymentAccountType(
  scope: string | undefined,
  checkActivation: (signal: AbortSignal) => Promise<boolean>
) {
  const [status, setStatus] = useState<{ scope: string; value: Activation }>();
  const [choice, setChoice] = useState<{ scope: string; type: PaymentType }>();
  useEffect(() => {
    setChoice((current) => (current?.scope === scope ? current : undefined));
    setStatus(undefined);
    if (!scope) return;
    const controller = new AbortController();
    const update = (value: Activation) => {
      if (!controller.signal.aborted) setStatus({ scope, value });
    };
    void checkActivation(controller.signal).then(
      (active) => update(active ? 'active' : 'inactive'),
      () => update('unknown')
    );
    return () => controller.abort();
  }, [scope, checkActivation]);
  const activation =
    status && status.scope === scope ? status.value : 'checking';
  const type = !scope
    ? 'ecdsa'
    : choice?.scope === scope
    ? choice.type
    : 'p2mr';
  function select(selectedType: PaymentType) {
    if (scope) setChoice({ scope, type: selectedType });
  }
  return { activation, type, select };
}
