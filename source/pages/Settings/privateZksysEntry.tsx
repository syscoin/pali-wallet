import React from 'react';
import { createRoot } from 'react-dom/client';

import 'utils/i18n';

import PrivateZksysProfile from './PrivateZksysProfile';
const target = document.getElementById('private-wallet');
if (target && process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST === '1')
  createRoot(target).render(
    <PrivateZksysProfile onBack={() => window.close()} />
  );
