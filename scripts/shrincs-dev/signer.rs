use shrincs::{keygen, sign, verify, PublicKey, SecretKey, Structure};
use std::cell::RefCell;

// This ABI is private to one short-lived Node process with a freshly generated test key.
struct Session {
    key: SecretKey,
    public: PublicKey,
    next: Option<u64>,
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
pub extern "C" fn initialize(fresh: u32) -> bool {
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
            next: (fresh == 1).then_some(0),
            signature: Vec::new(),
        });
        true
    })
}

#[no_mangle]
pub extern "C" fn forget_leaf_state() {
    SESSION.with_borrow_mut(|session| {
        if let Some(session) = session {
            session.next = None;
        }
    });
}

#[no_mangle]
pub extern "C" fn sign_digest() -> usize {
    SESSION.with_borrow_mut(|session| {
        let Some(session) = session.as_mut() else {
            return 0;
        };
        session.signature.clear();
        let leaf = session.next;
        // Spend the reservation before signing. Exhaustion and uncertain state
        // both select the draft's stateless path for the rest of this session.
        session.next = leaf.and_then(|i| (i < 2).then_some(i + 1));
        INPUT.with_borrow(|input| {
            let Some(sig) = sign(&input[..32], b"", &session.key, leaf, None) else {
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
