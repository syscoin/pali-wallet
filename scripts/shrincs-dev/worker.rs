use shrincs::{keygen, params::SL_SIGNATURE_SIZE, sign, verify, Structure};
use std::cell::RefCell;

const CONTEXT: &[u8] = b"SYS_P2MR_SHRINCS_PAYMENT_SPEND_V1";
const OWNER_CONTEXT: &[u8] = b"SYS_SENTRY_SHRINCS_OWNER_V1";

fn signature_context(domain: u32) -> Option<&'static [u8]> {
    match domain {
        0 => Some(CONTEXT),
        1 => Some(b""),
        2 => Some(OWNER_CONTEXT),
        3 => Some(b"SYS_SENTRY_SHRINCS_FUNDING_VOTE_V1"),
        4 => Some(b"SYS_P2MR_SHRINCS_COLD_COLLATERAL_V1"),
        5 => Some(b"SYS_SENTRY_SHRINCS_OPERATOR_V1"),
        _ => None,
    }
}

struct Request {
    seed: [u8; 48],
    digest: [u8; 32],
    public: [u8; 48],
    signature: [u8; SL_SIGNATURE_SIZE],
}

thread_local! {
    static REQUEST: RefCell<Request> = const { RefCell::new(Request {
        seed: [0; 48], digest: [0; 32], public: [0; 48], signature: [0; SL_SIGNATURE_SIZE],
    }) };
}

#[no_mangle]
pub extern "C" fn seed_address() -> *mut u8 {
    REQUEST.with_borrow_mut(|r| r.seed.as_mut_ptr())
}
#[no_mangle]
pub extern "C" fn digest_address() -> *mut u8 {
    REQUEST.with_borrow_mut(|r| r.digest.as_mut_ptr())
}
#[no_mangle]
pub extern "C" fn public_address() -> *mut u8 {
    REQUEST.with_borrow_mut(|r| r.public.as_mut_ptr())
}
#[no_mangle]
pub extern "C" fn signature_address() -> *mut u8 {
    REQUEST.with_borrow_mut(|r| r.signature.as_mut_ptr())
}

#[no_mangle]
pub extern "C" fn run_payment(want_signature: u32, domain: u32) -> bool {
    let Some(context) = signature_context(domain) else { return false };
    REQUEST.with_borrow_mut(|r| {
        // Core uses depth six for operator credentials and eight for wallet keys.
        let keys = keygen(&r.seed, Structure::unbalanced(if domain == 5 { 6 } else { 8 }));
        r.seed.fill(0);
        let Some((sk, pk)) = keys else { return false };
        // Bind the host's durable reservation to the exact derived signing key before using index zero.
        if want_signature >= 2
            && (!matches!((want_signature, domain), (2, 0) | (3, 2) | (4, 1)) || r.public != pk)
        {
            return false;
        }
        r.public = pk;
        match want_signature {
            0 => true,
            1 => {
                // Software backups and wallet restores do not establish exclusive leaf ownership.
                let Some(sig) = sign(&r.digest, context, &sk, None, None) else {
                    return false;
                };
                if sig.len() != SL_SIGNATURE_SIZE || !verify(&r.digest, &sig, context, &pk) {
                    return false;
                }
                r.signature.copy_from_slice(&sig);
                true
            }
            // The wallet host must durably consume the exclusive slot-zero
            // grant for the selected role (payment, Sentry owner or Guardian).
            2..=4 => {
                let Some(sig) = sign(&r.digest, context, &sk, Some(0), None) else {
                    return false;
                };
                if sig.len() != 548 || sig[0] != 0xfe || !verify(&r.digest, &sig, context, &pk) {
                    return false;
                }
                r.signature.fill(0);
                r.signature[..sig.len()].copy_from_slice(&sig);
                true
            }
            _ => false,
        }
    })
}

#[no_mangle]
pub extern "C" fn verify_payment(domain: u32) -> bool {
    let Some(context) = signature_context(domain) else { return false };
    REQUEST.with_borrow(|r| r.signature[0] == 0xff && verify(&r.digest, &r.signature, context, &r.public))
}

#[no_mangle]
pub extern "C" fn verify_short(length: usize, domain: u32) -> bool {
    if domain > 2 || !matches!(length, 548 | 564 | 580) { return false; }
    let Some(context) = signature_context(domain) else { return false };
    REQUEST.with_borrow(|r| verify(&r.digest, &r.signature[..length], context, &r.public))
}

#[no_mangle]
pub extern "C" fn verify_owner(length: usize) -> bool {
    if !(shrincs::params::SF_SIGNATURE_SIZE_MIN..=shrincs::params::SF_SIGNATURE_SIZE_MAX).contains(&length)
        && length != SL_SIGNATURE_SIZE { return false; }
    REQUEST.with_borrow(|r| verify(&r.digest, &r.signature[..length], OWNER_CONTEXT, &r.public))
}
