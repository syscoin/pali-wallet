use shrincs::{keygen, sign, verify, PublicKey, SecretKey, Structure};
use std::cell::RefCell;

// Each instance owns its key and leaf reservations for one signing session.
struct Session {
    key: SecretKey,
    public: PublicKey,
    context: &'static [u8],
    next: Option<u64>,
    reservation: Option<Option<u64>>,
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
pub extern "C" fn initialize(fresh: u32, domain: u32, depth: u8) -> bool {
    SESSION.with_borrow_mut(|session| {
        if session.is_some() {
            return false;
        }
        let context: &[u8] = match domain {
            0 => b"",
            1 => b"SYS_P2MR_SHRINCS_PAYMENT_SPEND_V1",
            _ => return false,
        };
        if !matches!(depth, 6 | 8) {
            return false;
        }
        let keys = INPUT.with_borrow_mut(|seed| {
            let keys = keygen(seed, Structure::unbalanced(depth));
            seed.fill(0);
            keys
        });
        let Some((key, public)) = keys else {
            return false;
        };
        *session = Some(Session {
            key,
            public,
            context,
            next: (fresh == 1).then_some(0),
            reservation: None,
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
            session.reservation = None;
        }
    });
}

#[no_mangle]
pub extern "C" fn public_key() -> *const u8 {
    SESSION.with_borrow(|s| s.as_ref().map_or(std::ptr::null(), |s| s.public.as_ptr()))
}

fn signature_length(leaf: Option<u64>) -> usize {
    leaf.map_or(shrincs::params::SL_SIGNATURE_SIZE, |i| {
        548 + 16 * i as usize
    })
}

#[no_mangle]
pub extern "C" fn next_signature_length() -> usize {
    SESSION.with_borrow(|session| session.as_ref().map_or(0, |s| signature_length(s.next)))
}

#[no_mangle]
pub extern "C" fn reserve_signature() -> usize {
    SESSION.with_borrow_mut(|session| {
        let Some(session) = session.as_mut() else {
            return 0;
        };
        let leaf = session.next;
        // A replacement reservation burns the previous leaf, even when the caller
        // abandoned the transaction before hashing or signing.
        session.next = leaf.and_then(|i| (i < 2).then_some(i + 1));
        session.reservation = Some(leaf);
        signature_length(leaf)
    })
}

#[no_mangle]
pub extern "C" fn sign_digest() -> usize {
    SESSION.with_borrow_mut(|session| {
        let Some(session) = session.as_mut() else {
            return 0;
        };
        let Some(leaf) = session.reservation.take() else {
            return 0;
        };
        session.signature.clear();
        INPUT.with_borrow(|input| {
            let Some(sig) = sign(&input[..32], session.context, &session.key, leaf, None) else {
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
        INPUT.with_borrow(|input| {
            verify(
                &input[..32],
                &session.signature,
                session.context,
                &session.public,
            )
        })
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

// Fixed-size development input bounds include the full public key in each proof.
const MAX_PROOF: usize = 48 + shrincs::params::SL_SIGNATURE_SIZE;
thread_local! {
    static PROOF: RefCell<[u8; MAX_PROOF]> = const { RefCell::new([0; MAX_PROOF]) };
}

#[no_mangle]
pub extern "C" fn proof_input() -> *mut u8 {
    PROOF.with_borrow_mut(|proof| proof.as_mut_ptr())
}

#[no_mangle]
pub extern "C" fn verify_proof(length: usize) -> bool {
    if !(49..=MAX_PROOF).contains(&length) {
        return false;
    }
    PROOF.with_borrow(|proof| {
        let pk = proof[..48].try_into().expect("fixed public key length");
        SESSION.with_borrow(|session| {
            let Some(session) = session else { return false };
            INPUT.with_borrow(|digest| {
                verify(&digest[..32], &proof[48..length], session.context, pk)
            })
        })
    })
}
