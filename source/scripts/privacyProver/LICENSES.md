# Classic prover source notices

Vendored snarkjs and websnark code and generated witness functions are GPL-3.0-or-later, copyright 2018/2019 0KIMS association. Full license: COPYING. Original headers are retained.

Sources: tornadocash/snarkjs@869181cfaf7526fe8972073d31655493a04326d5, tornadocash/websnark@4c0af6a8b65aabea3c09f377f63c44e7a58afa6d, tornadocash/tornado-cli@378ddf8b8b92a4924037d7b64a94dbfd5a7dd6e8.

Local adaptations: compile witness function strings into packaged JavaScript; omit unused debug metadata; compile standalone template signal writes as generator suspension points and execute components with an explicit depth-first frame stack preserving trigger order and scopes; use static MessagePort workers and Web Crypto; replace thread termination with host-owned termination. Public circuit/key assets retain their upstream project licensing. No trusted setup is generated or replaced.

## P2MR payment signer

The packaged payment worker uses FIPS 205 SLH-DSA-SHAKE-128s from Syscoin Core commit cd0b6408ebd7ce6d9eb984f89fb8945273a17306. Core pins pq-code-package/slhdsa-c commit 174c02e42257f95c210963272877c49dbb50070f. Markku-Juhani O. Saarinen originally wrote the implementation and donated it to the project. The build script selects SHAKE-128s and fixes the Syscoin payment context.

MIT license
-----------

Copyright (c) The slhdsa-c project authors

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the “Software”), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

Syscoin adaptations

Copyright (c) 2026 The Syscoin developers

The MIT License (MIT)

Copyright (c) 2009-2023 The Bitcoin Core developers
Copyright (c) 2009-2023 Syscoin Developers

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
