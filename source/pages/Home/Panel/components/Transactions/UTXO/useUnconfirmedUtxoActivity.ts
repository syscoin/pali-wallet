import { useEffect, useState } from 'react';

import {
  UTXO_SIGNED_RECORD_PREFIX,
  type UnconfirmedUtxoActivity,
} from '../../../../../../shared/utxoSubmissionActivity';
import { controllerEmitter } from 'scripts/Background/controllers/controllerEmitter';
import type { IWalletNavigationScope } from 'utils/navigationState';

export function useUnconfirmedUtxoActivity(
  enabled: boolean,
  scope: IWalletNavigationScope,
  resetRevision?: number
) {
  const key = JSON.stringify([scope.account, scope.network, resetRevision]);
  const [result, setResult] = useState<{
    key: string;
    rows: UnconfirmedUtxoActivity[];
  }>();
  useEffect(() => {
    if (!enabled) return;
    let revision = 0;
    const refresh = async () => {
      const read = ++revision;
      try {
        const rows = await controllerEmitter(
          ['wallet', 'getUnconfirmedUtxoActivity'],
          [scope]
        );
        if (read === revision && Array.isArray(rows)) setResult({ key, rows });
      } catch {
        // The public history stays available when private storage is locked.
        if (read === revision) setResult(undefined);
      }
    };
    const changed = (changes: Record<string, unknown>, area: string) => {
      if (
        area === 'local' &&
        Object.keys(changes).some((name) =>
          name.startsWith(UTXO_SIGNED_RECORD_PREFIX)
        )
      )
        void refresh();
    };
    const events = globalThis.chrome?.storage?.onChanged;
    events?.addListener(changed);
    void refresh();
    return () => {
      ++revision;
      events?.removeListener(changed);
    };
  }, [enabled, key, scope]);
  return enabled && result?.key === key ? result.rows : [];
}
