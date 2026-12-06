// The UTXO SDK reads Buffer during import. Native installs it through QuickCrypto.
import { Buffer } from '@craftzdog/react-native-buffer';
if (typeof globalThis.Buffer === 'undefined') globalThis.Buffer = Buffer as typeof globalThis.Buffer;
