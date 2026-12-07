use shrincs::{keygen, sign, verify, PublicKey, SecretKey, Structure};
use std::cell::RefCell;

// This ABI is private to one short-lived Node process with a freshly generated test key.
struct Session {
    key: SecretKey,
    public: PublicKey,
    next: u64,
    signature: Vec<u8>,
}

thread_local! {
    static SESSION: RefCell<Option<Session>> = const { RefCell::new(None) };
    static INPUT: RefCell<[u8; 48]> = const { RefCell::new([0; 48]) };
}

#[no_mangle]
pub extern "C" fn input() -> *mut u8 {
    INPUT.with_borrow_mut(|input| input.as_mut_ptr())
}

#[no_mangle]
pub extern "C" fn initialize() -> bool {
    SESSION.with_borrow_mut(|session| {
        if session.is_some() {
            return false;
        }
        let keys = INPUT.with_borrow_mut(|seed| {
            let keys = keygen(seed, Structure::unbalanced(8));
            seed.fill(0);
            keys
        });
        let Some((key, public)) = keys else {
            return false;
        };
        *session = Some(Session {
            key,
            public,
            next: 0,
            signature: Vec::new(),
        });
        true
    })
}

#[no_mangle]
pub extern "C" fn sign_digest() -> usize {
    SESSION.with_borrow_mut(|session| {
        let Some(session) = session.as_mut() else {
            return 0;
        };
        session.signature.clear();
        if session.next >= 3 {
            return 0;
        }
        let leaf = session.next;
        session.next += 1;
        INPUT.with_borrow(|input| {
            let Some(sig) = sign(&input[..32], b"", &session.key, Some(leaf), None) else {
                return 0;
            };
            session.signature = sig;
            session.signature.len()
        })
    })
}

#[no_mangle]
pub extern "C" fn verify_digest() -> bool {
    SESSION.with_borrow(|session| {
        let Some(session) = session else { return false };
        INPUT.with_borrow(|input| verify(&input[..32], &session.signature, b"", &session.public))
    })
}

#[no_mangle]
pub extern "C" fn signature_bytes() -> *const u8 {
    SESSION.with_borrow(|session| {
        session
            .as_ref()
            .map_or(std::ptr::null(), |s| s.signature.as_ptr())
    })
}
