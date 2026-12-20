#![no_std]
//! GhostProof case and escrow contract (Stellar testnet demo).
//!
//! A program funds a pool and publishes severity tiers, response deadlines
//! and a three auditor set. A researcher commits a report hash, an arena
//! proof hash, a payout address commitment and a bond. The bounty amount
//! for the claimed severity is reserved from the pool at commit time and
//! cannot be withdrawn while reserved. If the program misses its
//! acknowledgement, triage or decision deadline, anyone can escalate:
//! the program signer seat flips to the researcher. Payment still needs
//! the seat signature plus 2 of the 3 auditors frozen into the case at
//! commit time. Tranche 1 pays on approval. Tranche 2 pays on a patch
//! replay attestation bound to the case, or after the disclosure timer.
//! A rejected case refunds the bond unless 2 frozen auditors confirm spam,
//! in which case the bond is slashed into the program pool. Duplicate
//! report hashes lose priority to the earliest commitment and receive an
//! onchain receipt event naming the winning case and its ledger time.

use soroban_sdk::xdr::ToXdr;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, Bytes,
    BytesN, Env, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotFound = 2,
    InvalidAmount = 3,
    InvalidConfig = 4,
    InsufficientPool = 5,
    WrongStatus = 6,
    NotProgramOwner = 7,
    NotSeatSigner = 8,
    NotAuditor = 9,
    AlreadyVoted = 10,
    DeadlineNotMissed = 11,
    AlreadyEscalated = 12,
    ReplayCommitment = 13,
    ProofAlreadyUsed = 14,
    PayoutCommitmentMismatch = 15,
    AttestationMismatch = 16,
    AlreadyPaid = 17,
    TimerNotExpired = 18,
    ProgramPaused = 19,
    BondAlreadyResolved = 20,
    InvalidSeverity = 21,
}

/// Case status codes, stored as u32 for a stable explorer interface.
pub mod status {
    pub const COMMITTED: u32 = 0;
    pub const ACKNOWLEDGED: u32 = 1;
    pub const TRIAGED: u32 = 2;
    pub const ESCALATED: u32 = 3;
    pub const APPROVED: u32 = 4;
    pub const TRANCHE1_PAID: u32 = 5;
    pub const PAID: u32 = 6;
    pub const REJECTED: u32 = 7;
    pub const DUPLICATE: u32 = 8;
    pub const DISCLOSED: u32 = 9;
    pub const CLOSED: u32 = 10;
}

pub mod bond_state {
    pub const HELD: u32 = 0;
    pub const REFUNDED: u32 = 1;
    pub const SLASHED: u32 = 2;
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Program {
    pub id: u64,
    pub owner: Address,
    /// Unreserved funds the owner may still withdraw.
    pub pool: i128,
    /// Funds locked behind open cases. Never withdrawable.
    pub reserved: i128,
    /// Severity tiers: low, medium, high, critical.
    pub tiers: Vec<i128>,
    pub bond_amount: i128,
    pub ack_window: u64,
    pub triage_window: u64,
    pub decide_window: u64,
    pub disclose_window: u64,
    /// Current auditor set. Copied into each case at commit time, so
    /// later changes never affect an open case.
    pub auditors: Vec<Address>,
    pub paused: bool,
    pub created_at: u64,
    // Ghosting score counters, updated only by contract transitions.
    pub cases_total: u64,
    pub acked_total: u64,
    pub escalated_total: u64,
    pub paid_total: u64,
    pub total_ack_secs: u64,
    pub total_decide_secs: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Case {
    pub id: u64,
    pub program_id: u64,
    pub researcher: Address,
    /// The only address tranche payments can ever go to.
    pub payout: Address,
    /// sha256 of the payout address XDR, verified at commit time.
    pub payout_commit: BytesN<32>,
    pub report_hash: BytesN<32>,
    /// Arena drain proof hash bound to this case.
    pub proof_hash: BytesN<32>,
    pub severity: u32,
    pub amount: i128,
    pub bond: i128,
    pub bond_state: u32,
    pub status: u32,
    pub committed_at: u64,
    pub committed_ledger: u32,
    pub ack_by: u64,
    pub triage_by: u64,
    pub decide_by: u64,
    pub disclose_by: u64,
    pub acked_at: u64,
    pub triaged_at: u64,
    pub decided_at: u64,
    pub approved_at: u64,
    pub disclosed_at: u64,
    pub escalated: bool,
    pub escalated_at: u64,
    /// Current seat signer: program owner, or the researcher after a
    /// missed deadline escalation.
    pub seat: Address,
    /// Auditor set frozen at commit time.
    pub auditors: Vec<Address>,
    pub auditor_approvals: Vec<Address>,
    pub spam_votes: Vec<Address>,
    pub clean_votes: Vec<Address>,
    pub seat_approved: bool,
    pub tranche1_paid: bool,
    pub tranche2_paid: bool,
    pub paid_total: i128,
    pub tranche2_unlock_at: u64,
    pub attestation_hash: BytesN<32>,
    pub patched_vault: Address,
    /// Winning case id when this case is a duplicate, else 0.
    pub duplicate_of: u64,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Token,
    ProgramCount,
    CaseCount,
    Program(u64),
    Case(u64),
    /// (program_id, report_hash) -> first case id, for duplicate priority.
    ReportIndex(u64, BytesN<32>),
    /// proof_hash -> case id, replay protection for arena proofs.
    ProofIndex(BytesN<32>),
}

const TTL_THRESHOLD: u32 = 17_280;
const TTL_EXTEND: u32 = 518_400;

#[contract]
pub struct GhostProof;

#[contractimpl]
impl GhostProof {
    pub fn __constructor(env: Env, token: Address) {
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().set(&DataKey::ProgramCount, &0u64);
        env.storage().instance().set(&DataKey::CaseCount, &0u64);
    }

    // ---------- program administration ----------

    pub fn create_program(
        env: Env,
        owner: Address,
        tiers: Vec<i128>,
        bond_amount: i128,
        ack_window: u64,
        triage_window: u64,
        decide_window: u64,
        disclose_window: u64,
        auditors: Vec<Address>,
    ) -> Result<u64, Error> {
        owner.require_auth();
        if tiers.len() != 4 || auditors.len() != 3 || bond_amount <= 0 {
            return Err(Error::InvalidConfig);
        }
        let mut prev = 0i128;
        for t in tiers.iter() {
            if t <= prev {
                return Err(Error::InvalidConfig);
            }
            prev = t;
        }
        if ack_window == 0 || triage_window == 0 || decide_window == 0 || disclose_window == 0 {
            return Err(Error::InvalidConfig);
        }
        for i in 0..3 {
            for j in (i + 1)..3 {
                if auditors.get(i).unwrap() == auditors.get(j).unwrap() {
                    return Err(Error::InvalidConfig);
                }
            }
            if auditors.get(i).unwrap() == owner {
                return Err(Error::InvalidConfig);
            }
        }
        let id = Self::next_id(&env, &DataKey::ProgramCount);
        let program = Program {
            id,
            owner: owner.clone(),
            pool: 0,
            reserved: 0,
            tiers,
            bond_amount,
            ack_window,
            triage_window,
            decide_window,
            disclose_window,
            auditors,
            paused: false,
            created_at: env.ledger().timestamp(),
            cases_total: 0,
            acked_total: 0,
            escalated_total: 0,
            paid_total: 0,
            total_ack_secs: 0,
            total_decide_secs: 0,
        };
        Self::save_program(&env, &program);
        env.events()
            .publish((symbol_short!("program"), id), owner);
        Ok(id)
    }

    pub fn fund_program(env: Env, funder: Address, program_id: u64, amount: i128) -> Result<(), Error> {
        funder.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let mut program = Self::load_program(&env, program_id)?;
        Self::token_client(&env).transfer(&funder, &env.current_contract_address(), &amount);
        program.pool = program.pool.checked_add(amount).ok_or(Error::InvalidAmount)?;
        Self::save_program(&env, &program);
        env.events()
            .publish((symbol_short!("funded"), program_id), amount);
        Ok(())
    }

    /// Withdraw unreserved pool funds. Reserved case funds are untouchable.
    pub fn withdraw_program(env: Env, owner: Address, program_id: u64, amount: i128) -> Result<(), Error> {
        owner.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let mut program = Self::load_program(&env, program_id)?;
        if program.owner != owner {
            return Err(Error::NotProgramOwner);
        }
        if amount > program.pool {
            return Err(Error::InsufficientPool);
        }
        program.pool -= amount;
        Self::save_program(&env, &program);
        Self::token_client(&env).transfer(&env.current_contract_address(), &owner, &amount);
        env.events()
            .publish((symbol_short!("withdraw"), program_id), amount);
        Ok(())
    }

    pub fn set_paused(env: Env, owner: Address, program_id: u64, paused: bool) -> Result<(), Error> {
        owner.require_auth();
        let mut program = Self::load_program(&env, program_id)?;
        if program.owner != owner {
            return Err(Error::NotProgramOwner);
        }
        program.paused = paused;
        Self::save_program(&env, &program);
        Ok(())
    }

    /// Rotate auditors for future cases only. Open cases keep their frozen set.
    pub fn update_auditors(env: Env, owner: Address, program_id: u64, auditors: Vec<Address>) -> Result<(), Error> {
        owner.require_auth();
        if auditors.len() != 3 {
            return Err(Error::InvalidConfig);
        }
        let mut program = Self::load_program(&env, program_id)?;
        if program.owner != owner {
            return Err(Error::NotProgramOwner);
        }
        program.auditors = auditors;
        Self::save_program(&env, &program);
        env.events()
            .publish((symbol_short!("auditors"), program_id), ());
        Ok(())
    }

    // ---------- case lifecycle ----------

    pub fn commit_case(
        env: Env,
        researcher: Address,
        program_id: u64,
        report_hash: BytesN<32>,
        proof_hash: BytesN<32>,
        severity: u32,
        payout: Address,
        payout_commit: BytesN<32>,
    ) -> Result<u64, Error> {
        researcher.require_auth();
        if severity > 3 {
            return Err(Error::InvalidSeverity);
        }
        // Payout commitment binds the payout address at commit time.
        let expected = Self::hash_address(&env, &payout);
        if expected != payout_commit {
            return Err(Error::PayoutCommitmentMismatch);
        }
        let mut program = Self::load_program(&env, program_id)?;
        if program.paused {
            return Err(Error::ProgramPaused);
        }
        if researcher == program.owner {
            return Err(Error::InvalidConfig);
        }
        // Arena proof replay protection: one proof hash, one case, ever.
        let proof_key = DataKey::ProofIndex(proof_hash.clone());
        if env.storage().persistent().has(&proof_key) {
            return Err(Error::ProofAlreadyUsed);
        }
        let report_key = DataKey::ReportIndex(program_id, report_hash.clone());
        let first_case: Option<u64> = env.storage().persistent().get(&report_key);
        let amount = program.tiers.get(severity).unwrap();
        let bond = program.bond_amount;
        let now = env.ledger().timestamp();
        let id = Self::next_id(&env, &DataKey::CaseCount);

        let mut duplicate_of = 0u64;
        let mut case_status = status::COMMITTED;
        if let Some(winner_id) = first_case {
            let winner = Self::load_case(&env, winner_id)?;
            if winner.researcher == researcher {
                return Err(Error::ReplayCommitment);
            }
            duplicate_of = winner_id;
            case_status = status::DUPLICATE;
        } else {
            if program.pool < amount {
                return Err(Error::InsufficientPool);
            }
            program.pool -= amount;
            program.reserved += amount;
            env.storage().persistent().set(&report_key, &id);
            env.storage()
                .persistent()
                .extend_ttl(&report_key, TTL_THRESHOLD, TTL_EXTEND);
        }

        // Bond is taken for every commitment, including duplicates, so
        // spam duplicates are not free. Duplicates get it back on claim.
        Self::token_client(&env).transfer(&researcher, &env.current_contract_address(), &bond);
        env.storage().persistent().set(&proof_key, &id);
        env.storage()
            .persistent()
            .extend_ttl(&proof_key, TTL_THRESHOLD, TTL_EXTEND);

        let ack_by = now + program.ack_window;
        let triage_by = ack_by + program.triage_window;
        let decide_by = triage_by + program.decide_window;
        let disclose_by = decide_by + program.disclose_window;
        let case = Case {
            id,
            program_id,
            researcher: researcher.clone(),
            payout,
            payout_commit,
            report_hash: report_hash.clone(),
            proof_hash,
            severity,
            amount: if duplicate_of == 0 { amount } else { 0 },
            bond,
            bond_state: bond_state::HELD,
            status: case_status,
            committed_at: now,
            committed_ledger: env.ledger().sequence(),
            ack_by,
            triage_by,
            decide_by,
            disclose_by,
            acked_at: 0,
            triaged_at: 0,
            decided_at: 0,
            approved_at: 0,
            disclosed_at: 0,
            escalated: false,
            escalated_at: 0,
            seat: program.owner.clone(),
            auditors: program.auditors.clone(),
            auditor_approvals: Vec::new(&env),
            spam_votes: Vec::new(&env),
            clean_votes: Vec::new(&env),
            seat_approved: false,
            tranche1_paid: false,
            tranche2_paid: false,
            paid_total: 0,
            tranche2_unlock_at: 0,
            attestation_hash: BytesN::from_array(&env, &[0u8; 32]),
            patched_vault: researcher.clone(),
            duplicate_of,
        };
        program.cases_total += 1;
        Self::save_program(&env, &program);
        Self::save_case(&env, &case);
        if duplicate_of != 0 {
            // Priority receipt: who won, when they committed, this case id.
            let winner = Self::load_case(&env, duplicate_of)?;
            env.events().publish(
                (symbol_short!("duplicate"), id),
                (duplicate_of, winner.committed_at, winner.committed_ledger, now),
            );
        } else {
            env.events().publish(
                (symbol_short!("committed"), id),
                (program_id, researcher, report_hash, amount, now, env.ledger().sequence()),
            );
        }
        Ok(id)
    }

    pub fn acknowledge(env: Env, owner: Address, case_id: u64) -> Result<(), Error> {
        owner.require_auth();
        let mut case = Self::load_case(&env, case_id)?;
        let mut program = Self::load_program(&env, case.program_id)?;
        if program.owner != owner {
            return Err(Error::NotProgramOwner);
        }
        if case.status != status::COMMITTED {
            return Err(Error::WrongStatus);
        }
        let now = env.ledger().timestamp();
        case.status = status::ACKNOWLEDGED;
        case.acked_at = now;
        program.acked_total += 1;
        program.total_ack_secs += now.saturating_sub(case.committed_at);
        Self::save_program(&env, &program);
        Self::save_case(&env, &case);
        env.events()
            .publish((symbol_short!("acked"), case_id), now);
        Ok(())
    }

    pub fn triage(env: Env, owner: Address, case_id: u64) -> Result<(), Error> {
        owner.require_auth();
        let mut case = Self::load_case(&env, case_id)?;
        let program = Self::load_program(&env, case.program_id)?;
        if program.owner != owner {
            return Err(Error::NotProgramOwner);
        }
        if case.status != status::ACKNOWLEDGED {
            return Err(Error::WrongStatus);
        }
        let now = env.ledger().timestamp();
        case.status = status::TRIAGED;
        case.triaged_at = now;
        Self::save_case(&env, &case);
        env.events()
            .publish((symbol_short!("triaged"), case_id), now);
        Ok(())
    }

    /// Program decision after triage. Approve is the seat signature.
    /// Reject releases the reserve and starts the bond vote.
    pub fn decide(env: Env, owner: Address, case_id: u64, approve: bool) -> Result<(), Error> {
        owner.require_auth();
        let mut case = Self::load_case(&env, case_id)?;
        let mut program = Self::load_program(&env, case.program_id)?;
        if program.owner != owner {
            return Err(Error::NotProgramOwner);
        }
        if case.status != status::TRIAGED {
            return Err(Error::WrongStatus);
        }
        let now = env.ledger().timestamp();
        case.decided_at = now;
        program.total_decide_secs += now.saturating_sub(case.committed_at);
        if approve {
            case.seat_approved = true;
            Self::maybe_approve(&env, &mut case, &mut program);
        } else {
            case.status = status::REJECTED;
            program.reserved -= case.amount;
            program.pool += case.amount;
        }
        Self::save_program(&env, &program);
        Self::save_case(&env, &case);
        env.events()
            .publish((symbol_short!("decided"), case_id), approve);
        Ok(())
    }

    /// Anyone can escalate after a missed deadline. The seat flips to
    /// the researcher; the frozen auditor quorum still gates payment.
    pub fn escalate(env: Env, caller: Address, case_id: u64) -> Result<(), Error> {
        caller.require_auth();
        let mut case = Self::load_case(&env, case_id)?;
        if case.escalated {
            return Err(Error::AlreadyEscalated);
        }
        let now = env.ledger().timestamp();
        let missed = match case.status {
            status::COMMITTED => now > case.ack_by,
            status::ACKNOWLEDGED => now > case.triage_by,
            status::TRIAGED => now > case.decide_by,
            _ => return Err(Error::WrongStatus),
        };
        if !missed {
            return Err(Error::DeadlineNotMissed);
        }
        let mut program = Self::load_program(&env, case.program_id)?;
        case.escalated = true;
        case.escalated_at = now;
        case.status = status::ESCALATED;
        case.seat = case.researcher.clone();
        program.escalated_total += 1;
        Self::save_program(&env, &program);
        Self::save_case(&env, &case);
        env.events()
            .publish((symbol_short!("escalated"), case_id), (caller, now));
        Ok(())
    }

    /// Seat signature: program owner before escalation, researcher after.
    pub fn seat_approve(env: Env, signer: Address, case_id: u64) -> Result<(), Error> {
        signer.require_auth();
        let mut case = Self::load_case(&env, case_id)?;
        if case.seat != signer {
            return Err(Error::NotSeatSigner);
        }
        Self::require_open(&case)?;
        if case.seat_approved {
            return Err(Error::AlreadyVoted);
        }
        let mut program = Self::load_program(&env, case.program_id)?;
        case.seat_approved = true;
        Self::maybe_approve(&env, &mut case, &mut program);
        Self::save_program(&env, &program);
        Self::save_case(&env, &case);
        env.events()
            .publish((symbol_short!("seat_ok"), case_id), signer);
        Ok(())
    }

    pub fn auditor_approve(env: Env, auditor: Address, case_id: u64) -> Result<(), Error> {
        auditor.require_auth();
        let mut case = Self::load_case(&env, case_id)?;
        if !case.auditors.contains(&auditor) {
            return Err(Error::NotAuditor);
        }
        Self::require_open(&case)?;
        if case.auditor_approvals.contains(&auditor) {
            return Err(Error::AlreadyVoted);
        }
        let mut program = Self::load_program(&env, case.program_id)?;
        case.auditor_approvals.push_back(auditor.clone());
        Self::maybe_approve(&env, &mut case, &mut program);
        Self::save_program(&env, &program);
        Self::save_case(&env, &case);
        env.events()
            .publish((symbol_short!("aud_ok"), case_id), auditor);
        Ok(())
    }

    /// Tranche 1: half the bounty plus the bond refund, only to the
    /// committed payout address. Callable by anyone, pays exactly once.
    pub fn pay_tranche1(env: Env, caller: Address, case_id: u64) -> Result<i128, Error> {
        caller.require_auth();
        let mut case = Self::load_case(&env, case_id)?;
        if case.tranche1_paid {
            return Err(Error::AlreadyPaid);
        }
        if case.status != status::APPROVED {
            return Err(Error::WrongStatus);
        }
        let mut program = Self::load_program(&env, case.program_id)?;
        let tranche = case.amount / 2;
        case.tranche1_paid = true;
        case.paid_total += tranche;
        case.status = status::TRANCHE1_PAID;
        program.reserved -= tranche;
        Self::save_program(&env, &program);
        // Effects before interactions: state is saved before transfers.
        let payout = case.payout.clone();
        let bond = case.bond;
        let researcher = case.researcher.clone();
        case.bond_state = bond_state::REFUNDED;
        Self::save_case(&env, &case);
        let client = Self::token_client(&env);
        client.transfer(&env.current_contract_address(), &payout, &tranche);
        if bond > 0 {
            client.transfer(&env.current_contract_address(), &researcher, &bond);
        }
        env.events()
            .publish((symbol_short!("tranche1"), case_id), (payout, tranche));
        Ok(tranche)
    }

    /// Patch replay attestation. The hash must equal
    /// sha256(proof_hash || patched_vault_xdr || case_id_be), binding the
    /// failed replay on the patched vault to this exact case and proof.
    /// Caller must be a frozen auditor or the program owner.
    pub fn submit_patch_attestation(
        env: Env,
        caller: Address,
        case_id: u64,
        patched_vault: Address,
        attestation_hash: BytesN<32>,
    ) -> Result<(), Error> {
        caller.require_auth();
        let mut case = Self::load_case(&env, case_id)?;
        let program = Self::load_program(&env, case.program_id)?;
        if caller != program.owner && !case.auditors.contains(&caller) {
            return Err(Error::NotAuditor);
        }
        if case.status != status::TRANCHE1_PAID {
            return Err(Error::WrongStatus);
        }
        if case.attestation_hash != BytesN::from_array(&env, &[0u8; 32]) {
            return Err(Error::AlreadyVoted);
        }
        let expected = Self::attestation_digest(&env, &case.proof_hash, &patched_vault, case_id);
        if expected != attestation_hash {
            return Err(Error::AttestationMismatch);
        }
        case.attestation_hash = attestation_hash;
        case.patched_vault = patched_vault;
        Self::save_case(&env, &case);
        env.events()
            .publish((symbol_short!("patched"), case_id), case.attestation_hash.clone());
        Ok(())
    }

    /// Tranche 2: the remainder, after a valid patch attestation or the
    /// disclosure timer, only to the committed payout address, once.
    pub fn pay_tranche2(env: Env, caller: Address, case_id: u64) -> Result<i128, Error> {
        caller.require_auth();
        let mut case = Self::load_case(&env, case_id)?;
        if case.tranche2_paid {
            return Err(Error::AlreadyPaid);
        }
        if case.status != status::TRANCHE1_PAID {
            return Err(Error::WrongStatus);
        }
        let now = env.ledger().timestamp();
        let attested = case.attestation_hash != BytesN::from_array(&env, &[0u8; 32]);
        if !attested && now < case.tranche2_unlock_at && case.disclosed_at == 0 {
            return Err(Error::TimerNotExpired);
        }
        let mut program = Self::load_program(&env, case.program_id)?;
        let tranche = case.amount - case.paid_total;
        case.tranche2_paid = true;
        case.paid_total += tranche;
        case.status = status::PAID;
        program.reserved -= tranche;
        program.paid_total += 1;
        Self::save_program(&env, &program);
        let payout = case.payout.clone();
        Self::save_case(&env, &case);
        Self::token_client(&env).transfer(&env.current_contract_address(), &payout, &tranche);
        env.events()
            .publish((symbol_short!("tranche2"), case_id), (payout, tranche));
        Ok(tranche)
    }

    /// Auditor spam vote on a rejected case. Two spam votes slash the
    /// bond into the pool. Two clean votes refund it. Nothing else can
    /// slash a bond.
    pub fn auditor_spam_vote(env: Env, auditor: Address, case_id: u64, spam: bool) -> Result<(), Error> {
        auditor.require_auth();
        let mut case = Self::load_case(&env, case_id)?;
        if !case.auditors.contains(&auditor) {
            return Err(Error::NotAuditor);
        }
        if case.status != status::REJECTED {
            return Err(Error::WrongStatus);
        }
        if case.spam_votes.contains(&auditor) || case.clean_votes.contains(&auditor) {
            return Err(Error::AlreadyVoted);
        }
        if spam {
            case.spam_votes.push_back(auditor.clone());
        } else {
            case.clean_votes.push_back(auditor.clone());
        }
        let mut program = Self::load_program(&env, case.program_id)?;
        let mut payout_to: Option<Address> = None;
        if case.spam_votes.len() >= 2 {
            case.bond_state = bond_state::SLASHED;
            case.status = status::CLOSED;
            program.pool += case.bond;
        } else if case.clean_votes.len() >= 2 {
            case.bond_state = bond_state::REFUNDED;
            case.status = status::CLOSED;
            payout_to = Some(case.researcher.clone());
        }
        Self::save_program(&env, &program);
        let bond = case.bond;
        Self::save_case(&env, &case);
        if let Some(to) = payout_to {
            Self::token_client(&env).transfer(&env.current_contract_address(), &to, &bond);
        }
        env.events()
            .publish((symbol_short!("spamvote"), case_id), (auditor, spam));
        Ok(())
    }

    /// Refund the bond on a duplicate case, or finalize a rejected case
    /// with no spam quorum after the disclosure timer. Default is refund.
    pub fn claim_bond_refund(env: Env, caller: Address, case_id: u64) -> Result<(), Error> {
        caller.require_auth();
        let mut case = Self::load_case(&env, case_id)?;
        if case.bond_state != bond_state::HELD {
            return Err(Error::BondAlreadyResolved);
        }
        let now = env.ledger().timestamp();
        let allowed = case.status == status::DUPLICATE
            || (case.status == status::REJECTED && now > case.disclose_by);
        if !allowed {
            return Err(Error::WrongStatus);
        }
        case.bond_state = bond_state::REFUNDED;
        case.status = status::CLOSED;
        let bond = case.bond;
        let researcher = case.researcher.clone();
        Self::save_case(&env, &case);
        Self::token_client(&env).transfer(&env.current_contract_address(), &researcher, &bond);
        env.events()
            .publish((symbol_short!("bondback"), case_id), bond);
        Ok(())
    }

    /// Public disclosure after the disclosure timer. On an unpaid case
    /// this closes it, releases the reserve and refunds the bond. On a
    /// tranche 1 case it unlocks tranche 2.
    pub fn disclose(env: Env, caller: Address, case_id: u64) -> Result<(), Error> {
        caller.require_auth();
        let mut case = Self::load_case(&env, case_id)?;
        let now = env.ledger().timestamp();
        if now <= case.disclose_by {
            return Err(Error::TimerNotExpired);
        }
        if case.disclosed_at != 0 {
            return Err(Error::AlreadyVoted);
        }
        match case.status {
            status::COMMITTED
            | status::ACKNOWLEDGED
            | status::TRIAGED
            | status::ESCALATED
            | status::APPROVED
            | status::TRANCHE1_PAID => {}
            _ => return Err(Error::WrongStatus),
        }
        case.disclosed_at = now;
        let mut program = Self::load_program(&env, case.program_id)?;
        let mut bond_refund = 0i128;
        if !case.tranche1_paid {
            // Unpaid disclosure closes the case and frees the reserve.
            let remaining_reserve = case.amount - case.paid_total;
            program.reserved -= remaining_reserve;
            program.pool += remaining_reserve;
            if case.bond_state == bond_state::HELD {
                case.bond_state = bond_state::REFUNDED;
                bond_refund = case.bond;
            }
            case.status = status::DISCLOSED;
        }
        Self::save_program(&env, &program);
        let researcher = case.researcher.clone();
        let report_hash = case.report_hash.clone();
        Self::save_case(&env, &case);
        if bond_refund > 0 {
            Self::token_client(&env).transfer(
                &env.current_contract_address(),
                &researcher,
                &bond_refund,
            );
        }
        env.events()
            .publish((symbol_short!("disclosed"), case_id), (report_hash, now));
        Ok(())
    }

    // ---------- views ----------

    pub fn get_program(env: Env, program_id: u64) -> Result<Program, Error> {
        Self::load_program(&env, program_id)
    }

    pub fn get_case(env: Env, case_id: u64) -> Result<Case, Error> {
        Self::load_case(&env, case_id)
    }

    pub fn program_count(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::ProgramCount)
            .unwrap_or(0)
    }

    pub fn case_count(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::CaseCount)
            .unwrap_or(0)
    }

    pub fn token(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Token).unwrap()
    }

    /// Helper for clients: the payout commitment for an address.
    pub fn payout_commitment(env: Env, payout: Address) -> BytesN<32> {
        Self::hash_address(&env, &payout)
    }

    /// Helper for clients: the attestation digest for a case.
    pub fn attestation_digest_for(
        env: Env,
        proof_hash: BytesN<32>,
        patched_vault: Address,
        case_id: u64,
    ) -> BytesN<32> {
        Self::attestation_digest(&env, &proof_hash, &patched_vault, case_id)
    }

    // ---------- internals ----------

    fn require_open(case: &Case) -> Result<(), Error> {
        match case.status {
            status::COMMITTED
            | status::ACKNOWLEDGED
            | status::TRIAGED
            | status::ESCALATED => Ok(()),
            _ => Err(Error::WrongStatus),
        }
    }

    fn maybe_approve(env: &Env, case: &mut Case, program: &mut Program) {
        if case.seat_approved && case.auditor_approvals.len() >= 2 {
            let now = env.ledger().timestamp();
            case.status = status::APPROVED;
            case.approved_at = now;
            case.tranche2_unlock_at = now + program.disclose_window;
            env.events()
                .publish((symbol_short!("approved"), case.id), now);
        }
    }

    fn hash_address(env: &Env, address: &Address) -> BytesN<32> {
        let bytes: Bytes = address.clone().to_xdr(env);
        env.crypto().sha256(&bytes).into()
    }

    fn attestation_digest(
        env: &Env,
        proof_hash: &BytesN<32>,
        patched_vault: &Address,
        case_id: u64,
    ) -> BytesN<32> {
        let mut bytes = Bytes::from_slice(env, &proof_hash.to_array());
        bytes.append(&patched_vault.clone().to_xdr(env));
        bytes.append(&Bytes::from_slice(env, &case_id.to_be_bytes()));
        env.crypto().sha256(&bytes).into()
    }

    fn token_client(env: &Env) -> token::Client<'_> {
        let token: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        token::Client::new(env, &token)
    }

    fn next_id(env: &Env, key: &DataKey) -> u64 {
        let count: u64 = env.storage().instance().get(key).unwrap_or(0);
        let id = count + 1;
        env.storage().instance().set(key, &id);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
        id
    }

    fn load_program(env: &Env, id: u64) -> Result<Program, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Program(id))
            .ok_or(Error::NotFound)
    }

    fn load_case(env: &Env, id: u64) -> Result<Case, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Case(id))
            .ok_or(Error::NotFound)
    }

    fn save_program(env: &Env, program: &Program) {
        let key = DataKey::Program(program.id);
        env.storage().persistent().set(&key, program);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
    }

    fn save_case(env: &Env, case: &Case) {
        let key = DataKey::Case(case.id);
        env.storage().persistent().set(&key, case);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
    }
}

#[cfg(test)]
mod test;
