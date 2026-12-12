// Offline qualification wrapper. Never expose this seed interface to a dapp.
use shrincs::{keygen, params::SL_SIGNATURE_SIZE, sign, verify, Structure};
use std::cell::RefCell;

const CONTEXT: &[u8] = b"SYS_P2MR_SHRINCS_COLD_COLLATERAL_V1";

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
    REQUEST.with_borrow_mut(|request| request.seed.as_mut_ptr())
}

#[no_mangle]
pub extern "C" fn digest_address() -> *mut u8 {
    REQUEST.with_borrow_mut(|request| request.digest.as_mut_ptr())
}

#[no_mangle]
pub extern "C" fn public_address() -> *mut u8 {
    REQUEST.with_borrow_mut(|request| request.public.as_mut_ptr())
}

#[no_mangle]
pub extern "C" fn signature_address() -> *mut u8 {
    REQUEST.with_borrow_mut(|request| request.signature.as_mut_ptr())
}

#[no_mangle]
pub extern "C" fn run_cold(sign_digest: u32) -> bool {
    REQUEST.with_borrow_mut(|request| {
        request.signature.fill(0);
        request.public.fill(0);
        let keys = keygen(&request.seed, Structure::unbalanced(8));
        request.seed.fill(0);
        let Some((secret, public)) = keys else { return false };
        request.public = public;
        match sign_digest {
            0 => true,
            1 => {
                let Some(signature) = sign(&request.digest, CONTEXT, &secret, None, None) else {
                    return false;
                };
                if signature.len() != SL_SIGNATURE_SIZE || signature[0] != 0xff ||
                    !verify(&request.digest, &signature, CONTEXT, &public)
                {
                    return false;
                }
                request.signature.copy_from_slice(&signature);
                true
            }
            _ => false,
        }
    })
}

#[no_mangle]
pub extern "C" fn verify_cold() -> bool {
    REQUEST.with_borrow(|request|
        request.signature[0] == 0xff &&
        verify(&request.digest, &request.signature, CONTEXT, &request.public)
    )
}
