## SHRINCS signer and verifier

The worker in `scripts/shrincs-dev/worker.rs` uses
[AppliedPQC/shrincs-rs at 0ba917d](https://github.com/AppliedPQC/shrincs-rs/tree/0ba917d9f0a9989d033d9fc2a31b97de9e1de35f)
([CC0-1.0](https://github.com/AppliedPQC/shrincs-rs/blob/0ba917d9f0a9989d033d9fc2a31b97de9e1de35f/LICENSE)).
The build applies `grind-padding.patch` and `sha256-prefix-cache.patch` before compiling.

## Retired P2MR payment signer

The retired payment worker used FIPS 205 SLH-DSA-SHAKE-128s from Syscoin Core commit cd0b6408ebd7ce6d9eb984f89fb8945273a17306. Core pins pq-code-package/slhdsa-c commit 174c02e42257f95c210963272877c49dbb50070f. Markku-Juhani O. Saarinen originally wrote the implementation and donated it to the project. Its build selected SHAKE-128s and fixed the Syscoin payment context.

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
